# Testing

This document describes the automated tests, the commands that run them, and the safety rules for the test database.

## Test levels (Implemented, v0.0.6)

| Level       | Tool              | Location                      | Database                        | Command                 |
| ----------- | ----------------- | ----------------------------- | ------------------------------- | ----------------------- |
| Unit        | Vitest 5.1.2      | `apps/web/tests/unit/`        | None                            | `pnpm test`             |
| Integration | Vitest 5.1.2      | `apps/web/tests/integration/` | Test database, behind the guard | `pnpm test:integration` |
| End-to-end  | Playwright 1.66.1 | `apps/web/tests/e2e/`         | Test database, behind the guard | `pnpm test:e2e`         |

- Unit tests do not connect to a database. The tests of `packages/contracts` are in `apps/web/tests/unit/contracts.test.ts`.
- Set a 30-second timeout on each unit test that starts a child process or creates a temporary Git repository. This gives Git and Node.js time to start on slow CI runners. Keep the default timeout for the unit suite.
- The webhook ledger runbook test checks the current revision in all clones. In a shallow clone, it skips a historical case only when the commit is absent. Run `git fetch --unshallow` to make the other revisions available.
- Integration tests use the real PostgreSQL test database (`TEST_DATABASE_URL`). The files run one after the other (`fileParallelism: false`). Refer to "Database cleanup" for the time when the tests delete data.
- E2E tests use Chromium against a production build of the web app (`next build`, then `next start` on the selected port). The server uses the test database. For two E2E runs at the same time, each run needs its own port (`E2E_PORT`), test database and worktree. The default port is 3100.
- Shared test helpers are in `apps/web/tests/setup/` (Vitest) and `apps/web/tests/e2e/support/` (Playwright).

## Safety rules (Implemented, v0.0.6)

1. Tests change data only in the test database. The database name must end with `_test`. The test database guard (`apps/web/prisma/db-target-guard.ts`) checks the URL before each connection. Refer to "Test database guard" in [docs/database.md](database.md). Do not make the guard weaker.
2. Before a test deletes data or drops a schema, it reads `current_database()` from the server. The name must end with `_test`. Refer to "Guard checks" for each check.
3. Run the local integration and E2E suites in sequence. Never run two suites against the same database at the same time. They share the rate-limit counters. Parallel CI jobs use separate runners and databases.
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

   The GitHub webhook unit tests use `openssl` to make TLS certificates for the loopback server.

   The CLI tests in `apps/cli/src/herdr-connector.test.ts` start separate CLI processes with `--hooks`, a fake Herdr socket, and a loopback HTTPS intake. They use a fake clock for retry and inventory waits and HTTPS deadlines. Connector unit tests also use independent wall and monotonic clocks to check forward and backward clock changes, queue discard, and fresh baselines. The fault tests check SIGINT before the first successful upload, with queued observations, and while a response is pending. Separate tests give delayed HTTP 204 and HTTP 503 responses to the stopped connector and check for no new reads, uploads, or retries. The fault tests also check HTTP 503, a connection reset, HTTP 401 after revocation, and a restart after each fault. Two more checks terminate the process with SIGKILL after the fake intake saves an observation but gives no successful acknowledgment. The tests check the saved queue, temporary files, receipt IDs, order, gap flags, fresh baseline contents, subsequent observations, exit status, and stop messages. They need no hosted service. Run these tests separately with `pnpm --filter @devws/cli test`.

