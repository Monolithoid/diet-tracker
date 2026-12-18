import { beforeEach, describe, expect, it } from "vitest";
import { SEEN_EVERY_MS } from "../src/service";
import { ADMIN, PUBLIC_URL, clock, cookiesOf, makeApp, resetClock, signIn } from "./helpers";

beforeEach(resetClock);

const json = (cookie: string, method: string, url: string, payload?: unknown) =>
  ({ method, url, headers: { cookie, origin: PUBLIC_URL }, ...(payload === undefined ? {} : { payload }) }) as never;

async function twoPeople() {
  const ctx = await makeApp();
  ctx.service.invite("alice@example.test");
  const admin = await signIn(ctx.app, ctx.google, ADMIN);
  const alice = await signIn(ctx.app, ctx.google, "alice@example.test");
  return { ...ctx, admin, alice };
}

describe("administration", () => {
  it("is for administrators only", async () => {
    const { app, alice } = await twoPeople();
    for (const [m, u] of [["GET", "/api/admin/users"], ["POST", "/api/admin/users"], ["PATCH", "/api/admin/users/x"], ["DELETE", "/api/admin/users/x"]] as const) {
      expect((await app.inject(json(alice.cookie, m, u, m === "GET" ? undefined : {}))).statusCode).toBe(403);
    }
  });

  it("shows accounts and activity, and nothing else", async () => {
    const { app, admin } = await twoPeople();
    const body = (await app.inject({ url: "/api/admin/users", headers: { cookie: admin.cookie } })).json() as { users: Record<string, unknown>[] };
    expect(body.users.map((u) => u.email)).toEqual([ADMIN, "alice@example.test"]);
    for (const u of body.users) {
      expect(Object.keys(u).sort()).toEqual(["active", "avatar", "createdAt", "email", "id", "lastLoginAt", "lastSeenAt", "nickname", "role"].sort());
    }
  });

  it("invites, refuses duplicates and bad addresses, and the guest can then sign in", async () => {
    const { app, google, admin } = await twoPeople();
    const ok = await app.inject(json(admin.cookie, "POST", "/api/admin/users", { email: " Bob@Example.test " }));
    expect(ok.statusCode).toBe(201);
    expect((ok.json() as { users: { email: string }[] }).users.map((u) => u.email)).toContain("bob@example.test");
    expect((await app.inject(json(admin.cookie, "POST", "/api/admin/users", { email: "bob@example.test" }))).statusCode).toBe(409);
    expect((await app.inject(json(admin.cookie, "POST", "/api/admin/users", { email: "not-an-address" }))).statusCode).toBe(400);
    expect((await app.inject(json(admin.cookie, "POST", "/api/admin/users", { email: "x@example.test", role: "root" }))).statusCode).toBe(400);
    expect((await app.inject(json(admin.cookie, "POST", "/api/admin/users", { email: "x@example.test", extra: 1 }))).statusCode).toBe(400);
    expect((await signIn(app, google, "bob@example.test")).res.headers.location).toBe("/");
  });

  it("deactivates and reactivates; deactivating ends the sessions", async () => {
    const { app, google, admin, alice } = await twoPeople();
    const id = (await app.inject({ url: "/api/me", headers: { cookie: alice.cookie } })).json().id as string;
    expect((await app.inject(json(admin.cookie, "PATCH", `/api/admin/users/${id}`, { active: false }))).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/me", headers: { cookie: alice.cookie } })).statusCode).toBe(401);
    expect((await signIn(app, google, "alice@example.test")).res.headers.location).toBe("/?login=denied");
    await app.inject(json(admin.cookie, "PATCH", `/api/admin/users/${id}`, { active: true }));
    expect((await signIn(app, google, "alice@example.test")).res.headers.location).toBe("/");
  });

  it("does not let an administrator change or remove their own account, nor an unknown one", async () => {
    const { app, admin } = await twoPeople();
    const me = (await app.inject({ url: "/api/me", headers: { cookie: admin.cookie } })).json().id as string;
    expect((await app.inject(json(admin.cookie, "PATCH", `/api/admin/users/${me}`, { active: false }))).statusCode).toBe(400);
    expect((await app.inject(json(admin.cookie, "DELETE", `/api/admin/users/${me}`))).statusCode).toBe(400);
    expect((await app.inject(json(admin.cookie, "PATCH", "/api/admin/users/nobody", { active: false }))).statusCode).toBe(404);
  });

  it("removes an unused invitation but never an account that has signed in", async () => {
    const { app, service, admin, alice } = await twoPeople();
    const bob = service.invite("bob@example.test");
    expect((await app.inject(json(admin.cookie, "DELETE", `/api/admin/users/${bob.id}`))).statusCode).toBe(200);
    const aliceId = (await app.inject({ url: "/api/me", headers: { cookie: alice.cookie } })).json().id as string;
    expect((await app.inject(json(admin.cookie, "DELETE", `/api/admin/users/${aliceId}`))).statusCode).toBe(409);
  });

  it("records activity at most every five minutes", async () => {
    const { app, admin, alice } = await twoPeople();
    const seen = async () => ((await app.inject({ url: "/api/admin/users", headers: { cookie: admin.cookie } })).json() as { users: { email: string; lastSeenAt: number }[] }).users.find((u) => u.email === "alice@example.test")!.lastSeenAt;
    const t0 = await seen();
    expect(t0).toBe(clock.t);
    clock.t += SEEN_EVERY_MS - 1000;
    await app.inject({ url: "/api/me", headers: { cookie: alice.cookie } });
    expect(await seen()).toBe(t0);
    clock.t += 2000;
    await app.inject({ url: "/api/me", headers: { cookie: alice.cookie } });
    expect(await seen()).toBe(clock.t);
  });
});

describe("deleting one's own account", () => {
  it("needs the e-mail address typed back", async () => {
    const { app, alice } = await twoPeople();
    expect((await app.inject(json(alice.cookie, "DELETE", "/api/me", { confirm: "someone@example.test" }))).statusCode).toBe(400);
    expect((await app.inject(json(alice.cookie, "DELETE", "/api/me", {}))).statusCode).toBe(400);
    expect((await app.inject({ url: "/api/me", headers: { cookie: alice.cookie } })).statusCode).toBe(200);
  });

  it("erases the account, its sessions and everything that references it", async () => {
    const { app, db, admin, alice } = await twoPeople();
    const aliceId = (await app.inject({ url: "/api/me", headers: { cookie: alice.cookie } })).json().id as string;
    // A table shaped like the future ones (meals, stock): it must go with the account.
    db.exec("CREATE TABLE sample (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, v TEXT)");
    db.prepare("INSERT INTO sample (user_id, v) VALUES (?, 'private')").run(aliceId);
    const del = await app.inject(json(alice.cookie, "DELETE", "/api/me", { confirm: "Alice@example.test" }));
    expect(del.statusCode).toBe(204);
    expect(cookiesOf(del)["__Host-dt_session"]).toBe("");
    expect(db.prepare("SELECT COUNT(*) AS n FROM sample").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ?").get(aliceId)).toEqual({ n: 0 });
    expect((await app.inject({ url: "/api/me", headers: { cookie: alice.cookie } })).statusCode).toBe(401);
    const list = (await app.inject({ url: "/api/admin/users", headers: { cookie: admin.cookie } })).json() as { users: { email: string }[] };
    expect(list.users.map((u) => u.email)).toEqual([ADMIN]);
  });

  it("is refused to the last administrator", async () => {
    const { app, admin } = await twoPeople();
    expect((await app.inject(json(admin.cookie, "DELETE", "/api/me", { confirm: ADMIN }))).statusCode).toBe(409);
  });

  it("lets an administrator go when another one remains", async () => {
    const { app, service, admin } = await twoPeople();
    service.invite("second@example.test", "admin");
    expect((await app.inject(json(admin.cookie, "DELETE", "/api/me", { confirm: ADMIN }))).statusCode).toBe(204);
  });
});

describe("what each person sees", () => {
  it("is their own account only", async () => {
    const { app, admin, alice } = await twoPeople();
    const a = (await app.inject({ url: "/api/me", headers: { cookie: alice.cookie } })).json();
    const b = (await app.inject({ url: "/api/me", headers: { cookie: admin.cookie } })).json();
    expect(a.email).toBe("alice@example.test");
    expect(b.email).toBe(ADMIN);
    expect(JSON.stringify(a)).not.toContain(ADMIN);
  });

  it("errors never leak their cause", async () => {
    const { app, admin } = await twoPeople();
    const r = await app.inject({ method: "POST", url: "/api/admin/users", headers: { cookie: admin.cookie, "content-type": "application/json" }, payload: "{bad json" });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: "bad_request" });
  });
});

