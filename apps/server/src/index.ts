import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app";
import { readConfig } from "./config";
import { openDb } from "./db";

const cfg = readConfig(process.env);
try {
  mkdirSync(cfg.dataDir, { recursive: true });
} catch (e) {
  throw new Error(`cannot create the data folder "${cfg.dataDir}" (is the volume mounted, and owned by the user running the server?): ${e instanceof Error ? e.message : e}`);
}
const db = openDb(join(cfg.dataDir, "diet.db"));
const staticDir = cfg.staticDir ?? fileURLToPath(new URL("../../web/dist", import.meta.url));

const { app } = await buildApp({ db, staticDir, trustProxy: cfg.trustProxy, ...cfg.signIn });
await app.listen({ port: cfg.port, host: cfg.host });
console.log(`diet-tracker listening on ${cfg.host}:${cfg.port}`);
