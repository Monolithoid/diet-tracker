# diet-tracker — working rules

Public repository: code and generic documentation only.

## Language and commits

- Code, comments, docs, commit messages and PRs in **English**.
- Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `test:`...).
- No direct push to `main`: one branch and one PR per change; ask before merging.

## Planned stack

- `web/`: Vite + TypeScript, no framework.
- `server/`: FastAPI (Google sign-in, admin page, API), data in a directory mounted at `/data`.
- Docker image, deployed with Coolify.

## Privacy

- Diet and health data: never commit real user data, not even as test fixtures. Fixtures are invented.
- The only public part of the site is the format specification page; everything else requires sign-in.
- The admin page shows accounts and activity only, never meals or stock content.
- Run `scripts/check-no-sensitive.sh` before committing (`--staged` for staged files).
- No secrets, tokens, IPs or host names in the repository; use environment variables.
