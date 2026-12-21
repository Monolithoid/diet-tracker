import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { AI_PROMPT_FR, FORMAT_SPEC_MD, mealsJsonSchema, settingsJsonSchema, stock2JsonSchema, stockJsonSchema, structuresJsonSchema } from "@diet/shared";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The public part of the site: no sign-in, no user data, static text only. It lets an AI (or a
 * person) read the copy-and-paste formats.
 */
export function registerPublicFormat(app: FastifyInstance) {
  const headers = { "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" };

  app.get("/format.md", async (_req, reply) => reply.headers(headers).type("text/markdown; charset=utf-8").send(FORMAT_SPEC_MD));
  app.get("/format/meals.schema.json", async (_req, reply) => reply.headers(headers).type("application/schema+json; charset=utf-8").send(mealsJsonSchema));
  app.get("/format/stock.schema.json", async (_req, reply) => reply.headers(headers).type("application/schema+json; charset=utf-8").send(stockJsonSchema));
  app.get("/format/stock2.schema.json", async (_req, reply) => reply.headers(headers).type("application/schema+json; charset=utf-8").send(stock2JsonSchema));

  app.get("/format/structures.schema.json", async (_req, reply) => reply.headers(headers).type("application/schema+json; charset=utf-8").send(structuresJsonSchema));
  app.get("/format/settings.schema.json", async (_req, reply) => reply.headers(headers).type("application/schema+json; charset=utf-8").send(settingsJsonSchema));

  const script = `
function part(id) { return document.getElementById(id).textContent; }
function copy(text, button) {
  var label = button.textContent;
  navigator.clipboard.writeText(text).then(
    function () { button.textContent = 'Copié'; },
    function () { button.textContent = 'Copie impossible : sélectionne le texte à la main'; }
  ).then(function () { setTimeout(function () { button.textContent = label; }, 2000); });
}
document.getElementById('address').textContent = location.origin + '/format.md';
// Three parts, each copyable alone; the two last buttons glue the instructions to one of the others.
document.getElementById('copy-instructions').onclick = function () { copy(part('instructions'), this); };
document.getElementById('copy-address').onclick = function () { copy(part('address'), this); };
document.getElementById('copy-spec').onclick = function () { copy(part('spec'), this); };
document.getElementById('copy-link').onclick = function () { copy(part('instructions') + '\\n\\nSpécification : ' + part('address'), this); };
document.getElementById('copy-full').onclick = function () { copy(part('instructions') + '\\n\\n' + part('spec'), this); };
`;
  // The page runs one inline script: allow exactly that script, nothing else.
  const scriptHash = `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; script-src ${scriptHash}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;

  app.get("/format", async (_req, reply) => {
    const html = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#131311">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<title>Format d'import — diet-tracker</title>
<style>
 :root{color-scheme:dark;--bg:#131311;--card:#1d1d1a;--line:#36362f;--fg:#fdecd6;--acc:#c5e713;--ink:#131311}
 body{font-family:system-ui,sans-serif;background:var(--bg);color:var(--fg);max-width:60rem;margin:0 auto;padding:1rem}
 a{color:var(--acc)} pre{background:var(--card);border:1px solid var(--line);border-radius:.5rem;padding:1rem;overflow:auto;white-space:pre-wrap}
 button{background:var(--acc);color:var(--ink);border:0;border-radius:.5rem;padding:.6rem 1rem;font-size:1rem;font-weight:700;cursor:pointer;margin-right:.5rem}
 h1,h2{line-height:1.2} .brand{display:block;width:min(24rem,100%);height:auto;margin:0 0 1rem}
</style></head><body>
<a href="/"><img class="brand" src="/logo-wide.png" alt="Darkbouff — No Eat Run" width="1200" height="248"></a>
<h1>Format d'import</h1>
<p>Cette page décrit les formats de copier-coller du site : des <strong>repas</strong> et un <strong>stock</strong>, en JSON ou en Markdown.
Une IA peut la lire directement : <a href="/format.md">/format.md</a> (texte), <a href="/format/meals.schema.json">schéma des repas</a>,
<a href="/format/stock2.schema.json">schéma du stock</a> (<code>stock@2</code> ; <a href="/format/stock.schema.json">ancien schéma <code>stock@1</code></a>).</p>
<h2>Texte à donner à ton IA</h2>
<p>Trois parties, que tu peux copier séparément : les <strong>instructions</strong>, l'<strong>adresse</strong> de la spécification (si ton assistant peut ouvrir des liens)
et la <strong>spécification</strong> elle-même (sinon).</p>
<h3>1. Instructions</h3>
<pre id="instructions">${esc(AI_PROMPT_FR)}</pre>
<p><button id="copy-instructions" type="button">Copier les instructions</button></p>
<h3>2. Adresse</h3>
<pre id="address">/format.md</pre>
<p><button id="copy-address" type="button">Copier l'adresse</button></p>
<h3>3. Spécification</h3>
<pre id="spec">${esc(FORMAT_SPEC_MD)}</pre>
<p><button id="copy-spec" type="button">Copier la spécification</button></p>
<h3>Raccourcis</h3>
<p><button id="copy-link" type="button">Copier instructions + adresse</button>
<button id="copy-full" type="button">Copier instructions + spécification</button></p>
<script>${script}</script></body></html>`;
    return reply.headers({ ...headers, "content-security-policy": csp }).type("text/html; charset=utf-8").send(html);
  });
}
