# Rules for AI coding agents

These rules apply to all agents that change this repository. Read them before you make a change.

## Scope

- Do only the work of the current milestone. Do not start the next milestone without approval.
- Build for the end goal architecturally. Build only for the next release functionally.
- Do not make empty packages, empty modules or abstractions that nothing uses.
- Do not create external resources (GitHub, Neon, Vercel) or deploy without approval.

## Standing rules

- Do not change production applications or production data.
- Do hosted writes or change permissions or settings only when the current request explicitly approves the action.
- Preserve `v0.1-completion-docs`, `v0.2-local-acceptance-docs`, and `v0.3-github-pilot-live-docs`.
- Keep hosted CLI access deferred. Keep v0.1 daily-use acceptance and the full v0.3 milestone acceptance open.
- Run database and browser suites sequentially against guarded synthetic test infrastructure.
- Remove private baseline files after the preservation comparison.
- Limit each report to approximately 10 bullets.

## Current state (Implemented)

- Development serves `d06ff2d50405be15b7d7ec05f00aa78fe5c936c1` with the open PR list, task PR picker, completed-session PR links, and branch list. Live tests passed for the PR empty states. Populated PR behavior is covered by synthetic tests and remains unverified live.
- The live branch list test confirmed loading only on request, keyboard pagination, and all 30 branch names in order across two pages. Synthetic tests cover the 50-page cap, which remains unverified live.
- GitHub App `6077506` has Metadata, Pull requests, and Contents read access on `AtanasRaev/developer-workspace` only. Webhooks are disabled.
- This section records the development state. Each future deployment or permission change requires explicit approval.

## Dependencies

- Use pnpm only. Do not use npm or yarn to install packages.
- Pin exact versions. Do not use `^` or `~` (`.npmrc` sets `save-exact=true`).
- Before you install a package, check its latest version and its peer dependencies with `pnpm view <package> version peerDependencies`.
- Prefer versions that are at least 14 days old.
- Install only the packages that the current milestone needs.
- Commit `pnpm-lock.yaml` with each dependency change.

## Architecture

- The application is a modular monolith. Each business domain has its own module in `apps/web/src/modules/<domain>/`.
- All clients (web app, CLI, agents) use the same REST API (`/api/v1`). Do not duplicate business logic between clients.
- Every workspace-owned record has an indexed `workspaceId`. (Applies from v0.1, which adds the first workspace-owned tables.)
- The server must check workspace membership for each workspace-scoped operation. Do not trust a workspace ID from a client. Use `requireWorkspaceMember` or `requireWorkspaceRole` in `apps/web/src/modules/workspaces/authorization.ts`.
- Workspace-scoped queries use the `workspaceId` that `requireWorkspaceMember` or `requireWorkspaceRole` returns. Never use a raw client value in the query.
- Put business logic in `apps/web/src/modules/<domain>/`. Route files call these functions. Use `apiHandler` (`apps/web/src/lib/api/handler.ts`) for each `/api/v1` route. A route that has only `GET` also exports the handlers of `getOnlyRouteHandlers` (`apps/web/src/lib/api/fallback.ts`). Read `docs/api.md` first.
- `@devws/contracts` (`packages/contracts`) contains only Zod schemas, types and constants. Do not put server-only code, database clients, credentials or Node.js APIs into it.
- Server components read the session only through `getPageSession` or `requirePageSession` (`apps/web/src/lib/page-session.ts`). These functions do not refresh the session. Do not call `requireAuth` with a refresh in a server component.
- Do not add the Better Auth plugin `nextCookies`. Read "Page sessions" in `docs/security.md` first.
- Client components (`"use client"`) must not import server-only modules (database, authentication configuration, logger, environment validation).
- Add only the UI components that pages use. Read `docs/frontend.md` first.
- The server and the database are the source of truth for time and money. Do not calculate them only in the frontend.
- Read `docs/database.md` before you change the schema. Do not remove the manual constraints in the migrations.
- Integration tests and E2E tests use only the test database (`TEST_DATABASE_URL`, name ends with `_test`). Do not weaken the test database guard. Read `docs/testing.md` first.
- Do not run the integration tests and the E2E tests at the same time. They share the test database and the rate-limit counters.

## Security

- Do not commit secrets. Only `.env.example` with placeholder values goes into Git.
- Do not write passwords, tokens, cookies or secrets to logs.
- Write logs only through `getLogger()` (`apps/web/src/lib/logger.ts`). Use fixed messages and fixed event names. Do not pass `Error` objects, error messages, stacks, headers, bodies, emails or other request data. For an error, log `reduceLogArg(error)` (class name and safe code only).
- Do not use `dangerouslySetInnerHTML`. Do not add inline scripts without the nonce. Do not change the Content Security Policy in `apps/web/src/lib/security/csp.ts` without approval.
- Do not upload local paths, source code, AI prompts or credentials without explicit user consent.
- Do not change the rate limits, the Origin and CSRF settings, the registration allowlist, the password length or the session cookie cache in `apps/web/src/lib/auth.ts` without approval. Read `docs/security.md` first.
- Do not enable a Better Auth endpoint without approval. When you upgrade Better Auth, update `ENABLED_AUTH_ROUTES` and `DISABLED_AUTH_PATHS` in `apps/web/src/lib/auth.ts`.

## Quality

- Run `pnpm lint`, `pnpm typecheck` and `pnpm build` before each commit.
- Add tests for each change to time tracking, finance or authorization.
- Run `pnpm test:e2e` after each change to pages, forms, authentication flows or the Content Security Policy.
- Write documentation in ASD-STE100 Simplified Technical English. Mark each section **Implemented** or **Planned**.

## CI and deployment

- Read `docs/deployment.md` before you change `.github/workflows/`, `apps/web/vercel.json` or `apps/web/scripts/check-migrations.ts`.
- Keep `permissions: contents: read` at the top of each workflow. Add a permission only to the job that needs it.
- Pin each third-party action to a full commit SHA with a version comment. Pin container images to an exact tag and a digest. Pin the Vercel CLI to an exact version.
- Do not use `${{ }}` with secrets or event data inside a `run` script. Give the values to the step through `env`.
- Do not rename the CI job `Verify`. The deploy guard (`apps/web/scripts/deploy-guard.ts`) and the review procedure use this name.
- Do not add secrets to `ci.yml`. CI uses only synthetic test values.
- Migrations must follow expand-and-contract. Do not add `-- expand-contract-approved` to a migration without approval. Do not change a migration that is in `main`.
- Do not deploy, and do not change Vercel, Neon or GitHub settings, without approval. The deployment is manual (`workflow_dispatch` on `main`). Keep the ref check, the deploy guard and the tip checks in `deploy-dev.yml`.
- Do not add `environment:`, `workflow_run` or new secrets to the workflows without approval. The repository is private on GitHub Free: repository secrets are available to runs on each branch.

## Work process

- Each milestone uses its own branch (`v0.0.N-<name>`) and one reviewed commit or pull request.
- GitHub Free has no branch protection for this private repository. Thus review before merge is a procedure (refer to "Review before merge" in `docs/deployment.md`):
  - Do the work on the milestone branch. Do not commit to `main`.
  - An independent review of the branch happens before the owner merges.
  - CI `Verify` must be green for the branch head commit. The owner checks this by hand in the Actions tab.
  - The owner merges with `git merge --ff-only`. Agents do not merge.
  - Nobody force-pushes to `main`.
- At the end of a milestone, report the changes, the checks and their results, the blockers and the deviations from the plan.
