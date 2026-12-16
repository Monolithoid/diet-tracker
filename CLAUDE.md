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
- Docker image (non-root user, healthcheck), deployed with Coolify.
- The formats are a public contract: an incompatible change means a new `format` version (`@2`).
- Site interface in French; code, comments, commits and PRs in English.

## Privacy

- Diet and health data: never commit real user data, not even as test fixtures. Fixtures are invented.
- The only public part of the site is the format specification page; everything else requires sign-in.
- The admin page shows accounts and activity only, never meals or stock content.
- Run `scripts/check-no-sensitive.sh` before committing (`--staged` for staged files).
- No secrets, tokens, IPs or host names in the repository; use environment variables.
