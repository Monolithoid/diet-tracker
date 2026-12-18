import fastifyRateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { existsSync } from "node:fs";
import { deleteMeSchema, inviteSchema, profileSchema, userPatchSchema } from "@diet/shared";
import type { ZodType } from "zod";
import { registerAuth, type Auth, type AuthConfig } from "./auth";
import { registerDataRoutes } from "./dataRoutes";
import type { DB } from "./db";
import { registerPrivacy } from "./privacyPage";
import { registerPublicFormat } from "./publicFormat";
import { HttpError, Service, type User } from "./service";

export interface AppOptions {
  db: DB;
  /** Built web app to serve (apps/web/dist); skipped when absent. */
  staticDir?: string;
  /** Google sign-in. Without it (and without `devUserEmail`) nobody can sign in. */
  auth?: AuthConfig;
  /** Development only: every request is this administrator. Never in production. */
  devUserEmail?: string;
  /** First administrator, created at startup. */
  adminEmail?: string;
  /** Behind a reverse proxy such as Coolify's. */
  /** Number of reverse proxies in front (1 for Coolify's); `true` would trust a forged X-Forwarded-For. */
  trustProxy?: boolean | number;
  /** Rate limits on /auth/* (off in most tests). */
  rateLimit?: boolean;
  now?: () => number;
}

declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
  }
}

function parse<T>(schema: ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new HttpError(400, "invalid_request");
  return r.data;
}

export async function buildApp(opts: AppOptions) {
  // Trust exactly the number of proxies announced: the left-most X-Forwarded-For value is client-controlled.
  const hops = opts.trustProxy === true ? 1 : opts.trustProxy || 0;
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024, trustProxy: hops ? (_address: string, hop: number) => hop < hops : false });
  const service = new Service(opts.db, opts.now ?? Date.now);
  if (opts.adminEmail) service.bootstrapAdmin(opts.adminEmail);

  // Every response: no sniffing, no framing, no referrer.
  app.addHook("onSend", async (_req, reply) => {
    reply.header("x-content-type-options", "nosniff").header("x-frame-options", "DENY").header("referrer-policy", "no-referrer");
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, ...(err.detail === undefined ? {} : { detail: err.detail }) });
    const status = (err as { statusCode?: number }).statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) return reply.status(status).send({ error: "bad_request" });
    // The cause is for the operator's log (never request bodies or meals); nothing of it leaves the server.
    console.error("server error:", err instanceof Error ? (err.stack ?? err.message) : err);
    return reply.status(500).send({ error: "server_error" });
  });

  await app.register(fastifyRateLimit, { global: false });

  app.get("/healthz", async () => ({ ok: true }));
  registerPublicFormat(app);
  registerPrivacy(app);

  let auth: Auth | undefined;
  if (opts.auth) auth = registerAuth(app, service, opts.auth, opts.rateLimit ?? true);
  const dev = opts.devUserEmail ? service.ensureAdmin(opts.devUserEmail) : null;

  // Everything under /api needs a signed-in user.
  app.decorateRequest("user", null);
  // Decided on the matched route, not the raw URL: `/%61pi/me` is `/api/me` once decoded.
  app.addHook("onRequest", async (req, reply) => {
    if (!(req.routeOptions.url ?? "").startsWith("/api/")) return;
    reply.header("cache-control", "no-store");
    req.user = dev ?? auth?.authenticate(req) ?? null;
    if (!req.user) return reply.status(401).send({ error: "unauthorized" });
  });
  const me = (req: FastifyRequest): User => {
    if (!req.user) throw new HttpError(401, "unauthorized"); // belt and braces: the hook already refused
    return req.user;
  };
  const admin = (req: FastifyRequest): User => {
    if (me(req).role !== "admin") throw new HttpError(403, "forbidden");
    return me(req);
  };

  app.get("/api/me", async (req) => {
    const { id, email, name, picture, nickname, avatar, role } = me(req);
    return { id, email, name, picture, nickname, avatar, role };
  });

  app.patch("/api/me", async (req) => {
    const u = service.updateProfile(me(req).id, parse(profileSchema, req.body));
    return { id: u.id, email: u.email, name: u.name, picture: u.picture, nickname: u.nickname, avatar: u.avatar, role: u.role };
  });

  app.delete("/api/me", async (req, reply: FastifyReply) => {
    service.deleteAccount(me(req), parse(deleteMeSchema, req.body).confirm);
    if (auth) reply.header("set-cookie", auth.clearSession());
    return reply.status(204).send();
  });

  // The guest list. Accounts and activity only: no route here can reach anyone's meals or stock.
  app.get("/api/admin/users", async (req) => {
    admin(req);
    return { users: service.listUsers() };
  });
  app.post("/api/admin/users", async (req, reply) => {
    admin(req);
    const b = parse(inviteSchema, req.body);
    service.invite(b.email, b.role);
    return reply.status(201).send({ users: service.listUsers() });
  });
  app.patch<{ Params: { id: string } }>("/api/admin/users/:id", async (req) => {
    const actor = admin(req);
    service.updateUser(actor.id, req.params.id, parse(userPatchSchema, req.body));
    return { users: service.listUsers() };
  });
  app.delete<{ Params: { id: string } }>("/api/admin/users/:id", async (req) => {
    const actor = admin(req);
    service.deleteInvitation(actor.id, req.params.id);
    return { users: service.listUsers() };
  });

  registerDataRoutes(app, opts.db, opts.now ?? Date.now, me);

  if (opts.staticDir && existsSync(opts.staticDir)) {
    await app.register(fastifyStatic, { root: opts.staticDir });
  }
  return { app, service };
}
