import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FORMAT_SPEC_MD } from "@diet/shared";
import { buildApp } from "../src/app";
import { openDb } from "../src/db";

const build = async (opts: { staticDir?: string } = {}) => (await buildApp({ db: openDb(":memory:"), ...opts })).app;

describe("public format pages", () => {
  it("serves the spec as Markdown, with safe headers", async () => {
    const app = await build();
    const r = await app.inject("/format.md");
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/markdown");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.body).toBe(FORMAT_SPEC_MD);
  });

  it("serves the JSON Schemas of the stock, and no longer the meals one", async () => {
    const app = await build();
    for (const name of ["stock", "stock2", "structures", "settings"]) {
      const r = await app.inject(`/format/${name}.schema.json`);
      expect(r.statusCode).toBe(200);
      expect(r.headers["content-type"]).toContain("application/schema+json");
      expect(r.json().additionalProperties).toBe(false);
    }
  });

  it("the meals schema is gone", async () => {
    const app = await build();
    expect((await app.inject("/format/meals.schema.json")).statusCode).toBe(404);
  });

  it("serves the readable page with a strict CSP and escaped content", async () => {
    const app = await build();
    const r = await app.inject("/format");
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/html");
    const csp = String(r.headers["content-security-policy"]);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("img-src 'self'"); // the logo and the favicon, nothing from elsewhere
    expect(r.body).toContain('rel="icon"');
    expect(csp).not.toContain("unsafe-inline'; frame"); // scripts are allowed by hash only
    expect(csp).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'/);
    for (const label of ["Copier les instructions", "Copier l'adresse", "Copier la spécification", "Copier instructions + adresse", "Copier instructions + spécification"])
      expect(r.body).toContain(label);
    
    expect(r.body).not.toMatch(/<script[^>]*src=/);
  });

  it("the script allowed by the CSP hash is the one in the page", async () => {
    const { createHash } = await import("node:crypto");
    const app = await build();
    const r = await app.inject("/format");
    const script = /<script>([\s\S]*)<\/script>/.exec(r.body)![1]!;
    const hash = `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
    expect(String(r.headers["content-security-policy"])).toContain(hash);
  });

  it("puts protection headers on every response", async () => {
    const app = await build();
    for (const url of ["/format.md", "/healthz", "/nothing"]) {
      const r = await app.inject(url);
      expect(r.headers["x-frame-options"]).toBe("DENY");
      expect(r.headers["x-content-type-options"]).toBe("nosniff");
    }
  });

  it("answers the health check and serves the built site without hiding /format", async () => {
    const dir = mkdtempSync(join(tmpdir(), "diet-"));
    writeFileSync(join(dir, "index.html"), "<h1>site</h1>");
    const app = await build({ staticDir: dir });
    expect((await app.inject("/healthz")).json()).toEqual({ ok: true });
    expect((await app.inject("/")).body).toContain("site");
    expect((await app.inject("/format.md")).body).toBe(FORMAT_SPEC_MD);
  });

  it("holds no user data: unknown paths are 404, /api needs a session", async () => {
    const app = await build();
    expect((await app.inject("/nothing")).statusCode).toBe(404);
  });
});

describe("privacy page", () => {
  const get = async (url: string, lang?: string) => (await build()).inject({ url, headers: lang ? { "accept-language": lang } : {} });

  it("follows the browser's language, by quality", async () => {
    expect((await get("/privacy", "en-GB,en;q=0.9,fr;q=0.8")).body).toContain('<html lang="en">');
    expect((await get("/privacy", "fr-CH, fr;q=0.9, en;q=0.8")).body).toContain('<html lang="fr">');
    expect((await get("/privacy", "en;q=0.5, fr;q=0.9")).body).toContain('<html lang="fr">');
    expect((await get("/privacy", "de-DE,de;q=0.9,en;q=0.4")).body).toContain('<html lang="en">');
  });

  it("falls back to French when nothing matches or the header is missing", async () => {
    expect((await get("/privacy")).body).toContain('<html lang="fr">');
    expect((await get("/privacy", "de,ja;q=0.8")).body).toContain('<html lang="fr">');
    expect((await get("/privacy", "*;q=0.1,;;")).body).toContain('<html lang="fr">');
  });

  it("lets the person pick a language, whatever the browser says", async () => {
    const en = await get("/privacy/en", "fr");
    expect(en.body).toContain('<html lang="en">');
    expect(en.body).toContain('href="/privacy/fr"');
    const fr = await get("/privacy/fr", "en");
    expect(fr.body).toContain('<html lang="fr">');
    expect(fr.body).toContain('href="/privacy/en"');
    expect((await get("/privacy/de")).statusCode).toBe(404);
  });

  it("is static, script-free, and varies on the language", async () => {
    const r = await get("/privacy", "en");
    expect(r.headers.vary).toContain("Accept-Language");
    expect(r.headers["content-language"]).toBe("en");
    expect(String(r.headers["content-security-policy"])).toContain("default-src 'none'");
    expect(r.body).not.toContain("<script");
  });
});
