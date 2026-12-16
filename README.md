# diet-tracker

A small website that suggests what to eat for lunch or dinner based on what you have in
stock, and tells you what to buy.

Three tabs: **Meals** (lunch or dinner depending on the time of day), **Stock**, and
**Shopping list**. Meals and stock are imported by copy/paste in a strict JSON format,
which an AI assistant can produce after asking you a few questions. A public page
describes that format so any assistant can read it.

**Status:** early stage. Available now: the import formats (JSON and Markdown), a paste-and-preview
page, and the public format page. No accounts or storage yet.

Meal suggestions are general ideas, not medical or nutritional advice.

## Public format page

The server publishes, without sign-in and without any user data:

- `/format`: readable page with a ready-to-copy prompt for an AI assistant;
- `/format.md`: the specification as plain text;
- `/format/meals.schema.json`, `/format/stock.schema.json`: JSON Schemas.

The examples in the specification are parsed by the tests, so they cannot go stale.

## Development

Node 22 and npm.

```sh
npm install
npm test            # unit tests (shared, server)
npm run typecheck
npm run build       # builds apps/web/dist
npm run dev         # server on :3000, web on :5173 (proxied)
docker compose up --build   # one container on :3000 (builds locally)
```

Layout: `packages/shared` (zod schemas, parsers, specification text), `apps/server` (Fastify),
`apps/web` (Vite + TypeScript, no framework). `scripts/check-no-sensitive.sh` blocks data files and secrets.

## Deploy (Coolify)

GitHub Actions builds the image and publishes it on GHCR (`ghcr.io/monolithoid/diet-tracker`, tags
`latest` and `sha-<commit>`) on every push to `main`. In Coolify use the **Docker Compose** build
pack on `docker-compose.yml`; the container listens on port 3000. User data goes on a persistent folder of the host, mounted on `/data`
(`DATA_DIR`, default `/opt/diet/data`): create it before the first deploy with
`mkdir -p /opt/diet/data && chown 1000:1000 /opt/diet/data`. Nothing is written there yet.
If the package is private, give Coolify a registry token with the `read:packages` scope, or make the
package public in GitHub (Packages settings).

## License

[MIT](LICENSE)
