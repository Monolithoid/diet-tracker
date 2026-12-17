import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Service, User } from "./service";

export interface AuthConfig {
  clientId: string;
  clientSecret: string;
  /** Public address of the site, no trailing slash. The redirect URI is `${publicUrl}/auth/callback`. */
  publicUrl: string;
  /** Replaceable in tests. */
  fetch?: typeof fetch;
  authEndpoint?: string;
  tokenEndpoint?: string;
}

const DAY = 24 * 3600;

const b64url = (b: Buffer) => b.toString("base64url");

function readCookie(req: FastifyRequest, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return undefined; // a malformed cookie is no cookie
      }
    }
  }
  return undefined;
}

function cookie(name: string, value: string, maxAge: number, secure: boolean): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

/** Claims of an ID token received straight from the token endpoint over TLS (OIDC Core 3.1.3.7). */
/** Only an https image from Google's own host is kept: the page never loads a picture from elsewhere. */
function googlePhoto(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 500) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && /^[a-z0-9-]+\.googleusercontent\.com$/.test(u.hostname) ? u.href : null;
  } catch {
    return null;
  }
}

function claims(idToken: string): Record<string, unknown> {
  const payload = idToken.split(".")[1];
  if (!payload) throw new Error("bad id_token");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
}

export interface Auth {
  /** Session cookie; anything that changes state must also come from the site's own origin. */
  authenticate: (req: FastifyRequest) => User | null;
  /** Cookie that ends the session in the browser. */
  clearSession: () => string;
}

/** Google sign-in: authorization code + PKCE, then an httpOnly session cookie. */
export function registerAuth(app: FastifyInstance, service: Service, cfg: AuthConfig, rateLimit: boolean): Auth {
  const secure = cfg.publicUrl.startsWith("https://");
  // `__Host-` makes the browser refuse cookies set from a sibling subdomain (cookie tossing).
  const prefix = secure ? "__Host-" : "";
  const COOKIE = `${prefix}dt_session`;
  const LOGIN_COOKIE = `${prefix}dt_login`;
  const origin = new URL(cfg.publicUrl).origin;
  const redirectUri = `${cfg.publicUrl}/auth/callback`;
  const doFetch = cfg.fetch ?? fetch;
  // Without the limiter (tests) the ceiling is simply out of reach.
  const limit = { rateLimit: { max: rateLimit ? 20 : 1_000_000, timeWindow: "1 minute" } };

  app.get("/auth/login", { config: limit }, async (_req, reply) => {
    const state = b64url(randomBytes(24));
    const nonce = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(48));
    service.createLoginAttempt(state, nonce, verifier);
    const url = new URL(cfg.authEndpoint ?? "https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email profile",
      state,
      nonce,
      code_challenge: b64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    // The cookie ties the callback to the browser that started the login.
    reply.header("set-cookie", cookie(LOGIN_COOKIE, state, 600, secure));
    return reply.redirect(url.toString());
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/auth/callback", { config: limit }, async (req, reply) => {
    const fail = (why: "failed" | "denied") => {
      reply.header("set-cookie", cookie(LOGIN_COOKIE, "", 0, secure));
      return reply.redirect(`/?login=${why}`);
    };
    const { code, state } = req.query;
    if (!code || !state || req.query.error || readCookie(req, LOGIN_COOKIE) !== state) return fail("failed");
    const attempt = service.takeLoginAttempt(state);
    if (!attempt) return fail("failed");
    try {
      const res = await doFetch(cfg.tokenEndpoint ?? "https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          code_verifier: attempt.verifier,
        }).toString(),
      });
      if (!res.ok) return fail("failed");
      const { id_token } = (await res.json()) as { id_token?: string };
      if (!id_token) return fail("failed");
      const c = claims(id_token);
      const exp = Number(c.exp);
      const okIssuer = c.iss === "https://accounts.google.com" || c.iss === "accounts.google.com";
      if (!okIssuer || c.aud !== cfg.clientId || c.nonce !== attempt.nonce || !(exp * 1000 > service.now()) || c.email_verified !== true || typeof c.email !== "string") {
        return fail("failed");
      }
      const signed = service.signIn(c.email, typeof c.name === "string" ? c.name : null, googlePhoto(c.picture));
      if (!signed) return fail("denied"); // not on the guest list, or deactivated
      // A session presented with the login ends here: signing in always starts a fresh one.
      const previous = readCookie(req, COOKIE);
      if (previous) service.signOut(previous);
      reply.header("set-cookie", [cookie(COOKIE, signed.token, 30 * DAY, secure), cookie(LOGIN_COOKIE, "", 0, secure)]);
      return reply.redirect("/");
    } catch {
      return fail("failed");
    }
  });

  app.post("/auth/logout", async (req, reply) => {
    const token = readCookie(req, COOKIE);
    if (token) service.signOut(token);
    reply.header("set-cookie", cookie(COOKIE, "", 0, secure));
    return reply.status(204).send();
  });

  return {
    authenticate(req) {
      const token = readCookie(req, COOKIE);
      if (!token) return null;
      // A page of another site must not be able to act with the cookie.
      const o = req.headers.origin;
      if (o && o !== origin && req.method !== "GET") return null;
      return service.userBySession(token);
    },
    clearSession: () => cookie(COOKIE, "", 0, secure),
  };
}
