# diet-tracker — working rules

Public repository: code and generic documentation only.

## Language and commits

- Code, comments, docs, commit messages and PRs in **English**.
- Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `test:`...).
- No direct push to `main`: one branch and one PR per change; ask before merging.

## Stack

- Monorepo (npm workspaces), TypeScript everywhere.
- `packages/shared`: zod schemas, parsers (JSON and Markdown), specification and AI prompt text. Single source of truth: the published JSON Schemas are generated from the zod schemas.
- `apps/server`: Fastify; public format pages (`publicFormat.ts`), `/healthz`, serves `apps/web/dist`.
- `apps/web`: Vite + TypeScript, no framework. Pasted text is never inserted as HTML (`textContent` only).
- SQLite (`node:sqlite`) in `DIET_DATA_DIR` (`/data` in the container; `DATA_DIR` is the host folder, read by the compose file only), migrations in `apps/server/src/db.ts`. Every table with a person's data has `user_id REFERENCES users(id) ON DELETE CASCADE` (tested). Data is only reached through the signed-in user's id.
- Sign-in: Google, guest list, session cookie (hashed in the database). Everything under `/api` needs a session; admin routes need the `admin` role and return account fields only.
- Docker image (non-root user, healthcheck), deployed with Coolify.
- The formats are a public contract: an incompatible change means a new `format` version (`@2`).
- Look: colours of the logo (near-black `#131311`, cream `#fdecd6`, lime `#c5e713`) as CSS variables in `apps/web/src/styles.css`; the public `/format` page repeats them in `publicFormat.ts`. Layout like the other sites: top bar with the three-bar burger, logo and tab title; side drawer (hidden by default, `inert` when closed, closed by Escape or the scrim) with the tabs and the account at the bottom. Icons and logos are in `apps/web/public/`.
- Site interface in French; code, comments, commits and PRs in English.

## Privacy

- Diet and health data: never commit real user data, not even as test fixtures. Fixtures are invented.
- The only public part of the site is the format specification page; everything else requires sign-in.
- The admin page shows accounts and activity only, never meals or stock content. Never log meal or stock content.
- No Google ids, real e-mail addresses or hosts in the code, tests or examples: use `@example.test`.
- Run `scripts/check-no-sensitive.sh` before committing (`--staged` for staged files).
- No secrets, tokens, IPs or host names in the repository; use environment variables.
