# Changelog

All notable changes to this project are in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The versions follow the roadmap in [docs/roadmap.md](docs/roadmap.md). The v0.0.x milestones are internal milestones of v0.0. They are not published releases. Links to the version comparisons are added when the GitHub repository exists.

## [Unreleased]

<!-- api-breaking-change-approved: sha256:c5470e28e57f6b330c0ee0c0f30759d85b53402eece56ce36975530ca2b72d14 Document the existing terminal control response, feedback message limit after trim, and task title validation. -->

### Fixed

- The Herdr identity read-count test clears cached query plans before it measures indexed reads. The test prepares a sequential-scan plan first and keeps its two-row limit.

- OpenAPI includes the report and Herdr routes, terminal timer control responses and query parameter, the 400 response for mixed authentication on account and invitation reads, and the feedback message limit after trim.

- The feedback form counts Unicode code points after it removes leading and trailing whitespace. OpenAPI specifies the existing title, Herdr identifier, and device limit rules.

- The webhook ledger runbook test checks the current revision in a shallow clone and skips only historical cases with missing commits.

### Changed

- The production rollback procedure explains the effect of workflow cancellation on database changes and Vercel operations.
- The Herdr link guard uses an indexed record of accepted identities. Intake updates the record in the receipt transaction.
- The email verification accessibility test waits for the success page title before it runs Axe.

- The Herdr pages show readable UTC times, durations, device labels, and headings for history and activity groups. Saved links show the current agent type, the type from the current reading at link creation, or the generic Agent label. Device revocation requires confirmation, and web enrollment and CLI login show a consent statement.

### Added

- An authorization matrix for the published API operations and app pages, with integration tests for the common authentication and Origin checks and browser tests for page access. The integration tests also check successful calls to 39 additional operations with the applicable signed-in accounts.
- Authorization tests for machine credential types and revocation, signed report retries, foreign and absent resource IDs, and Team and platform roles on app pages.

- API route and schema coverage tests, an OpenAPI compatibility check in CI, deprecation header support, and a release and maintenance procedure.

- Added Herdr CLI fault tests for offline operation, an in-flight upload, HTTP 503, a connection reset, revocation, local stop, and restart. The tests also check queue recovery after process termination before acknowledgment.
- The app header shows a Beta notice and opens a feedback form. Users can see their submissions and status in Account settings and the personal export. Platform admins can review submissions, add notes, and change status with an audit record.

- Platform admins can search users, grant Free or Pro, and revoke grants. Account settings show the effective plan and its end time. Both plans permit the existing features and limits.

- Implemented v0.1 slice 8, manual repository and pull-request links. It is deployed to development. The owner accepted v0.1 for daily use. Release is pending.
- Team Owners can manage Team projects and tasks and access Team financial data. Team Members can read projects and tasks and change only the status of their assigned active tasks.

## [0.3.0] - 2026-12-12 — GitHub integration

### Added

