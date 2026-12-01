# Deployment

This document describes the CI pipeline, the deployment of the development environment, the migration policy, the rollback and the steps that the owner does outside the repository.

Status of v0.0.7: the workflows, the migration check and `vercel.json` are in the repository. The GitHub repository, the Vercel project and the secrets do not exist yet. Thus no workflow has run on GitHub and no deployment exists. Refer to "External actions for the owner".

## Overview (Implemented, v0.0.7)

```
push or pull request ──> CI (.github/workflows/ci.yml, job "Verify")
                            │ success on a push to main
                            v
                         Deploy development (.github/workflows/deploy-dev.yml)
                            1. select the commit (only the tip of main)
                            2. migration compatibility check
                            3. prisma migrate deploy  ──> Neon branch "development"
                            4. vercel pull / build / deploy --prebuilt --prod
                            5. smoke tests through Vercel Deployment Protection
```

- Only the deploy workflow deploys. Vercel does not deploy from Git (`apps/web/vercel.json`: `"git": { "deploymentEnabled": false }`).
- The application never applies migrations at startup. Only the deploy workflow applies them, before the new version starts.
- There are no preview deployments and no production environment in v0.0.

## Environments (Implemented, v0.0.7)

| Environment            | Application                                                          | Database                                                              | Access                                                                |
| ---------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Local development      | `pnpm dev` on your computer                                          | Neon branch `development`, database `devws_dev`                       | Your computer                                                         |
| Local tests            | Vitest, Playwright (`next start` on port 3100)                       | Neon branch `test`, database `devws_test`                             | Your computer                                                         |
| CI                     | GitHub Actions job `Verify`                                          | PostgreSQL service container, database `devws_test`, new for each run | The runner only                                                       |
| Development (deployed) | Vercel project `devws-development`, production target, stable domain | Neon branch `development`, database `devws_dev`                       | Vercel Deployment Protection (All Deployments, Vercel Authentication) |
| Preview                | None (Planned)                                                       | Refer to "Preview database policy"                                    | —                                                                     |
| Production             | None (Planned, v0.8)                                                 | Neon default branch (empty, reserved)                                 | —                                                                     |

The deployed development environment and local development use the same database (`devws_dev`). A migration that the deploy workflow applies is thus also applied for local development. Pull `main` before you continue local work.

## CI workflow (Implemented, v0.0.7)

File: `.github/workflows/ci.yml`. Triggers: each `push` (all branches) and each `pull_request`.

| Step                                              | Command                                                                       |
| ------------------------------------------------- | ----------------------------------------------------------------------------- |
| Node.js from `.nvmrc`, pnpm from `packageManager` | `actions/setup-node`, `corepack enable pnpm` (the step checks the version)    |
| Install                                           | `pnpm install --frozen-lockfile`                                              |
| Lint, typecheck, format                           | `pnpm lint`, `pnpm typecheck`, `pnpm format:check`                            |
| Migration check (pull requests only)              | `pnpm --filter @devws/web db:check-migrations --base <base commit of the PR>` |
| Migrations on the empty service database          | `pnpm --filter @devws/web db:test:deploy` (with the test database guard)      |
| Unit tests                                        | `pnpm test`                                                                   |
| Integration tests (with the fresh-migration test) | `pnpm test:integration`                                                       |
| Build without secrets                             | `env -i PATH=... HOME=... CI=true NEXT_TELEMETRY_DISABLED=1 pnpm build`       |
| Chromium for Playwright                           | `pnpm --filter @devws/web exec playwright install --with-deps chromium`       |
| E2E tests                                         | `pnpm test:e2e` (after the integration tests, never at the same time)         |
| Playwright results of a failed run                | Artifact `playwright-results`, kept for 7 days                                |

Rules:

- **Required status check:** the job name is `Verify`. Branch protection on `main` requires the check `Verify`. Do not rename the job without a change to branch protection.
- All steps are in one job. Thus the integration tests and the E2E tests run one after the other, and they never use the database at the same time.
- Permissions: `contents: read` only. The job uses no secrets. Thus CI also runs for pull requests from forks without access to secrets.
- Concurrency: on other branches and for pull requests, a new run on the same ref cancels the old run (group `ci-<ref>`). On `main`, each commit has its own group (`ci-main-<sha>`). GitHub keeps only one waiting run in a group and cancels an older waiting run. With one shared group for `main`, three quick pushes would cancel the CI run of the second push while it waits. With one group for each commit, no CI run on `main` is cancelled, and each push to `main` gets its own CI result. (Fixed after the v0.0.7 review: the first version used one group for `main`.)
- Checkout: `fetch-depth: 0` (full history) for all events. The migration check of a pull request needs the base commit. Do not use an expression such as `${{ github.event_name == 'pull_request' && 0 || 1 }}`: `0` is falsy in GitHub expressions, so the result is always `1`. The first v0.0.7 version had this error, and the check stopped with "The base commit is not available" on each pull request. `apps/web/tests/unit/ci-workflow.test.ts` makes sure that `ci.yml` has `fetch-depth: 0` and no `&& <falsy value> ||` expression.
- Each third-party action has a full commit SHA and a version comment. The PostgreSQL image has an exact tag and a digest.

