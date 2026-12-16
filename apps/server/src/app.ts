import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import { existsSync } from "node:fs";
import { registerPublicFormat } from "./publicFormat";

export interface AppOptions {
  /** Built web app to serve (apps/web/dist); skipped when absent. */
  staticDir?: string;
}

export async function buildApp(opts: AppOptions = {}) {
  const app = Fastify({ logger: false });

  // Every response: no sniffing, no framing, no referrer.
  app.addHook("onSend", async (_req, reply) => {
    reply.header("x-content-type-options", "nosniff").header("x-frame-options", "DENY").header("referrer-policy", "no-referrer");
  });

  app.get("/healthz", async () => ({ ok: true }));
  registerPublicFormat(app);

  if (opts.staticDir && existsSync(opts.staticDir)) {
    await app.register(fastifyStatic, { root: opts.staticDir });
  }
  return app;
}