describe("first administrator", () => {
  it("is created once, and a later removal is not undone at the next start", async () => {
    const { app, service, db } = await twoPeople();
    service.invite("second@example.test", "admin");
    const second = service.ensureUser("second@example.test");
    const adminId = (service.listUsers().find((u) => u.email === ADMIN))!.id;
    service.updateUser(second.id, adminId, { active: false }); // another admin deactivates the configured one
    await app.close();
    const again = await (await import("../src/app")).buildApp({ db, adminEmail: ADMIN, now: () => clock.t });
    expect(again.service.listUsers().find((u) => u.email === ADMIN)!.active).toBe(false);
    await again.app.close();
  });

  it("is restored when nobody can administer the site any more", async () => {
    const { app, service, db } = await makeApp();
    db.prepare("UPDATE users SET active = 0").run();
    await app.close();
    const again = await (await import("../src/app")).buildApp({ db, adminEmail: ADMIN, now: () => clock.t });
    expect(again.service.listUsers().find((u) => u.email === ADMIN)).toMatchObject({ active: true, role: "admin" });
    void service;
    await again.app.close();
  });
});

describe("nickname and avatar", () => {
  it("a person sets their own, the admin sees them, and nobody else can change them", async () => {
    const { app, admin, alice } = await twoPeople();
    const set = await app.inject(json(alice.cookie, "PATCH", "/api/me", { nickname: "Lutin", avatar: "🦊" }));
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({ nickname: "Lutin", avatar: "🦊" });
    const users = (await app.inject({ url: "/api/admin/users", headers: { cookie: admin.cookie } })).json() as { users: { email: string; nickname: string | null }[] };
    expect(users.users.find((u) => u.email === "alice@example.test")?.nickname).toBe("Lutin");
    const bad = await app.inject(json(alice.cookie, "PATCH", "/api/me", { nickname: "x".repeat(31), avatar: null }));
    expect(bad.statusCode).toBe(400);
  });
});