### Test-only values in CI (Implemented, v0.0.7)

| Value                                                                                           | Where                                                    | Why it is safe                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD: ci-only-password-not-a-secret` and the same password in `TEST_DATABASE_URL` | `ci.yml`, service container                              | The database exists only inside one job on one runner. It is empty at the start and deleted at the end. It contains synthetic test data only. Nothing outside the runner can connect to it. |
| `TEST_DATABASE_URL` (`postgresql://devws_test_owner:...@localhost:5432/devws_test`)             | `ci.yml`                                                 | The test database guard accepts it: it has a host and a user, and the name ends with `_test`. `DATABASE_URL` and `DIRECT_URL` are not set in CI.                                            |
| `BETTER_AUTH_SECRET` of the integration tests and the E2E tests                                 | `tests/setup/integration.ts`, `tests/e2e/support/env.ts` | Synthetic values that the tests set (from v0.0.6). No deployed environment uses them.                                                                                                       |

### Build without secrets (Implemented, v0.0.7)

The step `Build without secrets` starts `pnpm build` with `env -i`. The build gets only `PATH`, `HOME`, `CI`, `NEXT_TELEMETRY_DISABLED` and `COREPACK_ENABLE_DOWNLOAD_PROMPT`. It does not get `TEST_DATABASE_URL` or another value of the job. Definition of done, item 4, requires this.

`pnpm test:e2e` makes a second build with the synthetic E2E values (refer to [docs/testing.md](testing.md)). This build replaces `apps/web/.next`.

## Deploy workflow (Implemented, v0.0.7)

File: `.github/workflows/deploy-dev.yml`.

### Triggers and commit selection

- `workflow_run`: the workflow `CI` completed. The job `Select the commit` continues only when CI succeeded for a `push` to `main` of this repository. It uses the commit of that CI run (`github.event.workflow_run.head_sha`), not the current state of `main`.
- `workflow_dispatch`: a manual run on `main`. The job uses the current commit of `main`. It continues only when a CI run for this commit on a push to `main` succeeded (read with the Actions API, permission `actions: read`). Use it for the first deployment and to deploy again.
- The selected commit must be the tip of `main`. When a newer commit is on `main`, the run deploys nothing (notice "Skipped: ... is not the tip of main"). The run of the newer commit deploys it. Thus an older commit never replaces a newer deployment, also when CI runs finish in a different order.
- GitHub runs `workflow_run` only for the workflow file on the default branch. Thus the deploy workflow starts to work after this file is on `main`.

### Concurrency

```yaml
concurrency:
  group: deploy-development
  cancel-in-progress: false
```

- One run at a time. A new run waits until the running run is complete. GitHub never cancels a running deployment or migration.
- GitHub keeps only one waiting run in the group. When a third run starts, GitHub cancels the waiting run (not the running run). The newest run then deploys the tip of `main`.
- `prisma migrate deploy` also uses a PostgreSQL advisory lock. This is a second protection against two migrations at the same time.

### Steps of the job `Deploy development`

The job uses the GitHub environment `development`. It has `contents: read` only.

1. Check out the selected commit (`persist-credentials: false`).
2. Check the configuration. The step stops when a secret or a variable is missing, when the database URL is a pooled URL, or when `DEVELOPMENT_ORIGIN` is not an `https` origin. It masks the host, the user name, the password and the database name of the database URL. Prisma prints the host and the database name, and GitHub then shows `***`.
3. Install with `pnpm install --frozen-lockfile`.
4. Migration compatibility check: `pnpm --filter @devws/web db:check-migrations --database`. Refer to "Migration policy".
5. Apply the migrations: `pnpm --filter @devws/web db:deploy` with `DIRECT_URL` from the secret `NEON_DEVELOPMENT_DIRECT_URL`.
6. `vercel pull --yes --environment=production`, `vercel build --prod`, `vercel deploy --prebuilt --prod --archive=tgz`. The CLI is `vercel@65.16.0` through `pnpm dlx` (refer to "Vercel CLI"). Each command runs through `.github/scripts/vercel-cli.sh` (refer to "Public logs").
7. Make sure that the development origin points to the new deployment (`vercel inspect --json` of both URLs). After an Instant Rollback, this step fails. Refer to "Rollback".
8. Smoke tests with the header `x-vercel-protection-bypass` (from a file with mode 600, not from the command line):

   | Request                                                            | Expected                                             |
   | ------------------------------------------------------------------ | ---------------------------------------------------- |
   | `<deployment URL>/api/v1/health`                                   | `200`, body contains `"status":"ok"`                 |
   | `<DEVELOPMENT_ORIGIN>/api/v1/health`                               | `200`, body contains `"status":"ok"`                 |
   | `<DEVELOPMENT_ORIGIN>/api/v1/ready`                                | `200` (the database answers)                         |
   | `<DEVELOPMENT_ORIGIN>/sign-in`                                     | `200`, the page contains `Sign in`                   |
   | `<DEVELOPMENT_ORIGIN>/api/v1/health` **without** the bypass header | `401`, `403` or a redirect, and not the app response |

   Each request has up to 6 attempts, 10 seconds apart. A Neon compute that scaled to zero can need some seconds to start. Then `/api/v1/ready` first returns `503`.

