# Testing

This document describes the automated tests, the commands that run them, and the safety rules for the test database.

## Test levels (Implemented, v0.0.6)

| Level       | Tool              | Location                      | Database                        | Command                 |
| ----------- | ----------------- | ----------------------------- | ------------------------------- | ----------------------- |
| Unit        | Vitest 4.1.12     | `apps/web/tests/unit/`        | None                            | `pnpm test`             |
| Integration | Vitest 4.1.12     | `apps/web/tests/integration/` | Test database, behind the guard | `pnpm test:integration` |
| End-to-end  | Playwright 1.65.1 | `apps/web/tests/e2e/`         | Test database, behind the guard | `pnpm test:e2e`         |

- Unit tests do not connect to a database. The tests of `packages/contracts` are in `apps/web/tests/unit/contracts.test.ts`.
- Integration tests use the real PostgreSQL test database (`TEST_DATABASE_URL`). The files run one after the other (`fileParallelism: false`). Each file deletes all rows before each test (`resetTestDatabase`).
- E2E tests use Chromium against a production build of the web app (`next build`, then `next start` on port 3100). The server uses the test database.
- Shared test helpers are in `apps/web/tests/setup/` (Vitest) and `apps/web/tests/e2e/support/` (Playwright).

## Safety rules (Implemented, v0.0.6)

1. Tests change data only in the test database. The database name must end with `_test`. The test database guard (`apps/web/prisma/db-target-guard.ts`) checks the URL before each connection. Refer to "Test database guard" in [docs/database.md](database.md). Do not make the guard weaker.
2. Before a test deletes data, it reads `current_database()` from the server. The name must end with `_test`.
3. Do not run the integration tests and the E2E tests at the same time. Do not run two integration runs or two E2E runs at the same time. They use the same test database and the same rate-limit counters.
4. The tests use synthetic secrets and synthetic email addresses (`@example.com`). They do not read authentication values from `apps/web/.env`.
5. Do not print, log or save the database URLs. The tests do not show the output of the Prisma CLI, because it can contain the host name.
6. Screenshots and traces of the E2E tests show synthetic users only. They are in `apps/web/test-results/`. Git ignores this directory.
7. Do not commit browser binaries.

## Run the tests (Implemented, v0.0.6)

Run these commands in the repository root.

1. Run the unit tests:

   ```sh
   pnpm test
   ```

2. Make sure that `TEST_DATABASE_URL` is in `apps/web/.env` and that the migrations are applied to the test database. Refer to "Neon setup" in [docs/database.md](database.md).

3. Run the integration tests:

   ```sh
   pnpm test:integration
   ```

4. Install the Chromium browser for Playwright. Do this one time, and again after each Playwright update:

   ```sh
   pnpm --filter @devws/web exec playwright install chromium
   ```

5. Run the E2E tests. Wait until the integration tests are complete first:

   ```sh
   pnpm test:e2e
   ```

`pnpm test:e2e` makes a production build first. Thus it needs network access for the font download (see "Known limitations" in `README.md`).

### Linux libraries for Chromium

Chromium needs system libraries (for example `libnss3`, `libgbm1` and `libasound2`). If the browser does not start because a library is missing, do one of these steps:

- Install the libraries with the package manager of the system. The command asks for root access (`sudo`):

  ```sh
  pnpm --filter @devws/web exec playwright install-deps chromium
  ```

- Without root access: download the Debian packages of the missing libraries (`apt-get download <package>`), unpack them with `dpkg-deb -x <file>.deb <directory>`, and add the library directories to `LD_LIBRARY_PATH`. For example:

  ```sh
  export LD_LIBRARY_PATH="<directory>/lib/x86_64-linux-gnu:<directory>/usr/lib/x86_64-linux-gnu"
  pnpm test:e2e
  ```

To keep the browsers in a different directory, set `PLAYWRIGHT_BROWSERS_PATH` for the install command and for the test command.

## E2E test server (Implemented, v0.0.6)

`apps/web/playwright.config.ts` starts the server. The environment comes from `apps/web/tests/e2e/support/env.ts`.

