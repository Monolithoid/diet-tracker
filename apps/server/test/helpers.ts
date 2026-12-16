import { createHash } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp, type AppOptions } from "../src/app";
import { openDb } from "../src/db";
import type { Service } from "../src/service";

export const PUBLIC_URL = "https://diet.example.test";
export const CLIENT_ID = "client-id.example.test";
export const ADMIN = "admin@example.test";

export const clock = { t: Date.UTC(2026, 11, 16, 12, 0, 0) };
export const resetClock = () => (clock.t = Date.UTC(2026, 11, 16, 12, 0, 0));

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

export interface Google {
  /** Claims the next token endpoint call returns (the nonce is filled in from the login). */
  claims: Record<string, unknown>;
  /** Make the token endpoint answer with an error. */
  fail: boolean;
  /** What the app sent to the token endpoint. */
  lastBody: URLSearchParams | null;
  nonce: string;
}

export async function makeApp(extra: Partial<AppOptions> = {}) {
  const google: Google = { claims: {}, fail: false, lastBody: null, nonce: "" };
  const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    google.lastBody = new URLSearchParams(String(init?.body));
    if (google.fail) return new Response("no", { status: 400 });
    const claims = {
      iss: "https://accounts.google.com",
      aud: CLIENT_ID,
      nonce: google.nonce,
      exp: Math.floor(clock.t / 1000) + 3600,
      email_verified: true,
      ...google.claims,
    };
    return Response.json({ id_token: `${b64({ alg: "RS256" })}.${b64(claims)}.sig` });
  }) as typeof fetch;
  const db = openDb(":memory:");
  const { app, service } = await buildApp({
    db,
    adminEmail: ADMIN,
    now: () => clock.t,
    rateLimit: false,
    auth: { clientId: CLIENT_ID, clientSecret: "secret.example.test", publicUrl: PUBLIC_URL, fetch: fakeFetch },
    ...extra,
  });
  return { app, service, db, google };
}

export const cookiesOf = (r: LightMyRequestResponse): Record<string, string> => {
  const raw = r.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: Record<string, string> = {};
  for (const c of list) {
    const [pair] = c.split(";");
    const i = pair!.indexOf("=");
    out[pair!.slice(0, i)] = decodeURIComponent(pair!.slice(i + 1));
  }
  return out;
};

/** Runs the whole Google flow for `email`; returns the session cookie header, or the failed response. */
export async function signIn(
  app: FastifyInstance,
  google: Google,
  email: string,
  claims: Record<string, unknown> = {},
): Promise<{ cookie: string; token: string; res: LightMyRequestResponse }> {
  const login = await app.inject("/auth/login");
  const url = new URL(String(login.headers.location));
  const state = url.searchParams.get("state")!;
  google.nonce = url.searchParams.get("nonce")!;
  google.claims = { email, name: "Test Person", ...claims };
  const res = await app.inject({ url: `/auth/callback?code=abc&state=${state}`, headers: { cookie: `__Host-dt_login=${state}` } });
  const token = cookiesOf(res)["__Host-dt_session"] ?? "";
  return { cookie: `__Host-dt_session=${token}`, token, res };
}

export const challengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
export type { Service };
