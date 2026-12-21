import { beforeEach, describe, expect, it } from "vitest";
import { MAX_LOGIN_ATTEMPTS } from "../src/service";
import { ADMIN, PUBLIC_URL, challengeOf, clock, cookiesOf, makeApp, resetClock, signIn } from "./helpers";

beforeEach(resetClock);

describe("signing in with Google", () => {
  it("opens a session for an invited account, with a safe cookie", async () => {
    const { app, google } = await makeApp();
    const { cookie, res } = await signIn(app, google, ADMIN);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/");
    const set = String(([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith("__Host-dt_session=")));
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    expect(set).toMatch(/Secure/);
    const me = await app.inject({ url: "/api/me", headers: { cookie } });
    expect(me.json()).toMatchObject({ email: ADMIN, role: "admin", name: "Test Person" });
  });

  it("sends PKCE: the verifier given at the end matches the challenge given at the start", async () => {
    const { app, google } = await makeApp();
    const login = await app.inject("/auth/login");
    const url = new URL(String(login.headers.location));
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(`${PUBLIC_URL}/auth/callback`);
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    const state = url.searchParams.get("state")!;
    google.nonce = url.searchParams.get("nonce")!;
    google.claims = { email: ADMIN };
    await app.inject({ url: `/auth/callback?code=abc&state=${state}`, headers: { cookie: `__Host-dt_login=${state}` } });
    expect(challengeOf(google.lastBody!.get("code_verifier")!)).toBe(url.searchParams.get("code_challenge"));
    expect(google.lastBody!.get("client_secret")).toBe("secret.example.test");
  });

  it("refuses a callback that is not tied to this browser, or replayed", async () => {
    const { app, google } = await makeApp();
    const login = await app.inject("/auth/login");
    const state = new URL(String(login.headers.location)).searchParams.get("state")!;
    google.nonce = new URL(String(login.headers.location)).searchParams.get("nonce")!;
    google.claims = { email: ADMIN };
    const cb = (headers: Record<string, string>, s = state) => app.inject({ url: `/auth/callback?code=abc&state=${s}`, headers });
    expect((await cb({})).headers.location).toBe("/?login=failed"); // no cookie
    expect((await cb({ cookie: "__Host-dt_login=other" })).headers.location).toBe("/?login=failed"); // wrong cookie
    expect((await app.inject("/auth/callback?code=abc")).headers.location).toBe("/?login=failed"); // no state
    expect((await app.inject(`/auth/callback?error=access_denied&state=${state}`)).headers.location).toBe("/?login=failed");
    const ok = await cb({ cookie: `__Host-dt_login=${state}` });
    expect(ok.headers.location).toBe("/");
    const replay = await cb({ cookie: `__Host-dt_login=${state}` });
    expect(replay.headers.location).toBe("/?login=failed"); // the attempt is single use
  });

  it("refuses an attempt older than 10 minutes", async () => {
    const { app, google } = await makeApp();
    const login = await app.inject("/auth/login");
    const url = new URL(String(login.headers.location));
    const state = url.searchParams.get("state")!;
    google.nonce = url.searchParams.get("nonce")!;
    google.claims = { email: ADMIN };
    clock.t += 11 * 60_000;
    const r = await app.inject({ url: `/auth/callback?code=abc&state=${state}`, headers: { cookie: `__Host-dt_login=${state}` } });
    expect(r.headers.location).toBe("/?login=failed");
  });

  it.each([
    ["wrong nonce", { nonce: "forged" }],
    ["wrong audience", { aud: "someone-else" }],
    ["wrong issuer", { iss: "https://evil.example.test" }],
    ["expired token", { exp: 1 }],
    ["unverified e-mail", { email_verified: false }],
    ["no e-mail", { email: undefined }],
  ])("refuses a token with %s", async (_why, claims) => {
    const { app, google } = await makeApp();
    const { res, cookie } = await signIn(app, google, ADMIN, claims);
    expect(res.headers.location).toBe("/?login=failed");
    expect((await app.inject({ url: "/api/me", headers: { cookie } })).statusCode).toBe(401);
  });

  it("refuses when Google's token endpoint fails", async () => {
    const { app, google } = await makeApp();
    google.fail = true;
    const { res } = await signIn(app, google, ADMIN);
    expect(res.headers.location).toBe("/?login=failed");
  });

  it("refuses someone who is not on the guest list", async () => {
    const { app, google } = await makeApp();
    const { res, cookie } = await signIn(app, google, "stranger@example.test");
    expect(res.headers.location).toBe("/?login=denied");
    expect(cookiesOf(res)["__Host-dt_session"]).toBeUndefined();
    expect((await app.inject({ url: "/api/me", headers: { cookie } })).statusCode).toBe(401);
  });

  it("accepts an invited e-mail whatever its case", async () => {
    const { app, google, service } = await makeApp();
    service.invite("Guest@Example.test");
    const { res } = await signIn(app, google, "GUEST@example.TEST");
    expect(res.headers.location).toBe("/");
  });
});

describe("sessions", () => {
  it("everything under /api needs a session; the public parts do not", async () => {
    const { app } = await makeApp();
    for (const url of ["/api/me", "/api/admin/users"]) expect((await app.inject(url)).statusCode).toBe(401);
    expect((await app.inject("/api/anything")).statusCode).toBe(404); // no such route: nothing to protect
    for (const url of ["/healthz", "/format", "/format.md", "/format/stock2.schema.json"]) expect((await app.inject(url)).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/me", headers: { cookie: "__Host-dt_session=forged" } })).statusCode).toBe(401);
  });

  it("keeps only a hash of the session token", async () => {
    const { app, google, db } = await makeApp();
    const { token } = await signIn(app, google, ADMIN);
    const rows = db.prepare("SELECT token_hash FROM auth_sessions").all() as { token_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).not.toContain(token);
    expect(rows[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("expires after 30 days", async () => {
    const { app, google } = await makeApp();
    const { cookie } = await signIn(app, google, ADMIN);
    clock.t += 29 * 24 * 3600_000;
    expect((await app.inject({ url: "/api/me", headers: { cookie } })).statusCode).toBe(200);
    clock.t += 2 * 24 * 3600_000;
    expect((await app.inject({ url: "/api/me", headers: { cookie } })).statusCode).toBe(401);
  });

  it("ends on logout", async () => {
    const { app, google } = await makeApp();
    const { cookie } = await signIn(app, google, ADMIN);
    const out = await app.inject({ method: "POST", url: "/auth/logout", headers: { cookie } });
    expect(out.statusCode).toBe(204);
    expect(String(out.headers["set-cookie"])).toMatch(/Max-Age=0/);
    expect((await app.inject({ url: "/api/me", headers: { cookie } })).statusCode).toBe(401);
  });

  it("refuses a deactivated account, even with a session that still exists", async () => {
    const { app, google, db } = await makeApp();
    const { cookie } = await signIn(app, google, ADMIN);
    db.prepare("UPDATE users SET active = 0").run(); // sessions deliberately left in place
    expect((await app.inject({ url: "/api/me", headers: { cookie } })).statusCode).toBe(401);
    const again = await signIn(app, google, ADMIN);
    expect(again.res.headers.location).toBe("/?login=denied");
  });

  it("refuses requests that change state when they come from another site", async () => {
    const { app, google } = await makeApp();
    const { cookie } = await signIn(app, google, ADMIN);
    const send = (origin?: string) =>
      app.inject({ method: "POST", url: "/api/admin/users", headers: { cookie, ...(origin ? { origin } : {}) }, payload: { email: "new@example.test" } });
    expect((await send("https://evil.example.test")).statusCode).toBe(401);
    expect((await send(PUBLIC_URL)).statusCode).toBe(201);
  });

  it("limits the login routes", async () => {
    const { app } = await makeApp({ rateLimit: true });
    const codes: number[] = [];
    for (let i = 0; i < 22; i++) codes.push((await app.inject("/auth/login")).statusCode);
    expect(codes.slice(0, 20).every((c) => c === 302)).toBe(true);
    expect(codes[21]).toBe(429);
  });
});

describe("hardening (review findings)", () => {
  it("applies the session check to an encoded path too", async () => {
    const { app, google } = await makeApp();
    for (const url of ["/%61pi/me", "/%61pi/admin/users", "/api%2Fme"]) {
      expect((await app.inject(url)).statusCode, url).not.toBe(200);
      expect([401, 404], url).toContain((await app.inject(url)).statusCode);
    }
    expect((await app.inject({ method: "DELETE", url: "/%61pi/me", payload: { confirm: "x" } })).statusCode).toBe(401);
    const { cookie } = await signIn(app, google, ADMIN);
    expect((await app.inject({ url: "/%61pi/me", headers: { cookie } })).statusCode).toBe(200);
  });

  it("uses host-locked cookie names over https, plain ones over http", async () => {
    const { app, google } = await makeApp();
    const { res } = await signIn(app, google, ADMIN);
    const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
    expect(cookies.every((c) => c.startsWith("__Host-"))).toBe(true);
    expect(cookies.every((c) => !/Domain=/i.test(c) && /Path=\//.test(c))).toBe(true);
    const local = await makeApp({ auth: { clientId: "c", clientSecret: "s", publicUrl: "http://localhost:3000" } });
    const login = await local.app.inject("/auth/login");
    expect(String(login.headers["set-cookie"])).toMatch(/^dt_login=/);
  });

  it("treats a malformed cookie as no cookie, not as a crash", async () => {
    const { app } = await makeApp();
    expect((await app.inject({ url: "/api/me", headers: { cookie: "__Host-dt_session=%E0" } })).statusCode).toBe(401);
  });

  it("signing in ends the session that was presented with the login", async () => {
    const { app, google, db } = await makeApp();
    const first = await signIn(app, google, ADMIN);
    const login = await app.inject("/auth/login");
    const url = new URL(String(login.headers.location));
    const state = url.searchParams.get("state")!;
    google.nonce = url.searchParams.get("nonce")!;
    google.claims = { email: ADMIN };
    await app.inject({ url: `/auth/callback?code=abc&state=${state}`, headers: { cookie: `${first.cookie}; __Host-dt_login=${state}` } });
    expect((await app.inject({ url: "/api/me", headers: { cookie: first.cookie } })).statusCode).toBe(401);
    expect(db.prepare("SELECT COUNT(*) AS n FROM auth_sessions").get()).toEqual({ n: 1 });
  });

  it("caps the stored login attempts", async () => {
    const { app, db } = await makeApp();
    for (let i = 0; i < MAX_LOGIN_ATTEMPTS + 25; i++) await app.inject("/auth/login");
    expect(db.prepare("SELECT COUNT(*) AS n FROM login_attempts").get()).toEqual({ n: MAX_LOGIN_ATTEMPTS });
  });

  it("with one trusted proxy, a forged X-Forwarded-For does not reset the login limit", async () => {
    const { app } = await makeApp({ rateLimit: true, trustProxy: 1 });
    const codes: number[] = [];
    for (let i = 0; i < 22; i++) codes.push((await app.inject({ url: "/auth/login", headers: { "x-forwarded-for": `10.9.9.${i}, 203.0.113.7` } })).statusCode);
    expect(codes[21]).toBe(429);
  });
});
