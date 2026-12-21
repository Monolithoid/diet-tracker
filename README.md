# diet-tracker

A small website that suggests what to eat for lunch or dinner based on what you have in
stock, and tells you what to buy.

Three tabs: **Meals** (lunch or dinner depending on the time of day), **Stock**, and
**Shopping list**. Meals and stock are imported by copy/paste in a strict JSON format,
which an AI assistant can produce after asking you a few questions. A public page
describes that format so any assistant can read it.

**Status:** early stage. Available now: sign-in with Google (guest list), an administration page
(accounts and activity only), the import formats (JSON and Markdown) with a paste-and-preview page,
and the public format page. Meals and stock are not stored yet.

Meal suggestions are general ideas, not medical or nutritional advice.

## Public format page

The server publishes, without sign-in and without any user data:

- `/format`: readable page with a ready-to-copy prompt for an AI assistant;
- `/format.md`: the specification as plain text;
- `/format/meals.schema.json`, `/format/stock.schema.json` (`stock@1`), `/format/stock2.schema.json` (`stock@2`: food sheets with category, calories, portions and best-before date): JSON Schemas. `/format/structures.schema.json`, `/format/settings.schema.json`: meal structures and settings (points budgets).

The examples in the specification are parsed by the tests, so they cannot go stale.

## Development

Node 22 and npm.

```sh
npm install
npm test            # unit tests (shared, server)
npm run typecheck
npm run build       # builds apps/web/dist
npm run dev         # server on :3000, web on :5173 (proxied); signs in a fictitious admin, no Google needed
cp .env.example .env   # then fill it; docker compose up --build   # one container on :3000
```

Layout: `packages/shared` (zod schemas, parsers, specification text), `apps/server` (Fastify),
`apps/web` (Vite + TypeScript, no framework). `scripts/check-no-sensitive.sh` blocks data files and secrets.

## Accounts and data

- Sign-in with Google (authorization code + PKCE). Only e-mail addresses on the **guest list** can sign in:
  the administrator (`ADMIN_EMAIL`) invites people from the Administration page.
- Session cookies are `HttpOnly`, `SameSite=Lax`, and `__Host-` prefixed over https (a sibling subdomain cannot plant them).
- The administrator sees accounts and activity only, never anyone's meals or stock.
- Everyone can erase their own account and all their data.
- Data lives in a SQLite file, `diet.db`, in `/data` in the container (`DIET_DATA_DIR`), which is the host folder `DATA_DIR`.
  Every table holding a person's data must reference `users(id) ON DELETE CASCADE` (a test checks it).

## Deploy (Coolify)

GitHub Actions builds the image and publishes it on GHCR (`ghcr.io/monolithoid/diet-tracker`, tags
`latest` and `sha-<commit>`) on every push to `main`. In Coolify use the **Docker Compose** build
pack on `docker-compose.yml`; the container listens on port 3000. Set the variables listed at the top
of that file (`PUBLIC_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ADMIN_EMAIL`, `TRUST_PROXY=1`) and add
`<PUBLIC_URL>/auth/callback` to the authorised redirect URIs of the Google client. Without them the server
refuses to start. User data goes on a persistent folder of the host, mounted on `/data`
(`DATA_DIR`, default `/opt/diet/data`; the container itself reads `DIET_DATA_DIR`): create it before the first deploy with
`mkdir -p /opt/diet/data && chown 1000:1000 /opt/diet/data`. The database is created there.
If the package is private, give Coolify a registry token with the `read:packages` scope, or make the
package public in GitHub (Packages settings).

## License

[MIT](LICENSE)
