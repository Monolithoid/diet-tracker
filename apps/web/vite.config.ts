import { defineConfig } from "vite";

// In development the server (public format pages) runs on another port.
const api = process.env.API_URL ?? "http://localhost:3000";
export default defineConfig({
  server: { proxy: { "/format": api, "/format.md": api, "/healthz": api } },
  build: { outDir: "dist" },
});