9. Remove the pulled Vercel settings (`.vercel/`) and the header file, also after a failure.

### Public logs (Implemented, v0.0.7)

The Actions logs of a public repository are public. The Vercel CLI prints lines such as `Inspect: https://vercel.com/<team>/<project>/...`, and deployment URLs (`<project>-<hash>-<scope>.vercel.app`) contain the Vercel scope. Thus:

- `.github/scripts/vercel-cli.sh` runs each Vercel CLI command. When the command succeeds, it prints only a fixed line (for example `vercel deploy: done.`). When the command fails, it prints the error with the exit code and the CLI output. In this output, it replaces `vercel.com` URLs, `*.vercel.app` hosts and `team_`, `prj_` and `dpl_` IDs with `<redacted>`. The error message stays readable. A team or user name that the CLI prints as plain text (not in a URL) is not removed.
- The deploy step writes the CLI standard output (the deployment URL) to a file, masks the host (`::add-mask::`) before any use, and prints only "The deployment is created."
- The configuration step masks the host of `DEVELOPMENT_ORIGIN`. The smoke tests print the labels `deployment` and `origin`, not URLs. `curl` error messages (they can contain the host) are not shown. The status `000` means that the connection failed.
- `vercel inspect` runs with its error output discarded. The step prints only fixed lines.
- The job has no environment `url`. The deployments page of a public repository would show it.
- For more detail on a failure, run the same command on your computer, or open the deployment in the Vercel dashboard.

### Vercel CLI (Implemented, v0.0.7)

The workflow runs `pnpm dlx vercel@65.16.0`. The Vercel CLI is not a project dependency, because only the deploy workflow uses it. The version of `vercel` is exact. It was published on 2026-11-14 (at least 14 days before v0.0.7).

**Risk:** `pnpm dlx` does not use the lockfile of the project. `vercel@65.16.0` pins `@vercel/cli-support` and the native binaries to `65.16.0`, but not all transitive dependencies are exact. For example, `@vercel/cli-support@65.16.0` depends on `luxon: ^3.4.0`. Thus a new release of such a package can change the code that runs. This code runs while `VERCEL_TOKEN` is in the environment, so a compromised package could read the token and deploy or change the Vercel projects of the team. Mitigations: the token has an expiration date and only the deploy job has it. Planned: install the CLI from a separate lockfile, or use a fixed binary with a checksum.

To update the CLI, change `VERCEL_CLI` in `deploy-dev.yml`. Check the version first with `pnpm view vercel time --json`.

### Root directory and `vercel.json` (Implemented, v0.0.7)

- The Vercel project uses the root directory `apps/web`. The workflow runs the Vercel CLI from the repository root. `vercel build` then builds in `apps/web` and writes the output to `.vercel/output` in the repository root. `vercel deploy --prebuilt` reads the output from the same place. (Verified in the source of the Vercel CLI 65.16.0: `workPath` is the root directory, the output directory is relative to the directory of the command.)
- Vercel reads `vercel.json` from the root directory. Thus the file is `apps/web/vercel.json`.
- `apps/web/vercel.json` sets `framework: nextjs`, `installCommand: pnpm install --frozen-lockfile` and `git.deploymentEnabled: false`. The file is valid for the schema https://openapi.vercel.sh/vercel.json.
- `apps/web/package.json` sets `engines.node` to `24.x`. Vercel uses this value before the project setting. The Vercel default is Node.js 26.

## Stable origin and Deployment Protection (Implemented, v0.0.7)

### Problem

`BETTER_AUTH_URL` and the trusted origin of Better Auth must be one stable origin. Better Auth rejects a sign-in from a different origin. Each Vercel deployment has a new URL (`<project>-<hash>-<scope>.vercel.app`). Thus the app cannot use the deployment URL.

### Decision

