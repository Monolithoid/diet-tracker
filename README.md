# diet-tracker

A small website that composes meals from what you have in stock and a budget of points
(1 point = 50 kcal), and tells you what to buy.

Tabs: **Meals** (a proposal for breakfast, lunch or dinner, within the budget and the structure
of the meal; recipes you liked come first), **Stock** (with a food sheet per food: category,
calories, portions, best-before date), **Sheets** (completes the missing food sheets), **Shopping
list** (for the meals of a chosen range: need in points per category, minus the stock, spread over a
few foods), **Import** and **Settings** (points budgets, tolerance, meal structure). The stock, the
structures and the settings are imported by copy/paste in a strict JSON or Markdown format, which an
AI assistant can produce after asking you a few questions. A public page describes that format so any
assistant can read it. There is no meal import any more: meals are generated.

Meal proposals are general ideas, not medical or nutritional advice.

## Public format page

The server publishes, without sign-in and without any user data:

- `/format`: readable page with a ready-to-copy prompt for an AI assistant;
- `/format.md`: the specification as plain text;
- `/format/stock.schema.json` (`stock@1`), `/format/stock2.schema.json` (`stock@2`: food sheets with category, calories, portions and best-before date): JSON Schemas. `/format/structures.schema.json`, `/format/settings.schema.json`: meal structures and settings (points budgets).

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

## Install as an app

The site can be installed from the browser (Chrome or Edge, on Android or a computer), without a store:
use "Installer l'application" in the menu, or the browser's own install entry. It needs https and a
network connection (nothing is cached for offline use). While the site is in front, installed or not,
the screen is kept on.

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
