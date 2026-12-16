import { fileURLToPath } from "node:url";
import { buildApp } from "./app";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";
const staticDir = process.env.STATIC_DIR ?? fileURLToPath(new URL("../../web/dist", import.meta.url));

const app = await buildApp({ staticDir });
await app.listen({ port, host });
console.log(`diet-tracker listening on ${host}:${port}`);