- Make one Vercel project only for the development environment: `devws-development`.
- Deploy to the **production target** of this project (`vercel deploy --prebuilt --prod`). Vercel then assigns the stable domain `https://devws-development.vercel.app` to each new deployment. (When this name is not available, Vercel adds a suffix. Use the domain that Vercel shows.)
- `BETTER_AUTH_URL` and the GitHub variable `DEVELOPMENT_ORIGIN` are this domain.
- The production target of this Vercel project is the **development** environment of the application. It is not the production of the application. The production of the application will be a different Vercel project and a different database (Planned, v0.8).
- Deployment Protection: **All Deployments** with **Vercel Authentication**. Do not use Standard Protection: Standard Protection does not protect production domains, and `devws-development.vercel.app` is a production domain of the project.

### Facts from the Vercel documentation (checked 2026-12-01)

| Fact                                                                                                                                         | Source                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Standard Protection "protects all domains except production domains".                                                                        | https://vercel.com/docs/deployment-protection                                                                      |
| All Deployments protects all URLs, "including your production domain ... and generated URLs". It is available on all plans.                  | https://vercel.com/docs/deployment-protection                                                                      |
| Hobby includes Vercel Authentication, Standard Protection, All Deployments and Protection Bypass for Automation at no cost.                  | https://vercel.com/docs/deployment-protection/usage-and-pricing                                                    |
| Password Protection is not available on Hobby. On Pro, it costs $20 per month for each protected project.                                    | https://vercel.com/docs/deployment-protection/usage-and-pricing                                                    |
| The bypass header is `x-vercel-protection-bypass`. A secret works on all deployments of the project until you revoke it.                     | https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation |
| A request with a valid bypass secret also skips some Vercel Firewall system mitigations and bot protection, but not active DDoS mitigations. | Same page                                                                                                          |
| Vercel Authentication admits logged-in Vercel users with access to the project. Hobby permits one external user for each account.            | https://vercel.com/docs/deployment-protection/methods-to-protect-deployments/vercel-authentication                 |

Thus the plan requirement "reachable only through Vercel protection" (definition of done, item 9) is possible on the Hobby plan at no cost. The smoke tests check it on each deployment: a request without the bypass header must not get the app response.

### Other options (not selected)

| Option                                                         | Result                                                                                                                     | Cost                                                                |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Production target with Standard Protection                     | The stable domain is not protected. Does not meet item 9.                                                                  | Free                                                                |
| Preview deployments with a stable alias (`vercel alias`)       | More steps (an alias for each deployment). A custom alias is not protected the same way as a generated URL. Not necessary. | Free                                                                |
| Custom environment (for example `staging`) with its own domain | Not necessary for one environment.                                                                                         | Refer to the current Vercel plans                                   |
| Password Protection instead of Vercel Authentication           | Access with a shared password, without a Vercel account.                                                                   | Pro plan ($20 per month per seat) and $20 per month for the project |

### Not verified yet

- The status code of Vercel Authentication for a request without a cookie (`401` or a redirect). The smoke test accepts `401`, `403` and `3xx`.
- The JSON output of `vercel inspect --json` (the step reads the first `dpl_...` ID).

The first run of the deploy workflow verifies these items. If a step fails, report the log lines of that step (they contain no secret values).

## `AUTH_TRUSTED_PROXY=vercel` (Planned check after the first deployment)