- Connect a project in the configured Personal workspace to the selected GitHub repository. View open pull requests, branches, default-branch commits, and issues on request.
- Select pull requests for tasks and completed timer sessions. The GitHub webhook updates the merge state on linked sessions.
- Verified the development webhook end to end for [PR #1](https://github.com/AtanasRaev/developer-workspace/pull/1). The linked 13-second session showed **Merged**. GitHub App **Recent Deliveries** status and delivery latency remain unverified.
- The relay accepted v0.3 on the owner's behalf. The [acceptance evidence](docs/github-repository-pilot.md#v03-acceptance-evidence-implemented) records the live checks and the remaining link limits.

## [0.2.0] - 2026-12-12 — CLI, API tokens and agent skills

### Added

- Added explicit project setup, terminal timer controls, project task reads, Linux keyring login and logout, and a guided Codex timer skill. The owner accepted the local Linux workflow.
- Verified hosted CLI setup and timer status at the stable development URL with a scoped **Read and start** bearer token. An unauthenticated workspace API request returned HTTP 401. The generated deployment URL challenged anonymous requests. A separate Preview deployment check remains unverified.

## [0.0.7] - 2026-12-01 — Deployment and documentation

### Fixed after the first hosted deployment

- Resolve the generated deployment URL and stable origin through the Vercel API with a project-scoped token. Vercel CLI 65.16.0 `inspect` requests account identity and fails with this token even when upload succeeds. The check requires matching READY deployment IDs from the expected project and keeps API responses out of logs.

### Added

- CI workflow `.github/workflows/ci.yml` (job `Verify`): frozen install, lint, typecheck, format check, migration check for pull requests, migrations on a new PostgreSQL service container, unit, integration and E2E tests, and a build without secrets.
- Deploy workflow `.github/workflows/deploy-dev.yml`: a manual run on `main` (refer to "Changed" below), one deployment at a time, migration compatibility check, `prisma migrate deploy` on Neon `development`, Vercel `pull` / `build` / `deploy --prebuilt --prod`, smoke tests through Vercel Deployment Protection.
- Migration compatibility check `apps/web/scripts/check-migrations.ts` (`pnpm --filter @devws/web db:check-migrations`) with unit tests. It stops new migrations with `DROP`, `RENAME` or `ALTER ... TYPE` without the `-- expand-contract-approved` marker, and changed applied migrations.
- `apps/web/vercel.json` (Git deployments off, Next.js, frozen install) and `engines.node: 24.x` in `apps/web/package.json`.
- Documentation: `docs/deployment.md`, `docs/architecture.md`, `docs/vision.md`, `docs/roadmap.md`, this changelog.

### Changed

- `tests/e2e/no-javascript.spec.ts` checks all response headers for the credentials and fails after 15 seconds with a clear message when a form does not send a native `POST`.
- `tests/e2e/support/start-server.ts` prints the path of the server output file when `next start` stops with an error.
- `docs/security.md`: Next.js keeps the body of a native form `POST` in memory (up to 10 MB) for the proxy. A larger body gives one warning line without form values.
- `docs/testing.md`: recovery steps for "Process from config.webServer was not able to start" and the CI test run.

### Fixed (review of the first v0.0.7 commit)

- CI checked out one commit for pull requests (`fetch-depth` expression with a falsy `0`), so the migration check failed on each pull request. CI now uses `fetch-depth: 0`. A unit test guards `ci.yml`.
- CI concurrency on `main` could cancel a waiting run. Each commit on `main` now has its own group.
- The migration check accepts the approval marker only as a real `--` line comment, not in strings, block comments, dollar-quoted bodies or identifiers.
- The deploy workflow hides Vercel URLs, IDs and the team scope from the public logs (`.github/scripts/vercel-cli.sh`, masks, fixed messages).

### Changed (owner decision: private repository on GitHub Free)

- The deploy workflow is manual only (`workflow_dispatch`), without a GitHub environment, with repository secrets. It refuses a run that is not on `main`, a commit that is not the tip of `main` (checked at the start, before the migration and before the deployment) and a commit without a successful CI `Verify` run on a push to `main` (`apps/web/scripts/deploy-guard.ts`, with unit tests).
- Review before merge is a documented procedure (no branch protection): milestone branch, independent review, green `Verify` on the branch head, fast-forward merge, no force push to `main`. Definition of done items 8 to 10 are changed to match.
- CI runs the migration check for pushes too (base: the merge base with `origin/main`, or the previous tip of `main`).
- The migration check ends a `--` comment at `\r` (as PostgreSQL does) and ignores a UTF-8 byte order mark.

## [0.0.6] - 2026-12-01 — Testing and security

### Added

- Vitest unit and integration tests for the v0.0.6 test plan, Playwright E2E tests (sign-up, overview, sign-out, sign-in, CSP, layout), the fresh-migration test.
- A safe native form submission: `method="post"` to the page itself and a `<noscript>` notice, so that credentials never go into a URL without JavaScript.

## [0.0.5] - 2026-12-01 — Frontend foundation

### Added

- Sign-up, sign-in, the signed-in overview (`/app`), the landing page, loading, error and 404 pages.
- Proxy with a nonce-based Content Security Policy and an optimistic session check for `/app`. Security headers on all responses.
- Page sessions without refresh (`getPageSession`, `requirePageSession`) and a session keep-alive request.
- Fixed form error messages for Better Auth errors.

### Fixed

- CSP on all pages and on `next/link` prefetch requests, no `'strict-dynamic'`, server component errors logged as name and code only, accessibility fixes.

## [0.0.4] - 2026-12-01 — Workspace authorization and API foundation

### Added

- `@devws/contracts` with Zod schemas, error codes and the OpenAPI 3.1 document.
- `/api/v1` handler with request IDs, envelopes, validation, cursor pagination, readiness check and pino logs.
- `requireAuth` with repair of an incomplete personal setup, `requireWorkspaceMember`, `requireWorkspaceRole`.
- Routes `/api/v1/health`, `/ready`, `/me`, `/workspaces`, `/workspaces/{id}`, `/openapi.json`, and error envelopes for unknown paths and wrong methods.

## [0.0.3] - 2026-11-30 — Authentication

### Added

- Better Auth 1.7.25 with email and password, restricted registration (allowlist), database sessions and database rate limits.
- Better Auth tables (migration `20261130200000_auth`), personal workspace bootstrap.
- Validation of the authentication variables, a trusted-proxy setting for the client IP, fixed log messages.

### Security

- Only the necessary Better Auth endpoints are enabled. Unknown authentication paths are rejected before Better Auth.

## [0.0.2] - 2026-11-30 — Database foundation

### Added

- Prisma 7 with `@prisma/adapter-pg`, the first migration `20261130170000_init` (users, preferences, workspaces, memberships, manual constraints).
- Neon branches `development` and `test`, and the test database guard for tests and `DB_TARGET=test`.

### Security

- Separate test database credentials, `sslmode=verify-full`, a guard against ambiguous database URLs.

## [0.0.1] - 2026-11-30 — Repository and toolchain

### Added

- pnpm monorepo, Next.js 16, React 19, TypeScript, Tailwind CSS 4, ESLint, Prettier, AGPL-3.0 license, exact dependency versions.