| Variable                | E2E value                                                           |
| ----------------------- | ------------------------------------------------------------------- |
| `DATABASE_URL`          | `TEST_DATABASE_URL`, after the test database guard                  |
| `DIRECT_URL`            | Empty                                                               |
| `BETTER_AUTH_SECRET`    | A synthetic value. It is not a secret.                              |
| `BETTER_AUTH_URL`       | `http://localhost:3100`                                             |
| `SIGNUP_ALLOWED_EMAILS` | `e2e-flow@example.com,e2e-long-name@example.com`                    |
| `AUTH_TRUSTED_PROXY`    | `none` (all clients share one rate-limit counter for each path)     |
| `__NEXT_PROCESSED_ENV`  | `true`. Next.js then does not load `apps/web/.env` into the server. |

- The configuration reads only `TEST_DATABASE_URL`, `DATABASE_URL` and `DIRECT_URL`: first from the process environment, then from `apps/web/.env`. It does not load the file into the process environment. `DATABASE_URL` and `DIRECT_URL` are used only for the guard comparison. The server does not get them.
- One worker runs the tests, one after the other. Before each test, a fixture deletes all `RateLimit` rows in the test database. Thus the sign-up limit (3 in 60 seconds) and the sign-in limit (5 in 60 seconds) do not stop a test, also when you run the suite two times in a row.
- Before and after the run, the global setup and teardown delete the E2E users (and their workspaces) and the `RateLimit` rows. The E2E tests do not delete other data.
- The `test` fixture (`apps/web/tests/e2e/support/fixtures.ts`) records each Content Security Policy violation in the browser (console messages and `securitypolicyviolation` events). A test fails when the list is not empty.
- **Risk:** `__NEXT_PROCESSED_ENV` is an internal value of `@next/env` (Next.js 16.4.6). A Next.js update can remove it. Then Next.js loads `apps/web/.env` again, but only for variables that the E2E configuration does not set. After a Next.js update, make sure that the E2E server does not load the file.
- On a failure, Playwright keeps a screenshot and a trace in `apps/web/test-results/e2e/`.

## Fresh migration test (Implemented, v0.0.6)

`apps/web/tests/integration/fresh-migration.test.ts` makes sure that `prisma migrate deploy` applies all migrations to an empty database.

1. It makes a new, empty schema (`fresh_migration_<random>`) in the test database.
2. It runs `prisma migrate deploy` with `DB_TARGET=test` and `schema=<name>` in `TEST_DATABASE_URL`. Thus the test database guard in `prisma.config.ts` runs first.
3. It makes sure that all migrations are applied, that all tables exist, and that the manual constraints exist.
4. It drops the schema.

The test does not change the `public` schema, the development database or other branches. It creates no external resources.

## Coverage of the v0.0.6 test plan (Implemented, v0.0.6)

All files are in `apps/web/tests/`.