Set `AUTH_TRUSTED_PROXY=vercel` on Vercel. Then the rate limits use the `X-Forwarded-For` value. The Vercel documentation says that Vercel overwrites this header (https://vercel.com/docs/headers/request-headers). Do this check after the first deployment:

1. On your computer, keep the bypass secret in a shell variable. Do not put it in the command history:

   ```sh
   read -rs BYPASS
   ```

2. Find the public IP address of your computer, as the internet sees it (for example in the settings of your router, or on a page of your network provider). Better Auth writes an IPv4 address as it is (an IPv4-mapped IPv6 address `::ffff:a.b.c.d` becomes `a.b.c.d`). It writes an IPv6 address in the full form, with all 8 groups of 4 hexadecimal digits, and keeps only the first 64 bits (the /64 network). For example, `2001:db8:1:2:aaaa::1` becomes `2001:0db8:0001:0002:0000:0000:0000:0000`.
3. In the Neon console, open the **SQL Editor** for the branch `development` and the database `devws_dev`. Run this query and keep the result ("before"):

   ```sql
   SELECT key, count, to_timestamp("lastRequest" / 1000.0) AS last_request
   FROM "RateLimit" WHERE key LIKE '%|/sign-in/email' ORDER BY "lastRequest" DESC;
   ```

4. Send two failed sign-ins with two different false `X-Forwarded-For` values. Replace `<DEVELOPMENT_ORIGIN>` with the stable origin. Do steps 4 and 5 within 60 seconds (the rate-limit window):

   ```sh
   for ip in 203.0.113.10 198.51.100.20; do
     curl -sS -o /dev/null -w '%{http_code}\n' -X POST "<DEVELOPMENT_ORIGIN>/api/auth/sign-in/email" \
       -H "x-vercel-protection-bypass: $BYPASS" -H "Origin: <DEVELOPMENT_ORIGIN>" \
       -H "Content-Type: application/json" -H "X-Forwarded-For: $ip" \
       --data '{"email":"proxy-check@example.com","password":"not-a-real-password-0001"}'
   done
   ```

   Expected result: `401` two times. (`429` means that the limit of 5 sign-ins in 60 seconds for your IP address is used. Wait 60 seconds and start again at step 3.)

5. Run the query of step 3 again ("after"). Compare the two results. Other sign-ins in the same time can add or change rows. Thus look only for these items:
   - **Pass:** the row with the key `<your IP address or /64 network>|/sign-in/email` has a `count` that is 2 more than before, or the row is new with `count` 2. (When the old row was older than 60 seconds, the window starts again and the count is 2.)
   - **Fail:** a row with the key `203.0.113.10|/sign-in/email` or `198.51.100.20|/sign-in/email` has a `last_request` from the time of step 4. Vercel then sent the false value.
   - **Fail:** the row `no-trusted-ip|/sign-in/email` has a new `last_request` from the time of step 4, and your row did not change. Vercel then did not send one valid IP address.
   - When your computer uses IPv4 and IPv6, the key can contain the other address family. Then the pass row is the row that changed by 2 at the time of step 4.
6. If the result is "Fail", set `AUTH_TRUSTED_PROXY` to `none` on Vercel, deploy again (workflow `Deploy development`, **Run workflow**), and report the result.
7. Run `unset BYPASS`.

Then change "Not verified yet" in "Client IP" of [docs/security.md](security.md) to the result.

## Secrets and variables (Implemented, v0.0.7)

Names only. Never put values in the repository, in an issue or in a chat.

### GitHub environment `development`

| Name                              | Type     | Value (description)                                                                                                                     |
| --------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `NEON_DEVELOPMENT_DIRECT_URL`     | Secret   | Direct (not pooled) URL of the Neon branch `development`, database `devws_dev`. The same value as `DIRECT_URL` in your `apps/web/.env`. |
| `VERCEL_TOKEN`                    | Secret   | A Vercel access token of your account, scope: your Hobby team, with an expiration date.                                                 |
| `VERCEL_ORG_ID`                   | Secret   | The ID of the Vercel team that owns the project (`team_...`).                                                                           |
| `VERCEL_PROJECT_ID`               | Secret   | The ID of the Vercel project `devws-development` (`prj_...`).                                                                           |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Secret   | A Protection Bypass for Automation secret of the Vercel project.                                                                        |
| `DEVELOPMENT_ORIGIN`              | Variable | The stable origin, for example `https://devws-development.vercel.app`. No path, no `/` at the end.                                      |

`VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` are not credentials. Nobody can use them without a token. They are secrets because GitHub then masks them in the logs, which are public for a public repository. GitHub masks only the exact values. The team slug and the user name are different values. The Vercel CLI can print them in URLs and messages, thus the workflow hides the CLI output (refer to "Public logs").

### Vercel project `devws-development`, environment Production

Vercel has two types of environment variables. The current Vercel documentation (https://vercel.com/docs/environment-variables/sensitive-environment-variables, checked 2026-12-01) calls them **Config** (readable after saving) and **Secret** (write-only after saving). Older dashboards and documents call a Secret a **Sensitive** environment variable (the **Sensitive** toggle). The CLI flag is `--sensitive`. In this document, "Secret" means a Vercel Secret (Sensitive) variable.

| Name                    | Type (Sensitive) | Value                                                                                                          |
| ----------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | Secret (on)      | Pooled URL (host with `-pooler`) of the Neon branch `development`, database `devws_dev`, `sslmode=verify-full` |
| `BETTER_AUTH_SECRET`    | Secret (on)      | A new random value with at least 32 characters. Do not use the value of your local `apps/web/.env`.            |
| `BETTER_AUTH_URL`       | Config (off)     | The same value as `DEVELOPMENT_ORIGIN`                                                                         |
| `SIGNUP_ALLOWED_EMAILS` | Secret (on)      | Your email address (comma-separated list)                                                                      |
| `AUTH_TRUSTED_PROXY`    | Config (off)     | `vercel` (refer to "`AUTH_TRUSTED_PROXY=vercel`")                                                              |

Do not set `DIRECT_URL`, `TEST_DATABASE_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`, `BETTER_AUTH_SECRETS` or `BETTER_AUTH_TELEMETRY_ENDPOINT` on Vercel. Do not add variables to the Preview or Development environments of the Vercel project.

`vercel pull` writes the Production variables to `.vercel/.env.production.local` on the runner. Vercel cannot give the value of a Secret variable to the CLI (https://vercel.com/docs/cli/env), so only the Config values are in the file. The build does not need them. The workflow deletes the directory at the end.

## Migration policy (Implemented, v0.0.7)

### Expand and contract

The deploy workflow applies the migrations first. Then it deploys the new app version. Between these two steps, the **old** app version runs with the **new** schema. If a deployment fails after the migration, the old version continues to run with the new schema. Thus:

- Each migration must be compatible with the app version that runs now (expand).
- Remove or change an object only in a later release, after no deployed version uses it (contract).
- Example: to rename a column, (1) add the new column and write to both, (2) copy the data and read the new column, (3) in a later release, drop the old column.
- Migrations are forward-only. Do not change a migration after it is applied. Make a new migration.

### Migration compatibility check

Script: `apps/web/scripts/check-migrations.ts`. Command: `pnpm --filter @devws/web db:check-migrations <mode>`. Tests: `apps/web/tests/unit/check-migrations.test.ts`.

A **new** migration fails the check when its SQL contains one of these patterns and the file does not have the approval marker:

| Pattern          | Examples                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------- |
| `DROP`           | `DROP TABLE`, `DROP COLUMN`, `DROP INDEX`, `DROP CONSTRAINT`, `DROP DEFAULT`, `DROP NOT NULL` |
| `RENAME`         | `RENAME TO`, `RENAME COLUMN`                                                                  |
| `ALTER ... TYPE` | `ALTER COLUMN ... SET DATA TYPE`, `ALTER COLUMN ... TYPE`, `ALTER TYPE ... ADD VALUE`         |

- The check ignores the case of letters.
- The check ignores comments (`--` and `/* */`, also nested). A word in a comment does not fail the check.
- The check does not ignore string constants and dollar-quoted bodies. `DO $$ BEGIN DROP TABLE x; END $$` and `EXECUTE 'DROP ...'` fail the check (fail closed).
- The check removes the content of quoted identifiers. A column `"type"` or `"dropReason"` does not fail the check.
- `ALTER` and `TYPE` must be in the same statement.
- `ALTER TYPE ... ADD VALUE` (a new enum value) also needs the marker: the running version cannot read an enum value that it does not know.

**Approval marker:** after a review, add this line to `migration.sql`:

```sql
-- expand-contract-approved
```

The marker must be a real SQL line comment: `--` is the first text on its line. Text after the marker is permitted (for example, a reason). The check does not accept the marker in a string constant, a quoted identifier, a block comment (`/* */`), a dollar-quoted body (`$$ ... $$`) or after a statement on the same line. The marker approves the complete file. Add it only when the running app version does not use the removed or changed object.

The check also fails when an existing migration was changed. This rule applies with and without the marker.

**Limits:** the check finds only the patterns in the table. These changes can also stop the running app version, and the check does **not** find them:

- `ALTER TABLE ... ALTER COLUMN ... SET NOT NULL`: the running version can write rows without the value.
- `ADD COLUMN ... NOT NULL` without a `DEFAULT`: the running version does not write the new column, so its inserts fail.
- A new unique index or unique constraint: inserts and updates of the running version can fail, and the migration fails when existing rows have duplicates.
- `TRUNCATE`, `DELETE` and `UPDATE`: data changes that the running version does not expect.
- New `CHECK` and foreign key constraints, and changes of defaults.

A reviewer must check each migration for these changes by hand, also when the check passes. Prisma writes the SQL of `db:migrate --create-only` to `migration.sql`. Read it before the pull request.

### What "new" means

| Mode           | Where                                  | New migration                                                                                                                                | Also fails when                                                                                                                                                          |
| -------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--database`   | Deploy workflow (before the migration) | A migration directory with `migration.sql` that has no finished, not rolled back row in `_prisma_migrations` of the database in `DIRECT_URL` | An applied migration has a different SHA-256 checksum than the file (it was changed). An applied migration is not in the commit (the commit is older than the database). |
| `--base <ref>` | CI, pull requests only                 | A migration directory that is not in the base commit of the pull request                                                                     | A file of a migration in the base commit was changed, deleted or added (also `migration_lock.toml`).                                                                     |

- The database mode compares with the real state of the database. Thus a failed deployment, a skipped deployment or two quick pushes do not hide a migration.
- First deployment: when `_prisma_migrations` does not exist, all migrations are new. The existing migrations pass the check.
- The database mode only reads. It sets `default_transaction_read_only = on` for its session.
- Prisma stores the SHA-256 (hex) of `migration.sql` in `_prisma_migrations.checksum`. The script was compared with the test database (read-only): all checksums are equal.
- The output contains migration names and rule names only. Errors show the class name and a safe code only.

## Preview database policy (Planned)

- v0.0 has no preview deployments.
- When the project adds preview deployments (for example for pull requests), each preview gets its own Neon branch from `development`. The deployment applies the migrations of the pull request to that branch only.
- A preview never connects to a shared database that has a different schema.
- The Neon Free plan permits 10 branches for each project (https://neon.com/docs/introduction/plans). The `development`, `test` and default branches use 3. Delete a preview branch when the pull request closes.

## Production (Planned, v0.8)

- A separate Vercel project (for example `devws-production`) and the Neon default branch with its own database and roles.
- A runtime database role with minimum permissions. The migration role is a different role.
- A custom domain, public registration only after email verification and password recovery (refer to [docs/security.md](security.md)).
- The same workflow pattern: CI, migration check, `prisma migrate deploy`, `vercel deploy --prebuilt --prod`, smoke tests. Deployment only after a manual approval (GitHub environment protection rule).
- Backups and a restore test before the first production data.

## Rollback (Implemented, v0.0.7)

### Application

1. In the Vercel dashboard, open the project `devws-development` and click **Instant Rollback**. On the Hobby plan, you can roll back only to the previous production deployment (https://vercel.com/docs/instant-rollback).
2. The database stays at the new schema. Expand-and-contract makes sure that the previous app version works with it.
3. After a rollback, Vercel does not assign the stable domain to new production deployments. Then the step "Check that the development origin points to the new deployment" of the deploy workflow fails.
4. To end the rollback, promote a deployment: in the dashboard, click **Manage** on the production deployment tile, or run `vercel promote <deployment URL>`. Then run the deploy workflow again (**Run workflow**).

### Database

- Migrations are forward-only. To undo a migration, make a new migration that reverses it, with the normal check.
- The Neon Free plan has a restore window of up to 6 hours (https://neon.com/docs/introduction/plans). Use it only for data loss. A restore also removes the changes of the local development work, because both use `devws_dev`.

## Definition of done, items 8 to 10 (Planned check after the external actions)

| Item | Check                                                                                                                                                                                                                                                                   |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8    | Open a pull request. The check `Verify` passes. In **Settings → Branches** (or **Rules**), the rule for `main` requires `Verify`. A direct `git push` to `main` is rejected.                                                                                            |
| 9    | The run of `Deploy development` passes. The smoke test step shows "Without the bypass header: ... (protected)". In a private browser window, `DEVELOPMENT_ORIGIN` shows the Vercel login, not the app.                                                                  |
| 10   | In **Actions → Deploy development**, click **Run workflow** two times, quickly. The second run shows that it waits for the run in the concurrency group `deploy-development`. It starts after the first run is complete. Both runs deploy (both use the tip of `main`). |

**Deviation from the plan (item 10), the owner must accept it:** the plan says "two pushes in quick succession". The reliable check is two manual runs. Two pushes in quick succession (the wording of item 10) also show the wait when the second CI run completes while the first deploy run runs. When the second commit is already on `main` before the first deploy run starts, the first run deploys nothing ("Skipped: ... is not the tip of main"). This is correct behavior. Use the manual runs for a reliable check.

## External actions for the owner (Planned, owner)

Do these steps in this order. They create external resources. The agent did not do them. Values are never put in the repository. The Neon branches `development` and `test` already exist: do not change them.

### 1. GitHub repository

1. Create a repository on GitHub. Name: `developer-workspace`. Owner: your personal account. Do not add a README, a license or a `.gitignore` (the repository has them).
2. Visibility: **Public** is recommended. Reasons and costs:
   - Public repositories: standard GitHub-hosted runners are free (https://docs.github.com/en/billing/concepts/product-billing/github-actions).
   - Private repositories on GitHub Free: $12 of included Actions usage each month. A Linux 2-core runner costs $0.006 per minute (about 2,000 minutes). Without a payment method, GitHub blocks the usage when it is used (same source). One CI run needs about 10 to 15 minutes (estimate).
   - GitHub Free permits environments only for public repositories (https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments). Protected branches for private repositories need GitHub Pro or GitHub Team (https://docs.github.com/en/get-started/learning-about-github/githubs-plans). The deploy workflow needs the environment `development`. Thus a private repository needs GitHub Pro (refer to https://github.com/pricing).
   - The license is AGPL-3.0. Before you make the repository public, make sure that no file contains a secret (`git ls-files` was checked in v0.0.7) and that the Git history contains no personal data that you do not want to publish.
3. Add the remote and push `main` and the milestone branches. The workflows start after the push.

### 2. Vercel project

1. Use the Vercel **Hobby** plan. Limits and terms (https://vercel.com/docs/plans/hobby, https://vercel.com/docs/limits/fair-use-guidelines):
   - Hobby is free and for non-commercial personal use only. Commercial use needs Pro.
   - Each month: 1,000,000 function invocations, 4 hours of Active CPU, 360 GB-hours of provisioned memory, 100 GB of Fast Data Transfer. 100 deployments each day. 1 concurrent build (https://vercel.com/docs/monorepos/monorepo-faq: "Hobby plans are limited to 1 Concurrent Build"). The workflow builds on GitHub, not on Vercel.
   - When a limit is exceeded, you must usually wait 30 days before you can use the feature again.
   - Runtime logs: 1 hour.
2. Create the project `devws-development` in your Hobby team. Do not connect the Git repository (recommended). For example, run `vercel project add devws-development` on your computer. If you import the Git repository in the dashboard, `apps/web/vercel.json` stops Git deployments.
3. In **Settings → Build and Deployment**: Framework Preset **Next.js**. Root Directory **`apps/web`**. **Include files outside the root directory in the Build Step**: on (the app uses `packages/contracts`). Node.js Version **24.x**.
4. In **Settings → Functions**, select a region near the Neon region (for example `fra1` for AWS Europe Central). The default is `iad1` (Washington, D.C.).
5. In **Settings → Deployment Protection**: Vercel Authentication **on**, scope **All Deployments**. Do not select Standard Protection.
6. In the same page, **Protection Bypass for Automation**: create one secret (name: `github-actions-deploy`). Copy it for step 4.
7. In **Settings → Environment Variables**, add the variables of "Vercel project `devws-development`, environment Production", for the **Production** environment only.
8. Copy the stable production domain of the project (for example `devws-development.vercel.app`). This is `DEVELOPMENT_ORIGIN`, with `https://`.
9. In **Account Settings → Tokens**, create a token for the deploy workflow. Scope: your Hobby team. Expiration: for example 90 days. Write the expiration date in your calendar.
10. Copy the Team ID (**Team Settings → General**) and the Project ID (**Project Settings → General**).

### 3. Neon (no change)

- Use the existing branch `development`. Copy the direct URL (without `-pooler`) and the pooled URL of `devws_dev` from **Connect**, with `sslmode=verify-full`.
- Free plan limits (https://neon.com/docs/introduction/plans): 10 branches for each project, 1 GB of storage for each project (20 GB in total), 100 CU-hours for each project each month, scale to zero after 5 minutes (always on), restore window up to 6 hours. When the compute hours are used, Neon suspends the compute until the next month. The deployed app and the CI do not use the `test` branch (CI has its own database).

### 4. GitHub environment and secrets

1. In **Settings → Environments**, create the environment `development`.
2. **Deployment branches and tags**: **Selected branches and tags**, add the rule `main`.
3. Do not add required reviewers (they stop the automatic deployment). Add them for production later (Planned, v0.8).
4. Add the environment secrets and the variable of "GitHub environment `development`" (names only in this document).

### 5. Branch protection on `main`

Wait until the first CI run is complete. GitHub shows a status check in the list only after it ran one time. Then, in **Settings → Branches → Add branch protection rule** (or **Rules → Rulesets**) for `main`:

| Setting                                          | Value                                                                      |
| ------------------------------------------------ | -------------------------------------------------------------------------- |
| Require a pull request before merging            | On. Required approvals: 0 (one owner cannot approve the own pull request). |
| Require status checks to pass before merging     | On. Required check: **`Verify`** (source: GitHub Actions).                 |
| Require branches to be up to date before merging | On                                                                         |
| Do not allow bypassing the above settings        | On                                                                         |
| Allow force pushes                               | Off                                                                        |
| Allow deletions                                  | Off                                                                        |

### 6. First deployment

1. Merge the pull request of v0.0.7 into `main`. CI runs on `main`. Then `Deploy development` starts.
2. Or open **Actions → Deploy development → Run workflow** (branch `main`).
3. Do the check in "`AUTH_TRUSTED_PROXY=vercel`".
4. Do the checks in "Definition of done, items 8 to 10".
5. Sign up on `DEVELOPMENT_ORIGIN` with your allowed email. The browser asks for the Vercel login first.

## Limits and risks (Implemented, v0.0.7)

- The deployed development environment and local development share `devws_dev`. A local `db:migrate` changes the database of the deployed app. Use `db:migrate --create-only` and let the deploy workflow apply the migration, or make sure that the migration is compatible with the deployed version.
- The bypass secret skips Deployment Protection for each deployment of the project. Keep it only in the GitHub environment. Regenerate it when it can be known by others, then update the GitHub secret.
- The Vercel token can deploy and change all projects of the Hobby team. Use an expiration date and rotate it.
- `NEON_DEVELOPMENT_DIRECT_URL` uses the owner role of the development branch. A role with fewer permissions is Planned (v0.8).
- `pnpm dlx` downloads the Vercel CLI from the npm registry in each run. The `vercel` version is exact, but some transitive dependencies have version ranges, and the download is not in `pnpm-lock.yaml`. The code runs with `VERCEL_TOKEN` in its environment (refer to "Vercel CLI").
- The deploy workflow was checked with `actionlint` 1.7.12 and ShellCheck 0.11.0, but it did not run on GitHub yet.