2. For each complete integration run, start a fresh disposable loopback cluster with PostgreSQL 17 or later. The webhook tests leave a schema and roles in the cluster. Set `TEST_DATABASE_URL` to a superuser login that owns the test database. Use SCRAM password authentication (`scram-sha-256`) for loopback connections. Trust authentication accepts stale passwords, so the role tests cannot verify password rotation. Apply the migrations to the guarded test database. The GitHub webhook tests provision synthetic roles. Refer to [Database roles](github-merge-webhook.md#database-roles-implemented-locally).

3. Run the integration tests:

   ```sh
   pnpm test:integration
   ```

4. Make a production build. Check the JavaScript budget:

   ```sh
   node apps/web/scripts/with-font-fixture.ts pnpm build
   pnpm --filter @devws/web exec node scripts/check-js-budget.ts
   ```

5. Install the Chromium browser for Playwright. Do this one time, and again after each Playwright update:

   ```sh
   pnpm --filter @devws/web exec playwright install chromium
   ```

6. Run the E2E tests. Wait until the integration tests are complete first:

   ```sh
   node apps/web/scripts/with-font-fixture.ts pnpm test:e2e
   ```

   The default browser run uses disabled billing. To test the enabled billing controls, run the billing test separately. The test uses synthetic environment values and intercepts the session requests and Stripe page navigations. The supplied API key causes the server to reject Stripe client creation if the request reaches the real billing route. CI runs both browser configurations in sequence.

   ```sh
   DEVWS_E2E_BILLING_ENABLED=1 node apps/web/scripts/with-font-fixture.ts pnpm test:e2e billing.spec.ts
   ```

The CI verification and Compose smoke builds use this fixture. It reads the Inter Latin font from the development package `@fontsource-variable/inter`.

Use a separate worktree for each concurrent E2E run. The launcher locks the worktree with an empty directory (`apps/web/.next-e2e-lock`). If a crash leaves this directory, first make sure that the build and the server stopped. Then remove the empty directory with `rmdir apps/web/.next-e2e-lock`.

**Caution:** `pnpm test:e2e` runs `next build` in `apps/web`. The build replaces the production build in `apps/web/.next`. After an E2E run, `pnpm start` uses the build of the E2E run. Run the command in step 4 again before you use `pnpm start` for other work.

### Linux libraries for Chromium

Chromium needs system libraries (for example `libnss3`, `libgbm1` and `libasound2`). If the browser does not start because a library is missing, do one of these steps:

- Install the libraries with the package manager of the system. The command asks for root access (`sudo`):

  ```sh
  pnpm --filter @devws/web exec playwright install-deps chromium
  ```

- Without root access: download the Debian packages of the missing libraries (`apt-get download <package>`), unpack them with `dpkg-deb -x <file>.deb <directory>`, and add the library directories to `LD_LIBRARY_PATH`. For example:

  ```sh
  export LD_LIBRARY_PATH="<directory>/lib/x86_64-linux-gnu:<directory>/usr/lib/x86_64-linux-gnu"
  node apps/web/scripts/with-font-fixture.ts pnpm test:e2e
  ```

To keep the browsers in a different directory, set `PLAYWRIGHT_BROWSERS_PATH` for the install command and for the test command.

### Herdr identity read-count test (Implemented, v0.9)

The test `checks a known identity without reading later receipts` in `tests/integration/herdr-monitoring.test.ts` measures the heap rows that the association guard reads. A database connection can keep a query plan from an earlier request. A change to `enable_seqscan` does not replace that cached plan. The test prepares a generic sequential-scan plan on the same connection. It then sets the planner options for the indexed check and runs `DISCARD PLANS` before the measurement. The test keeps the same positive and negative checks and the limit of two rows per table. Refer to [PostgreSQL plan caching](https://www.postgresql.org/docs/17/plpgsql-implementation.html#PLPGSQL-PLAN-CACHING) and [DISCARD](https://www.postgresql.org/docs/17/sql-discard.html).

## E2E test server (Implemented, v0.0.6)

`apps/web/playwright.config.ts` starts the server with `node tests/e2e/support/start-server.ts <port>`. The launcher uses the port from `E2E_PORT` (default 3100). This launcher runs `next build` and then `next start`. The values come from `serverEnv()` in `apps/web/tests/e2e/support/env.ts`.

| Variable                  | E2E value                                                           |
| ------------------------- | ------------------------------------------------------------------- |
| `DATABASE_URL`            | `TEST_DATABASE_URL`, after the test database guard                  |
| `DIRECT_URL`              | The same value as `DATABASE_URL`. The server does not use it.       |
| `BETTER_AUTH_SECRET`      | A synthetic value. It is not a secret.                              |
| `BETTER_AUTH_URL`         | `http://localhost:<port>` (default `http://localhost:3100`)         |
| `SIGNUP_ALLOWED_EMAILS`   | The three E2E emails (`e2e-*@example.com` in `env.ts`)              |
| `AUTH_TRUSTED_PROXY`      | `none` (credential limits use the path and normalized email)        |
| `TRUSTED_PROXY_HOPS`      | `0`                                                                 |
| `NEXT_TELEMETRY_DISABLED` | `1`                                                                 |
| `__NEXT_PROCESSED_ENV`    | `true`. Next.js then does not load `apps/web/.env` into the server. |

### Captured authentication mail (Implemented, v0.8)

Playwright sets `MAIL_TRANSPORT=capture`. The web server writes mail to `/tmp/devws-mail-<uid>-<port>`. The value of `<uid>` is the user ID of the server process. The value of `<port>` is the port in `BETTER_AUTH_URL`. The browser tests read the synthetic messages from this directory. Teardown removes the test messages. Integration tests replace mail delivery with capture in a separate temporary directory for each test file.

### Server environment (Implemented, v0.0.6)

- Playwright 1.66.1 merges `webServer.env` into a copy of its own process environment (`{ ...process.env, ...webServer.env }`). Thus all variables of your shell would go to the server. For example, a development `DATABASE_URL`, `BETTER_AUTH_SECRET` or `BETTER_AUTH_TRUSTED_ORIGINS`.
- To prevent this, Playwright gives the server values to the launcher as JSON in one variable (`DEVWS_E2E_SERVER_ENV`). The launcher (`childEnv` in `start-server.ts`) starts `next build` and `next start` with a new environment. This environment contains only:
  - the values of `serverEnv()`, and
  - the system and network variables in `PASSTHROUGH_KEYS` (`PATH`, `HOME`, `TMPDIR`, `LANG`, the proxy variables and `NODE_EXTRA_CA_CERTS`). They are not application settings.
- The launcher stops when `DATABASE_URL` is empty or is not equal to `DIRECT_URL`.
- The configuration reads only `TEST_DATABASE_URL`, `DATABASE_URL` and `DIRECT_URL`: first from the process environment, then from `apps/web/.env`. It does not load the file into the process environment. `DATABASE_URL` and `DIRECT_URL` are used only for the guard comparison. The server does not get them.
- When your shell exports a development `DATABASE_URL`, the guard compares `TEST_DATABASE_URL` with it. The server gets `TEST_DATABASE_URL` as `DATABASE_URL`. The development value does not go to the server. A `TEST_DATABASE_URL` in the shell has priority over the value in `apps/web/.env`.
- `__NEXT_PROCESSED_ENV`: in `@next/env` 16.5.3, `loadEnvConfig` reads the `.env` files, but it does not apply them when this value is set. Only the development server reloads the files with `forceReload`. `next build` and `next start` do not use `forceReload`.
- Checks: `apps/web/tests/unit/e2e-server-env.test.ts` gives `childEnv` a shell environment with development values. It makes sure that no development value goes to the server, and that `DATABASE_URL` and `DIRECT_URL` are the test URL. The test compares values only. It does not print them. `e2e/auth-flow.spec.ts` makes sure that the account of the sign-up is in the test database.
- **Risk:** `__NEXT_PROCESSED_ENV` is an internal value of `@next/env` (Next.js 16.5.3). A Next.js update can remove it. Then Next.js loads `apps/web/.env` again, but only for variables that the E2E configuration does not set. After a Next.js update, make sure that the E2E server does not load the file.

### Server output (Implemented, v0.0.6)

- The launcher writes the output of `next start` (stdout and stderr) to a temporary file: `<temporary directory>/devws-e2e-<random>/server.log`. Playwright does not print it. The output of `next build` is not in this file.
- `e2e/no-javascript.spec.ts` reads the file and makes sure that it does not contain the email or the password of the test.
- The global teardown deletes the directory. When a run stops before the teardown, the directory stays in the temporary directory of the system.

### Run rules (Implemented, v0.0.6)

- One worker runs the tests, one after the other. Before each test, a fixture deletes all `RateLimit` rows in the test database. Thus the sign-up limit (3 in 60 seconds) and the sign-in limit (5 in 60 seconds) do not stop a test, also when you run the suite two times in a row.
- Before and after the run, the global setup and teardown delete the E2E users (and their workspaces) and the `RateLimit` rows. The E2E tests do not delete other data.
- The `test` fixture (`apps/web/tests/e2e/support/fixtures.ts`) records each Content Security Policy violation in the browser (console messages and `securitypolicyviolation` events). A test fails when the list is not empty.
- On a failure, Playwright keeps a screenshot and a trace in `apps/web/test-results/e2e-<port>/`.

### The selected port is in use (Implemented, v0.0.6)

Playwright does not use an existing server (`reuseExistingServer: false`). The selected port is the value of `E2E_PORT` (default 3100). When a server is on the selected port, the run stops with "is already used". A crashed run can leave its `next start` process on the port. The tests do not stop processes automatically. Do these steps:

1. Find the process that listens on the selected port. Use one of these commands:

   ```sh
   ss -ltnp "sport = :${E2E_PORT-3100}"
   ```

   ```sh
   lsof -nP -iTCP:"${E2E_PORT-3100}" -sTCP:LISTEN
   ```

2. Show the command and the working directory of the process. Replace `<PID>` with the process ID from step 1:

   ```sh
   ps -o pid,ppid,lstart,args -p <PID>
   ```

   ```sh
   readlink /proc/<PID>/cwd
   ```

3. Make sure that the process is the `next start` server (`next-server`) of this repository. The working directory must be `apps/web` in the worktree of this run.
4. Stop only this process:

   ```sh
   kill <PID>
   ```

5. Run step 1 again. Make sure that no process listens on the selected port.

Do not stop a process that you cannot identify. Do not stop processes by name (for example `pkill`). Another program can use the selected port. Then stop that program in the usual way, or wait until it stops.

### The E2E server does not start (Implemented, v0.0.7)

Playwright shows only a general message when the server process stops before it is ready:

```
Error: Process from config.webServer was not able to start. Exit code: 1
```

Possible causes:

- `next build` failed. The build output is above the message.
- `next start` stopped, for example with `EADDRINUSE`: another process uses the selected port, and it answers the readiness URL (`/api/v1/health`) with a status of 404 or more. Playwright then does not see the port as "already used" and starts the server. From v0.0.7, the launcher then prints this line:

  ```
  E2E: next start stopped with exit code 1. Its output is in <temporary directory>/devws-e2e-<random>/server.log. Refer to docs/testing.md, "The E2E server does not start".
  ```

Do these steps:

1. Read the server output in the file of this line. The file contains output of `next start` with synthetic values only. Do not copy it into an issue or a chat without a check.
2. When the output shows `EADDRINUSE`, identify the process on the selected port. Do steps 1 to 3 of "The selected port is in use".
3. Stop the process only when it is the `next start` server of this repository (step 4 of "The selected port is in use"). Do not stop a process that you cannot identify. The tests never stop a process automatically.
4. Run step 6 in "Run the tests" again.
5. When the run stops before the global teardown, the directory `devws-e2e-<random>` stays in the temporary directory. Delete it after you read the file.

## Database cleanup (Implemented, v0.0.6)

Most integration tests delete data before each test. The next reset deletes any rows that stay in the test database.

| File                                                     | Cleanup                                                                                                                                              |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| All files in `tests/integration/` except the files below | `resetTestDatabase` in `beforeEach`: before each test                                                                                                |
| `authorization-matrix.test.ts`                           | `resetTestDatabase` in `beforeAll`. Each group has its own records for writes.                                                                       |
| `authorization-matrix-sessions.test.ts`                  | `resetTestDatabase` once in `beforeAll`. The tests share read fixtures and use separate records for permitted writes.                                |
| `authorization-matrix-controls.test.ts`                  | `resetTestDatabase` in `beforeAll`. Each operation resets the business records in the guarded test database and preserves synthetic signed-in users. |
| `auth-endpoints.test.ts`                                 | `resetTestDatabase` in `beforeAll`: one time, before the first test of the file                                                                      |
| `page-session.test.ts`, `report-intake.test.ts`          | `resetTestDatabase` in `beforeEach` and `afterAll`.                                                                                                  |
| `fresh-migration.test.ts`                                | The Herdr upgrade test drops its schema in `finally`. The `afterAll` hook drops the other schemas.                                                   |
| `self-host-runtime-role.test.ts`                         | `resetTestDatabase` once in `beforeAll`.                                                                                                             |
| `outbox-worker-db-role.test.ts`                          | It rolls back the transaction in `finally`. It does not call `resetTestDatabase`.                                                                    |
| `ready-unreachable.test.ts`                              | No `resetTestDatabase`. It connects only to an address that refuses the connection                                                                   |
| `onboarding-timer-evidence.test.ts`                      | PostgreSQL drops the temporary tables when the test closes its connection in `finally`.                                                              |

`resetTestDatabase` (`apps/web/tests/setup/reset-db.ts`) truncates all application tables (`TRUNCATE ... CASCADE`).

The E2E tests do not truncate tables. They delete only the E2E users (with their workspaces) and the `RateLimit` rows. Refer to "Run rules".

### Large integration fixtures (Implemented, v0.6 to v0.8)

Vitest runs integration files in sequence against one database (`fileParallelism: false`). Keep this setting. The next file can start while PostgreSQL still runs a query after a client-side timeout. That query can hold locks that block `resetTestDatabase`.

- Use set-based SQL, such as `INSERT ... SELECT` with `generate_series`. Check for row triggers on the target tables. A set-based insert still runs each row trigger for each applicable row.
- For query-plan tests, use temporary tables on a dedicated connection. Copy each table and its migrated indexes in a separate query. PostgreSQL releases the locks from each copy when that query completes. Run `ANALYZE` only on the tables in the plan. Close the connection in `finally`.
- Tests that call the application API need rows in the shared tables. The development-cost report and timesheet CSV tests already use set-based inserts for their 10,000-row fixtures. Their writes can still hold shared locks. If a heavy query needs its own timeout, set a server-side `statement_timeout` on its test connection. Set it below the client timeout so PostgreSQL cancels the query first.

### Guard checks (Implemented, v0.0.6)

| When                                                                                            | Check                                                                                                                                      |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Integration: start of each test file (`tests/setup/integration.ts`, a Vitest setup file)        | `assertTestDatabaseUrl`: checks 1 to 6 of "Test database guard" in [docs/database.md](database.md). Then `DATABASE_URL` gets the test URL. |
| E2E: when Playwright loads `playwright.config.ts` (`serverEnv()`)                               | The same checks 1 to 6, before the server starts                                                                                           |
| Prisma CLI with `DB_TARGET=test` (`prisma.config.ts`)                                           | The same checks 1 to 6, before the CLI connects                                                                                            |
| `resetTestDatabase`, before the `TRUNCATE`                                                      | `current_database()` must end with `_test`                                                                                                 |
| `fresh-migration.test.ts`, before `CREATE SCHEMA` and before `DROP SCHEMA`                      | `current_database()` must end with `_test`                                                                                                 |
| `onboarding-timer-evidence.test.ts`, before it creates temporary tables                         | `current_database()` must end with `_test`                                                                                                 |
| E2E helpers (`tests/e2e/support/test-db.ts`), on each connection, before each `DELETE` or query | `current_database()` must end with `_test`                                                                                                 |

Some integration tests also delete single rows during a test (for example `userPreferences.deleteMany`). They use the same database client as `resetTestDatabase`, after its check in the same file.

## Fresh migration test (Implemented, v0.0.6)

`apps/web/tests/integration/fresh-migration.test.ts` makes sure that `prisma migrate deploy` applies all migrations to an empty database.

1. It reads `current_database()`. The name must end with `_test`. Then it makes a new, empty schema (`fresh_migration_<random>`) in the test database.
2. It runs `prisma migrate deploy` with `DB_TARGET=test` and `schema=<name>` in `TEST_DATABASE_URL`. Thus the test database guard in `prisma.config.ts` runs first.
3. It makes sure that all migrations are applied, that all tables exist, and that the manual constraints exist.
4. In `afterAll`, it reads `current_database()` again. The name must end with `_test`. Then it drops the schema (`DROP SCHEMA IF EXISTS ... CASCADE`). When the check fails, the test does not drop the schema.

The test does not change the `public` schema, the development database or other branches. It creates no external resources.

The three upgrade tests use separate schemas for the v0.0.7, Projects, and Tasks baselines. They use the same test database checks before schema creation and cleanup. The Tasks upgrade compares the saved synthetic records before and after the migration, including tasks in active and archived projects.

## Project and hourly-rate tests (Implemented, v0.1 first slice)

- `unit/contracts.test.ts` checks project input and output contracts, exact decimal strings, and the supported currency set.
- `integration/projects.test.ts` checks Personal workspace access, origin and body validation, project creation retries, concurrent edits, and rate history. It checks that a currency-only change creates a rate entry. It also checks that a rename or archive keeps all earlier entries.
- `e2e/projects.spec.ts` checks the project flow at 320 px with keyboard controls. It checks reload after an edit conflict and confirms one project after a retry with the same creation key.
- The upgrade test in `integration/fresh-migration.test.ts` applies the v0.0.7 migrations to a separate test schema. It adds a synthetic account with a Personal workspace, an Owner membership, and preferences. It applies the new migrations, signs in, and checks that these records are equal to the records before the upgrade.

## Coverage of the v0.0.6 test plan (Implemented, v0.0.6)

All files are in `apps/web/tests/`.

| Plan row                                                       | Expected result                                       | Tests                                                                                                                                                                                |
| -------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Env validation                                                 | Pass                                                  | `unit/env.test.ts`, `unit/db-guard.test.ts`, `unit/migration-target.test.ts`                                                                                                         |
| Error mapping                                                  | Pass                                                  | `unit/api-handler.test.ts`, `unit/contracts.test.ts`, `unit/auth-errors.test.ts`, `unit/prisma-errors.test.ts`, `unit/api-fallback.test.ts`                                          |
| Role checks                                                    | Pass                                                  | `integration/authorization.test.ts` (`requireWorkspaceMember`, `requireWorkspaceRole`)                                                                                               |
| Request ID propagation                                         | Pass                                                  | `unit/request-context.test.ts`, `unit/api-handler.test.ts`, `integration/auth-route.test.ts`, `integration/api-logging.test.ts`                                                      |
| Registration (allowed email)                                   | Account created                                       | `integration/auth-registration.test.ts` ("sign-up with an allowed email"), `e2e/auth-flow.spec.ts`                                                                                   |
| Empty allowlist                                                | All registrations rejected                            | `integration/auth-registration.test.ts` ("rejects all emails when the allowlist is an empty / a missing value"), `unit/signup-allowlist.test.ts`                                     |
| Allowlist normalization (`" User@Example.COM "`)               | Matches `user@example.com`                            | `unit/signup-allowlist.test.ts`, `integration/auth-registration.test.ts` ("normalizes the allowlist entries")                                                                        |
| Email not in allowlist                                         | Rejected                                              | `integration/auth-registration.test.ts` ("sign-up with an email that is not allowed")                                                                                                |
| Bootstrap                                                      | One PERSONAL workspace, OWNER membership, preferences | `integration/bootstrap.test.ts`, `unit/bootstrap.test.ts`                                                                                                                            |
| Duplicate bootstrap                                            | No duplicates                                         | `integration/bootstrap.test.ts` ("returns the same workspace on a repeated call")                                                                                                    |
| Concurrent bootstrap (`Promise.all` × 10)                      | One of each record                                    | `integration/bootstrap.test.ts` ("gives one workspace to 10 concurrent calls"), `integration/authorization.test.ts` ("repairs once under 10 concurrent requests")                    |
| Recovery: delete preferences, then membership, `requireAuth()` | Missing records recreated, no duplicates              | `integration/authorization.test.ts` ("recreates missing preferences, then a missing membership"; "recreates missing preferences and a missing membership with one requireAuth call") |
| Login / logout                                                 | Session created / session invalid after logout        | `integration/auth-session.test.ts`, `integration/authorization.test.ts` ("rejects a session after sign-out"), `e2e/auth-flow.spec.ts`                                                |
| Expired session (`expiresAt` in the past)                      | 401                                                   | `integration/api-v1.test.ts` ("forwards the cleared cookie with the 401 for an expired session"), `integration/authorization.test.ts`                                                |
| Untrusted `Origin` on sign-in                                  | Rejected                                              | `integration/auth-origin.test.ts`                                                                                                                                                    |
| 6 failed sign-ins in 60 s                                      | 6th → 429                                             | `integration/auth-client-ip.test.ts` (`AUTH_TRUSTED_PROXY=none`), `integration/auth-rate-limit.test.ts`                                                                              |
| Unauthenticated `/api/v1/me`                                   | 401                                                   | `integration/api-v1.test.ts`                                                                                                                                                         |
| Own workspace                                                  | 200                                                   | `integration/api-v1.test.ts` ("returns the workspace to a member")                                                                                                                   |
| Other user's workspace                                         | 404 `WORKSPACE_NOT_FOUND`                             | `integration/api-v1.test.ts`, `integration/api-logging.test.ts` (definition of done, item 7)                                                                                         |
| Workspace list (2 users, each with workspaces)                 | Never contains the other user's workspace             | `integration/api-v1.test.ts` ("never returns another user's workspaces")                                                                                                             |
| Insufficient role (seeded VIEWER, test-only route)             | 403                                                   | `integration/authorization.test.ts` ("requireWorkspaceRole")                                                                                                                         |
| Invalid workspace ID                                           | 400 `VALIDATION_ERROR` with `requestId`               | `integration/api-v1.test.ts` ("returns 400 for an ID that is not a UUID")                                                                                                            |
| Log redaction during sign-in                                   | No password, cookie, token, secret                    | `integration/auth-logging.test.ts`, `integration/api-logging.test.ts`, `unit/logger.test.ts`, `unit/auth-log.test.ts`                                                                |
| `/ready` with unreachable database                             | 503, no connection details                            | `integration/ready-unreachable.test.ts` (route, refused connection), `integration/api-logging.test.ts`, `unit/readiness.test.ts` (timeout), `unit/api-routes.test.ts`                |
| Fresh migration                                                | `prisma migrate deploy` on an empty database succeeds | `integration/fresh-migration.test.ts`                                                                                                                                                |
| E2E: sign up → overview → logout → login                       | Pass                                                  | `e2e/auth-flow.spec.ts`                                                                                                                                                              |

Other E2E tests:

| Test                                                                                                                                                                                                     | File                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| A wrong password shows the fixed error and does not sign in                                                                                                                                              | `e2e/auth-flow.spec.ts`                    |
| A form submission without JavaScript (scripts off, and before hydration) creates no account and no session. The credentials are not in a URL, a response header, the response body or the server output. | `e2e/no-javascript.spec.ts`                |
| `/app` without a session redirects to `/sign-in`                                                                                                                                                         | `e2e/auth-flow.spec.ts`                    |
| No horizontal scroll at 320 px, also with a 200-character name                                                                                                                                           | `e2e/layout.spec.ts`                       |
| CSP header on `/`, `/sign-in`, `/sign-up`, `/app` and the 404 page, and no CSP violations                                                                                                                | `e2e/csp.spec.ts`, `e2e/auth-flow.spec.ts` |

### Definition of done, item 7 (Implemented, v0.0.6)

The plan made this check manual. `integration/api-logging.test.ts` ("one request ID for all logs of a request") does it automatically: user B requests the workspace of user A. The response is `404 WORKSPACE_NOT_FOUND`, and `error.requestId` is the same as the `x-request-id` header. Each log line of the request has this `requestId` and the user ID of user B.

## Tests in CI (Implemented, v0.0.7)

The [CI workflow](deployment.md#ci-workflow-implemented-v007) runs unit tests for every PR and push to `main`. Only documentation-only PRs can skip integration, E2E and Compose. Changes to `docs/getting-started.md` require all tests because the app serves this file. The owner checks the final `Verify` result before a merge.

- Each integration and E2E shard has a new PostgreSQL 17 container started by the CI script. The jobs use the same pinned image and synthetic settings on separate runners. Each job runs `pnpm --filter @devws/web db:test:deploy` with the test database guard. The database name ends with `_test`. CI sets only `TEST_DATABASE_URL` for these tests.
- `.github/scripts/integration-shard.mjs` gets the integration files from Vitest and the E2E files from Playwright. It assigns the longest files first to the shard with the lowest estimated time. New files get a default time. The script checks that the four integration shards and the three E2E shards each cover their files once. It uses the list command of each test runner to check the file selection before the tests start. Vitest keeps `fileParallelism: false`.
- To repeat one shard locally, migrate the guarded test database first. Run `pnpm --filter @devws/web exec node ../../.github/scripts/integration-shard.mjs 1`. Use a shard number from 1 to 4. For an E2E shard, run `node apps/web/scripts/with-font-fixture.ts pnpm --filter @devws/web exec node ../../.github/scripts/integration-shard.mjs 1 e2e` with a shard number from 1 to 3. Wait for the command to finish before you run another shard.
- Each E2E shard runs one worker with billing off. The default suite skips the billing case. After its regular tests pass, `E2E 1/3` runs `billing.spec.ts` once with synthetic billing on.
- `CI=true` turns on `forbidOnly` in `playwright.config.ts`. A `test.only` then fails the run.
- After a failure, the artifact `playwright-results-1`, `playwright-results-2` or `playwright-results-3` contains the screenshots and traces (synthetic users only) for 7 days.

### Run the CI sequence locally (Implemented, v0.0.7)

Use a disposable loopback PostgreSQL cluster if Docker is unavailable. The complete integration suite includes tests that create roles and change grants in the test database. Use this sequence when the local suites share one test database.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm format:check
pnpm --filter @devws/web db:check-migrations --base main
pnpm --filter @devws/web db:test:deploy
pnpm test
pnpm test:integration
env -i PATH="$PATH" HOME="$HOME" CI=true NEXT_TELEMETRY_DISABLED=1 node apps/web/scripts/with-font-fixture.ts pnpm build
pnpm --filter @devws/web exec node scripts/check-js-budget.ts
node apps/web/scripts/with-font-fixture.ts pnpm test:e2e
DEVWS_E2E_BILLING_ENABLED=1 node apps/web/scripts/with-font-fixture.ts pnpm test:e2e billing.spec.ts
```

## Time tracking and finance tests (Implemented, v0.1 to v1.0)

The integration tests check manual entries, timers, summaries, earnings, Team timers, budgets, invoices and manual payments. The browser tests check the time and finance flows. The authorization matrix checks access for the published operations. See [the authorization matrix](security.md#authorization-matrix-implemented-v10-preparation-slice-2).

## Accessibility and performance checks (Implemented, v0.8)

Run the accessibility suite against the same production server and synthetic database as the other browser tests.

Next.js can show the page content before it sets the page title. Before each Axe scan, `scanAccessibility` waits up to 5 seconds for the document to load and for the title to contain a character other than whitespace. If the wait times out, Axe still runs. The `document-title` rule reports a missing or empty title.

```sh
node apps/web/scripts/with-font-fixture.ts pnpm test:e2e accessibility.spec.ts
```

To save the response measurements, run the suite with the JSON reporter.

```sh
PLAYWRIGHT_JSON_OUTPUT_FILE=/tmp/devws-a11y.json node apps/web/scripts/with-font-fixture.ts pnpm test:e2e accessibility.spec.ts --reporter=list,json
```

The report attachments include time to first byte and time to the end of the response. Both measurements start when the browser sends the request. Compare builds on the same machine.

After a production build, check the JavaScript budget.

```sh
pnpm --filter @devws/web exec node scripts/check-js-budget.ts
```

The check reads the build manifests. It counts uncompressed JavaScript bytes for each page. The total counts each file once across the pages. The check includes the framework polyfill. The baseline in `apps/web/scripts/js-budget.json` has an 8 KiB margin for each route and for the total.

To update the baseline for an intentional change to the JavaScript size:

1. Make a production build.
2. Measure the build:

   ```sh
   pnpm --filter @devws/web exec node scripts/check-js-budget.ts --measure
   ```

3. Compare the measured route sizes and the measured total with the baseline. Review the differences.
4. Update the affected route values in `apps/web/scripts/js-budget.json`. Add new routes. Remove deleted routes.
5. Set `total` to the measured unique total. Keep `marginBytes` at 8192 (8 KiB).
6. Run the check again without `--measure`.

To check the list-query plans, set `TEST_DATABASE_URL` to a migrated, disposable loopback database. Wait until the integration and browser tests finish. The script makes 80,000 synthetic rows for each list in temporary tables. It prints the plans and rolls back the transaction.

```sh
pnpm --filter @devws/web exec node scripts/explain-primary-lists.ts
```

The client directory plan changed from a scan and sort to an index scan. On local PostgreSQL 18, the first page took 8.00 ms before the index and 0.03 ms after it. The existing indexes served the bounded project, task, time-entry, and invoice queries. The monitor reads device history, activity, and initial alerts in batches.

See the [accessibility coverage and reporting guide](accessibility.md).

### Production-build sample (Implemented, v0.8)

These byte counts use the same local build environment for both revisions.

| Page or total                      |    Before |     After |
| ---------------------------------- | --------: | --------: |
| Project detail                     |   965,949 |   807,077 |
| Invoice detail                     |   926,275 |   767,460 |
| Invoice print view                 |   921,516 |   650,577 |
| Herdr monitor                      |   660,196 |   656,542 |
| Total unique first-load JavaScript | 1,257,170 | 1,270,986 |

The project timer and invoice pages no longer load the time-zone conversion library. The print view loads a separate print control. The monitor renders its read-only observations on the server. The total includes the new guide and keyboard navigation code.