| Plan row                                                       | Expected result                                       | Tests                                                                                                                                                                 |
| -------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Env validation                                                 | Pass                                                  | `unit/env.test.ts`, `unit/db-guard.test.ts`, `unit/migration-target.test.ts`                                                                                          |
| Error mapping                                                  | Pass                                                  | `unit/api-handler.test.ts`, `unit/contracts.test.ts`, `unit/auth-errors.test.ts`, `unit/prisma-errors.test.ts`, `unit/api-fallback.test.ts`                           |
| Role checks                                                    | Pass                                                  | `integration/authorization.test.ts` (`requireWorkspaceMember`, `requireWorkspaceRole`)                                                                                |
| Request ID propagation                                         | Pass                                                  | `unit/request-context.test.ts`, `unit/api-handler.test.ts`, `integration/auth-route.test.ts`, `integration/api-logging.test.ts`                                       |
| Registration (allowed email)                                   | Account created                                       | `integration/auth-registration.test.ts` ("sign-up with an allowed email"), `e2e/auth-flow.spec.ts`                                                                    |
| Empty allowlist                                                | All registrations rejected                            | `integration/auth-registration.test.ts` ("rejects all emails when the allowlist is an empty / a missing value"), `unit/signup-allowlist.test.ts`                      |
| Allowlist normalization (`" User@Example.COM "`)               | Matches `user@example.com`                            | `unit/signup-allowlist.test.ts`, `integration/auth-registration.test.ts` ("normalizes the allowlist entries")                                                         |
| Email not in allowlist                                         | Rejected                                              | `integration/auth-registration.test.ts` ("sign-up with an email that is not allowed")                                                                                 |
| Bootstrap                                                      | One PERSONAL workspace, OWNER membership, preferences | `integration/bootstrap.test.ts`, `unit/bootstrap.test.ts`                                                                                                             |
| Duplicate bootstrap                                            | No duplicates                                         | `integration/bootstrap.test.ts` ("returns the same workspace on a repeated call")                                                                                     |
| Concurrent bootstrap (`Promise.all` × 10)                      | One of each record                                    | `integration/bootstrap.test.ts` ("gives one workspace to 10 concurrent calls"), `integration/authorization.test.ts` ("repairs once under 10 concurrent requests")     |
| Recovery: delete preferences, then membership, `requireAuth()` | Missing records recreated, no duplicates              | `integration/authorization.test.ts` ("recreates missing preferences, then a missing membership")                                                                      |
| Login / logout                                                 | Session created / session invalid after logout        | `integration/auth-session.test.ts`, `integration/authorization.test.ts` ("rejects a session after sign-out"), `e2e/auth-flow.spec.ts`                                 |
| Expired session (`expiresAt` in the past)                      | 401                                                   | `integration/api-v1.test.ts` ("forwards the cleared cookie with the 401 for an expired session"), `integration/authorization.test.ts`                                 |
| Untrusted `Origin` on sign-in                                  | Rejected                                              | `integration/auth-origin.test.ts`                                                                                                                                     |
| 6 failed sign-ins in 60 s                                      | 6th → 429                                             | `integration/auth-client-ip.test.ts` (`AUTH_TRUSTED_PROXY=none`), `integration/auth-rate-limit.test.ts`                                                               |
| Unauthenticated `/api/v1/me`                                   | 401                                                   | `integration/api-v1.test.ts`                                                                                                                                          |
| Own workspace                                                  | 200                                                   | `integration/api-v1.test.ts` ("returns the workspace to a member")                                                                                                    |
| Other user's workspace                                         | 404 `WORKSPACE_NOT_FOUND`                             | `integration/api-v1.test.ts`, `integration/api-logging.test.ts` (definition of done, item 7)                                                                          |
| Workspace list (2 users, each with workspaces)                 | Never contains the other user's workspace             | `integration/api-v1.test.ts` ("never returns another user's workspaces")                                                                                              |
| Insufficient role (seeded VIEWER, test-only route)             | 403                                                   | `integration/authorization.test.ts` ("requireWorkspaceRole")                                                                                                          |
| Invalid workspace ID                                           | 400 `VALIDATION_ERROR` with `requestId`               | `integration/api-v1.test.ts` ("returns 400 for an ID that is not a UUID")                                                                                             |
| Log redaction during sign-in                                   | No password, cookie, token, secret                    | `integration/auth-logging.test.ts`, `integration/api-logging.test.ts`, `unit/logger.test.ts`, `unit/auth-log.test.ts`                                                 |
| `/ready` with unreachable database                             | 503, no connection details                            | `integration/ready-unreachable.test.ts` (route, refused connection), `integration/api-logging.test.ts`, `unit/readiness.test.ts` (timeout), `unit/api-routes.test.ts` |
| Fresh migration                                                | `prisma migrate deploy` on an empty database succeeds | `integration/fresh-migration.test.ts`                                                                                                                                 |
| E2E: sign up → overview → logout → login                       | Pass                                                  | `e2e/auth-flow.spec.ts`                                                                                                                                               |

Other E2E tests:

| Test                                                                                      | File                                       |
| ----------------------------------------------------------------------------------------- | ------------------------------------------ |
| A wrong password shows the fixed error and does not sign in                               | `e2e/auth-flow.spec.ts`                    |
| `/app` without a session redirects to `/sign-in`                                          | `e2e/auth-flow.spec.ts`                    |
| No horizontal scroll at 320 px, also with a 200-character name                            | `e2e/layout.spec.ts`                       |
| CSP header on `/`, `/sign-in`, `/sign-up`, `/app` and the 404 page, and no CSP violations | `e2e/csp.spec.ts`, `e2e/auth-flow.spec.ts` |

### Definition of done, item 7 (Implemented, v0.0.6)

The plan made this check manual. `integration/api-logging.test.ts` ("one request ID for all logs of a request") does it automatically: user B requests the workspace of user A. The response is `404 WORKSPACE_NOT_FOUND`, and `error.requestId` is the same as the `x-request-id` header. Each log line of the request has this `requestId` and the user ID of user B.

## Planned

- (Planned, v0.0.7) CI runs the unit, integration and E2E tests against a new PostgreSQL service container for each run, and `prisma migrate deploy` on that empty database.
