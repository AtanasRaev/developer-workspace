# Deployment

This document describes the CI pipeline, development and production deployments, the migration policy, rollback and the steps that the owner does outside the repository.

The repository is public. The owner starts each development deployment. The existing workflow checks the branch, commit, and CI result. Follow the [review procedure](#review-before-merge-implemented-v007-procedure) before merging.

## Overview (Implemented, v0.0.7)

```
main push or pull request ──> CI (.github/workflows/ci.yml) ──> Verify

owner: Actions → Deploy development → Run workflow (branch main)
                         ──> Deploy development (.github/workflows/deploy-dev.yml)
                            1. ref check: only refs/heads/main
                            2. deploy guard: commit = tip of main, CI "Verify" succeeded for it on a push to main
                            3. migration compatibility check
                            4. tip check, then prisma migrate deploy  ──> Neon branch "development"
                            5. vercel pull / build, tip check, vercel deploy --prebuilt --prod
                            6. alias check, smoke tests through Vercel Deployment Protection
```

- The deploy workflow deploys the hosted development environment. Vercel does not deploy from Git (`apps/web/vercel.json`: `"git": { "deploymentEnabled": false }`).
- The application never applies migrations at startup. The deploy workflow applies migrations for hosted development. The Compose migration service applies migrations for self-hosting. Each applies migrations before the new web version starts.
- Production is active. See the [v1.0.0 deployment record](roadmap.md#v100-release-and-production-deployment-implemented). Preview deployments remain planned.

## Deployment options (Implemented)

The app has three supported deployment options. Hosted development and production are active.

| Option                 | Purpose and required services                                                                                                                                                                            | Migrations                                                                                                                            | Backups                                                                                                                                     | Email                                                                | Billing                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Hosted Vercel and Neon | Development on `devws-development` and Neon `devws_dev`. Production uses a separate Vercel project, an allowlist and Neon `devws_prod`. Dispatch development on `main` and production on `release/v1.0`. | **Deploy development** or **Deploy production** applies migrations before release. Production also applies runtime and backup grants. | Neon restore history. The encrypted backup succeeded before deployment. The owner must verify a scheduled run and test an isolated restore. | Resend with a verified sender and server API key.                    | Stripe test mode is configured on development. Production billing is disabled.                                     |
| Docker Compose         | A private installation on a computer or server. Docker Engine, Compose, BuildKit and PostgreSQL in a container. A trusted reverse proxy can provide HTTPS for shared access.                             | The `migrate` service runs Prisma migrations and sets the runtime role before `web` starts.                                           | Named PostgreSQL volume. The operator makes and tests backups separately.                                                                   | Resend for shared access. Local loopback tests can use mail capture. | Leave Stripe variables unset for a normal installation. The app includes optional test-mode billing configuration. |
| Local development      | Source changes and local checks with Node.js 24, pnpm and PostgreSQL. The documented setup uses Neon development and a separate guarded test database.                                                   | Run the Prisma commands in the database guide. Test migrations use the test database guard.                                           | Use the PostgreSQL backup procedure or Neon restore history for the selected development database. The CI test database is disposable.      | Local loopback mail capture with synthetic addresses, or Resend.     | Optional local test configuration only. Keep live keys out of all environments.                                    |

- For hosted setup, see [environments](#environments-implemented-v007), [development workflow](#deploy-workflow-implemented-v007), [production setup and restore](#production-implemented-in-the-repository-v08), [mail configuration](#authentication-mail-configuration-implemented-in-the-repository-v08) and [Stripe test-mode setup](#stripe-test-mode-setup-implemented).
- For Docker Compose, see [self-hosting](self-hosting.md), including [configuration](self-hosting.md#configuration-implemented-v08), [upgrade](self-hosting.md#upgrade-implemented-v08), and [backup responsibilities](self-hosting.md#backups-implemented-part-v08-operator-responsibilities).
- For local development, see [local setup](../README.md#local-development), [database commands](database.md#commands-implemented-v002), [mail capture](self-hosting.md#capture-mail-without-network-access-implemented-v08) and [test safety](testing.md#safety-rules-implemented-v006).

## Environments (Implemented, v0.0.7)

| Environment            | Application                                                          | Database                                                           | Access                                                                         |
| ---------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Local development      | `pnpm dev` on your computer                                          | Neon branch `development`, database `devws_dev`                    | Your computer                                                                  |
| Local tests            | Vitest, Playwright (`next start` on port 3100)                       | Neon branch `test`, database `devws_test`                          | Your computer                                                                  |
| CI                     | Integration and E2E jobs                                             | Separate PostgreSQL container with `devws_test` for each job       | The runner only                                                                |
| Development (deployed) | Vercel project `devws-development`, production target, stable domain | Neon branch `development`, database `devws_dev`                    | Standard Protection on generated URLs; app authentication on the stable origin |
| Preview                | None (Planned)                                                       | Refer to "Preview database policy"                                 | —                                                                              |
| Production             | Separate Vercel Hobby project                                        | `devws_prod` on the default branch of a separate Neon Free project | Public origin with app authentication and invite-only registration             |
| Self-hosted            | [Docker Compose](self-hosting.md) (Implemented, v0.8)                | PostgreSQL container with a named volume                           | Loopback host port                                                             |

The deployed development environment and local development use the same database (`devws_dev`). A migration that the deploy workflow applies is thus also applied for local development. Pull `main` before you continue local work.

## CI workflow (Implemented, v0.0.7)

The workflow in `.github/workflows/ci.yml` runs for pull requests (PRs) and pushes to `main`. A push to a PR branch starts only the PR check. The test jobs and the build use the exact PR head commit. On `main`, they use the push commit.

CI does not test the PR head combined with later changes to `main`. A PR that is behind `main` can pass even if the combined code fails. Update the branch before the merge. Wait for CI and get a new review. After the merge, the full run on `main` tests the combined code. The deploy guard blocks deployment if the run or `Verify` fails.

| Job                                    | Checks                                                                                                                                                                                                                                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Classify changes`                     | Read the full PR diff from the merge base to the head. Select the full run for every push to `main`.                                                                                                                                                                                         |
| `Fast checks`                          | Check the scanner checksums and scan for secrets. Install dependencies with `pnpm install --frozen-lockfile`. Run the audit, lint, type check, format check, migration check and OpenAPI check. Install age. Run `pnpm test`. Build without secrets. Check the first-load JavaScript budget. |
| `Integration 1/4` to `Integration 4/4` | Each runner applies the migrations with `pnpm --filter @devws/web db:test:deploy`. It runs its share of the integration files in sequence. The suite includes the fresh-migration tests.                                                                                                     |
| `E2E 1/3` to `E2E 3/3`                 | Each runner applies the migrations to a separate database. It installs the Chromium headless shell and its dependencies. It runs its share of the E2E files with one worker and billing off. Then `E2E 1/3` runs `billing.spec.ts` with synthetic billing on.                                |
| `Compose smoke`                        | Build and test a separate Compose project.                                                                                                                                                                                                                                                   |
| `Verify`                               | Wait for all jobs. Check each result, including the results of both test matrices and the seven shard outputs.                                                                                                                                                                               |

Only a PR with a nonempty diff can use the shorter run. Each change must affect only regular files in `docs/` or root files that end in `.md`. The app serves `docs/getting-started.md`, so this file always requires the full run. The classifier reads NUL-separated Git records. It checks both file modes and both paths of a rename. A symbolic link, a submodule, any other path or a diff error requires the full run.

`Fast checks` runs in parallel with classification. The integration jobs, E2E and Compose start together after classification unless the classifier selects the shorter run. Each integration and E2E job runs `.github/scripts/ci-images.sh postgres` on separate runners. The script starts a fresh PostgreSQL container on loopback port 5432. CI sends TERM to `docker run` after 30 seconds. If the command continues for 5 more seconds, CI sends KILL. The health check uses `pg_isready` over TCP. Migrations can start only if the container becomes healthy within 120 seconds. If startup fails, the script shows the exit code and the last 20 log lines from the test container, if available. See [Tests in CI](testing.md#tests-in-ci-implemented-v007).

`Verify` runs with `always()`. Classification and fast checks must succeed. For the shorter run, integration, E2E and Compose must have the result `skipped`. All seven shard outputs must be empty. For the full run, both test matrices and Compose must succeed. Each shard sets its own output to `success` after its tests pass. A billing test failure prevents the success output for `E2E 1/3`. A missing output fails `Verify` even if the matrix reports success.

`Verify` checks only the results and outputs that GitHub sends to it. A late cancellation can leave a successful `Verify` on a cancelled run. Check both the run and the job before the merge. Keep the name `Verify` for the deploy guard and the review procedure.

When you [re-run failed jobs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs), GitHub also runs their dependent jobs, including `Verify`. Shards that GitHub does not run again keep their previous outputs.

- The scan, migration check and [OpenAPI check](api.md#v1-stability-and-deprecation-policy-implemented) use the same base. For a PR, use the merge base of the event base and head commits. For a push, use the previous tip of `main` (`github.event.before`). On the first push, scan the full tree. There is no previous migration or API contract to check. A missing commit in any other run fails the check.
- Classification and fast checks use full history for PRs. Fast checks also use full history on `main`. Keep the literal `fetch-depth: 0` for these checkouts.
- Each PR has its own concurrency group. A new run can cancel an older run for that PR. Each push to `main` has a separate group with the commit SHA and run ID. CI never cancels a previous push to `main`.
- CI uses only `contents: read` and synthetic test values. It uses no repository secrets. Each action has a full commit SHA and a version comment. The PostgreSQL and Node.js images have exact tags and digests.
- The Node.js jobs use `.nvmrc` and check the pnpm version against `packageManager`. CI does not share a dependency or browser cache between runs.

### CI image pulls (Implemented)

CI reads the image pins from `compose.yaml` and `apps/web/Dockerfile`. It tries Docker Hub first. [GitHub-hosted runners can pull public images without the Docker Hub pull rate limit](https://docs.github.com/en/actions/reference/limits#docker-hubs-rate-limit-for-github-actions). If the pull fails, CI shows a warning with the image and exit code. CI logs the full Docker output. It tries ECR Public once with the same tag and digest. If both pulls fail, the job stops.

Each pull has a 180-second limit. CI sends TERM at the limit and KILL after 5 more seconds if necessary. After each successful pull, CI checks the local image digest. If the digest is missing, unreadable or different from the pin, the job stops immediately.

`Compose smoke` runs `.github/scripts/ci-images.sh compose`. The script selects a registry for each image. The script checks that each external `FROM` instruction uses its own build argument. A temporary Compose file sets `NODE_BUILD_IMAGE` for both builds and `NODE_WEB_IMAGE` for the web build. It also selects the local PostgreSQL image. CI uses the original Dockerfile. Both build arguments default to the pinned ECR Public images for self-hosting.

### Dependency and secret checks (Implemented, v0.8)

The `Fast checks` job runs `pnpm audit` through `.github/scripts/check-audit.mjs`. A high or critical finding must match the advisory ID, severity, package, version and dependency path in `.github/security/audit-allowlist.json`. The check fails for findings after the review date and for an invalid audit report.

The job verifies the SHA-256 checksums of the secret scanner and its allow-list. The scanner checks added lines between the PR merge base and PR head. For a push to `main`, it checks the changes since the previous tip. It reports the path, line and rule. It keeps the matching value out of the log. The allow-list in `.github/security/secret-allowlist.json` permits exact synthetic values by path, rule and SHA-256 digest. Check each exception in review. After a reviewed change, update the checksums:

```sh
sha256sum .github/scripts/scan-secrets.mjs .github/security/secret-allowlist.json > .github/security/secret-scanner.sha256
```

### Compose smoke test (Implemented, v0.8)

The `Compose smoke` job builds the images and starts a separate Compose project with synthetic values. It checks that a short authentication secret causes the web container to exit with an error. It then uses a valid secret and waits for the web service to become healthy. It queries the `Workspace` table to check that migrations ran. It checks `/api/v1/health`, `/api/v1/ready` and the sign-in page. It removes the project and its volume at the end of the job.

### Test-only values in CI (Implemented, v0.0.7)

| Value                                                                                           | Where                                                    | Why it is safe                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD: ci-only-password-not-a-secret` and the same password in `TEST_DATABASE_URL` | `ci.yml`, service container                              | The database exists only inside one job on one runner. It is empty at the start and deleted at the end. It contains synthetic test data only. Nothing outside the runner can connect to it. |
| `TEST_DATABASE_URL` (`postgresql://devws_test_owner:...@localhost:5432/devws_test`)             | `ci.yml`                                                 | The test database guard accepts it: it has a host and a user, and the name ends with `_test`. `DATABASE_URL` and `DIRECT_URL` are not set in CI.                                            |
| `BETTER_AUTH_SECRET` of the integration tests and the E2E tests                                 | `tests/setup/integration.ts`, `tests/e2e/support/env.ts` | Synthetic values that the tests set (from v0.0.6). No deployed environment uses them.                                                                                                       |

### Build without secrets (Implemented, v0.0.7)

The step `Build without secrets` starts the local font fixture and `pnpm build` with `env -i`. The step passes only `PATH`, `HOME`, `CI`, `NEXT_TELEMETRY_DISABLED`, and `COREPACK_ENABLE_DOWNLOAD_PROMPT`. The fixture supplies the installed Inter font over loopback. The build receives no test database URL or credentials.

Each `pnpm test:e2e` run makes a build with the synthetic E2E values (refer to [docs/testing.md](testing.md)). This build replaces `apps/web/.next`. The default browser run has billing disabled. The enabled billing run intercepts the session requests and uses a synthetic API key that the server refuses before it creates a Stripe client. The unit and integration tests use fake Stripe clients and the local webhook signature functions. CI makes no Stripe API calls.

## Deploy workflow (Implemented, v0.0.7)

File: `.github/workflows/deploy-dev.yml`.

### Trigger and deploy guard (Implemented, v0.0.7)

- Trigger: `workflow_dispatch` only. The owner starts each deployment by hand: **Actions → Deploy development → Run workflow**, branch `main`. There is no automatic deployment after CI.
- Reason: without GitHub environments, an automatic `workflow_run` deployment gives no other control point than the workflow file. A manual start keeps the owner in control of each migration on the shared database `devws_dev`. It also makes the first deployment and a redeployment the same procedure.
- The workflow checks these rules:

  | Rule                                                                                                                                                                                    | Where                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | When                                                                                                   |
  | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
  | (a) The run is on the branch `refs/heads/main`. Another branch or a tag is refused.                                                                                                     | First step (shell, before the checkout and before any secret), and again in `deploy-guard.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | At the start                                                                                           |
  | (b) The commit (`github.sha`) is the current tip of `main` (GitHub API `GET /repos/{repo}/branches/main`).                                                                              | `node apps/web/scripts/deploy-guard.ts all`, then `... tip`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | At the start, again directly before `prisma migrate deploy`, and again directly before `vercel deploy` |
  | (c) A CI run of `.github/workflows/ci.yml` exists for this exact commit, with event `push`, branch `main`, status `completed` and conclusion `success`, and its job `Verify` succeeded. | `deploy-guard.ts all` (API `GET .../actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=<sha>&per_page=100&page=<n>`, then `GET .../actions/runs/<id>/jobs`). The script checks each required field in the response. It reads the pages in order and stops at the first qualifying run. It requests the next page only when the response `Link` header has the relation `next` (RFC 8288 syntax: quoted or token value, any case). A `Link` field gives no next page when any link fails one of these checks, or when it has only anchored `next` links: the parameter syntax of every parameter (after `=` a non-empty token or a quoted string); a non-empty target with only RFC 3986 characters, two hexadecimal digits after each `%`, and a URL that parses; a `rel` parameter on every link; at least one relation type in the first `rel` of each link, each a registered name (RFC 8288 syntax) or a value that passes the target checks and has a scheme. Only the first `rel` of a link is checked and used. The full RFC 3986 grammar is not enforced. GitHub returns at most 1,000 runs for this filter, so after 10 pages without a qualifying run the guard refuses. | At the start                                                                                           |

- Both deploy workflows use this guard. It checks the run conclusion and searches the latest job list for a completed, successful `Verify`. The order and names of the other jobs do not affect the guard. A PR run cannot qualify for deployment.
- Permissions of the job: `contents: read` (checkout, tip of `main`) and `actions: read` (CI runs and jobs). The token is `GITHUB_TOKEN`. The guard prints commit SHAs and fixed messages only: no run ID, no ref name, and the tip only when it is a valid SHA. API errors (exit code 2) also print fixed messages: a known HTTP status, invalid JSON, a failed request, or a fixed fallback for any other error.
- When a newer commit is pushed to `main` during the run, the next tip check stops the run before the migration or before the deployment. Start the workflow again.
- Tests: `apps/web/tests/unit/deploy-guard.test.ts` (fake GitHub API: wrong branch, tag, a tag named `main`, a commit that is not the tip, no CI run, a failed CI run, a CI run of a `pull_request` event, no `Verify` job, a qualifying run on the second page, no further page without a `rel="next"` link or after a qualifying run, a refusal after 10 pages, exact output, the happy path). `apps/web/tests/unit/ci-workflow.test.ts` makes sure that the workflow has only `workflow_dispatch`, the ref check before the checkout and before any secret, the guard before any secret, a tip check directly before the migration and directly before the deployment, the concurrency settings, no `environment:` and only the permissions `contents: read` and `actions: read`.

### Residual risk (Implemented, v0.0.7)

Keep repository write access restricted to protect secrets:

- Repository secrets are available to each workflow run of the repository, also to a run on another branch. A person with write access can push a branch with a changed workflow file (for example a deploy workflow without the checks, or a new workflow that reads the secrets), and start it on that branch.
- Thus the checks in the workflow protect against **mistakes** (a wrong branch, an old commit, a commit without green CI). They do **not** protect against a person with write access who wants to misuse the secrets.
- Do not add collaborators with write access to the repository. Give other people read access only, or no access.
- CI workflows on pull requests from forks do not get repository secrets. Refer to "CI workflow".
- Dependabot uses Dependabot secrets. The configuration groups npm updates and GitHub Actions updates in separate weekly groups.
- The deploy workflow does not run untrusted code from pull requests. It checks out only the tip of `main`.
- The current workflow uses repository secrets. It does not use a GitHub environment.

### Concurrency

```yaml
concurrency:
  group: deploy-development
  cancel-in-progress: false
```

- One run at a time. A new run waits until the running run is complete. GitHub never cancels a running deployment or migration.
- GitHub keeps only one waiting run in the group. When a third run starts, GitHub cancels the waiting run (not the running run). The newest run then deploys the tip of `main` (after its own guard checks).
- `prisma migrate deploy` also uses a PostgreSQL advisory lock. This is a second protection against two migrations at the same time.

### Steps of the job `Deploy development`

The job uses repository secrets and the repository variable `DEVELOPMENT_ORIGIN`. It has `contents: read` and `actions: read`.

1. Refuse a run that is not on the branch `main` (before the checkout and before any secret).
2. Check out the commit of the run (`github.sha`, `persist-credentials: false`). Set up Node.js.
3. Deploy guard: `node apps/web/scripts/deploy-guard.ts all` (rules a, b and c).
4. Check the configuration. The step stops when a secret or a variable is missing, when the database URL is a pooled URL, or when `DEVELOPMENT_ORIGIN` is not an `https` origin. It masks the host, the user name, the password and the database name of the database URL, and the host of `DEVELOPMENT_ORIGIN`. Prisma prints the host and the database name, and GitHub then shows `***`.
5. Install with `pnpm install --frozen-lockfile`.
6. Migration compatibility check: `pnpm --filter @devws/web db:check-migrations --database`. Refer to "Migration policy".
7. Tip check (`deploy-guard.ts tip`), then apply the migrations: `pnpm --filter @devws/web db:deploy` with `DIRECT_URL` from the secret `NEON_DEVELOPMENT_DIRECT_URL`.
8. `vercel pull --yes --environment=production`, `vercel build --prod`. Tip check. `vercel deploy --prebuilt --prod --archive=tgz`. The CLI is `vercel@65.16.0` through `pnpm dlx` (refer to "Vercel CLI"). Each command runs through `.github/scripts/vercel-cli.sh` (refer to "Logs").
9. Make sure that the development origin points to the new deployment (`check-deployment-alias.ts`, Vercel API lookups of both URLs). After an Instant Rollback, this step fails. Refer to "Rollback".
10. Run the smoke tests. For requests with the bypass header, read the header from a file with mode 600.

| Request                                                      | Expected                                |
| ------------------------------------------------------------ | --------------------------------------- |
| `<deployment URL>/api/v1/health`                             | `200`, body contains `"status":"ok"`    |
| `<DEVELOPMENT_ORIGIN>/api/v1/health`                         | `200`, body contains `"status":"ok"`    |
| `<DEVELOPMENT_ORIGIN>/api/v1/ready`                          | `200` (the database answers)            |
| `<DEVELOPMENT_ORIGIN>/sign-in`                               | `200`, the page contains `Sign in`      |
| `<deployment URL>/api/v1/health` without the bypass header   | Vercel Authentication challenge         |
| `<DEVELOPMENT_ORIGIN>/api/v1/workspaces` without credentials | HTTP 401 `UNAUTHENTICATED` from the app |

The smoke requests have up to 6 attempts, 10 seconds apart. The generated deployment health check uses the bypass header. The stable origin checks use no bypass header. A Neon compute that scaled to zero can need some seconds to start. Then `/api/v1/ready` first returns `503`.

The generated URL protection check sends no credentials and follows no redirects. It must show a recognized Vercel Authentication challenge. The stable origin workspace request must return the app error without data.

11. Remove the pulled Vercel settings (`.vercel/`) and the temporary files, also after a failure.

### Logs (Implemented, v0.0.7)

Keep private values out of GitHub Actions logs at all repository visibility levels. The Vercel CLI can print account details in inspection and deployment URLs. The workflow uses these controls.

- `.github/scripts/vercel-cli.sh` runs each Vercel CLI command. When the command succeeds, it prints only a fixed line (for example `vercel deploy: done.`). When the command fails, it prints the error with the exit code and the CLI output. In this output, it replaces `vercel.com` URLs, `*.vercel.app` hosts and `team_`, `prj_` and `dpl_` IDs with `<redacted>`. The error message stays readable. A team or user name that the CLI prints as plain text (not in a URL) is not removed.
- The deploy step writes the CLI standard output (the deployment URL) to a file, masks the host (`::add-mask::`) before any use, and prints only "The deployment is created." The deploy step removes the file when it exits, also if the CLI fails.
- The configuration step masks the host of `DEVELOPMENT_ORIGIN`. The smoke tests print the labels `deployment` and `origin`, not URLs. `curl` error messages (they can contain the host) are not shown. The status `000` means that the connection failed.
- The alias check uses the Vercel API with the project-scoped token. It compares READY deployment IDs from the expected project and prints fixed messages only. It never prints API responses.
- The job has no environment `url` (and no environment).
- For more detail on a failure, run the same command on your computer, or open the deployment in the Vercel dashboard.

### Vercel CLI (Implemented, v0.0.7)

The workflow runs `pnpm dlx vercel@65.16.0`. The Vercel CLI is not a project dependency, because only the deploy workflow uses it. The version of `vercel` is exact. It was published on 2026-11-14 (at least 14 days before v0.0.7).

**Risk:** `pnpm dlx` does not use the lockfile of the project. `vercel@65.16.0` pins `@vercel/cli-support` and the native binaries to `65.16.0`, but not all transitive dependencies are exact. For example, `@vercel/cli-support@65.16.0` depends on `luxon: ^3.4.0`. Thus a new release of such a package can change the code that runs. This code runs while `VERCEL_TOKEN` is in the environment, so a compromised package could read the token and deploy or change the development project. Mitigations: the token has an expiration date and only the deploy job has it. Planned: install the CLI from a separate lockfile, or use a fixed binary with a checksum.

To update the CLI, change `VERCEL_CLI` in `deploy-dev.yml`. Check the version first with `pnpm view vercel time --json`.

### Root directory and `vercel.json` (Implemented, v0.0.7)

- The Vercel project uses the root directory `apps/web`. The workflow runs the Vercel CLI from the repository root. `vercel build` then builds in `apps/web` and writes the output to `.vercel/output` in the repository root. `vercel deploy --prebuilt` reads the output from the same place. (Verified in the source of the Vercel CLI 65.16.0: `workPath` is the root directory, the output directory is relative to the directory of the command.)
- Vercel reads `vercel.json` from the root directory. Thus the file is `apps/web/vercel.json`.
- `apps/web/vercel.json` sets `framework: nextjs`, `installCommand: pnpm install --frozen-lockfile` and `git.deploymentEnabled: false`. The file is valid for the schema https://openapi.vercel.sh/vercel.json.
- `apps/web/package.json` sets `engines.node` to `24.x`. Vercel uses this value before the project setting. The Vercel default is Node.js 26.

## Stable origin and Deployment Protection (Implemented, v0.0.7)

The original v0.0.7 setup used All Deployments protection. The owner later approved [Standard Protection for hosted CLI access](terminal-start-slice.md#hosted-development-access-implemented). The v0.4 deploy workflow checks for a Vercel Authentication challenge on the generated URL and app authentication on the stable origin. Further hosted CLI access remains deferred.

### Problem

`BETTER_AUTH_URL` and the trusted origin of Better Auth must be one stable origin. Better Auth rejects a sign-in from a different origin. Each Vercel deployment has a new URL (`<project>-<hash>-<scope>.vercel.app`). Thus the app cannot use the deployment URL.

### Decision

- Make one Vercel project only for the development environment: `devws-development`.
- Deploy to the **production target** of this project (`vercel deploy --prebuilt --prod`). Vercel then assigns the stable domain `https://<vercel-app-hostname>` to each new deployment. (When this name is not available, Vercel adds a suffix. Use the domain that Vercel shows.)
- `BETTER_AUTH_URL` and the GitHub repository variable `DEVELOPMENT_ORIGIN` are this domain.
- The production target of `devws-development` serves the development environment of the application. The production app uses a separate Vercel project and Neon database.
- Use **Vercel Authentication** with **Standard Protection** for generated deployment URLs. The stable origin uses application authentication. The earlier All Deployments decision applies to the original v0.0.7 deployment.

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

For the original v0.0.7 requirement "reachable only through Vercel protection" (definition of done, item 9), the smoke tests required a Vercel Authentication challenge from both URLs on each deployment.

### Other options (not selected)

| Option                                                         | Result                                                                                                                     | Cost                                                                |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Production target with Standard Protection                     | The stable domain is not protected. Does not meet item 9.                                                                  | Free                                                                |
| Preview deployments with a stable alias (`vercel alias`)       | More steps (an alias for each deployment). A custom alias is not protected the same way as a generated URL. Not necessary. | Free                                                                |
| Custom environment (for example `staging`) with its own domain | Not necessary for one environment.                                                                                         | Refer to the current Vercel plans                                   |
| Password Protection instead of Vercel Authentication           | Access with a shared password, without a Vercel account.                                                                   | Pro plan ($20 per month per seat) and $20 per month for the project |

### Deployment verification

- The original deployment confirmed protection on both URLs. For the current workflow, confirm the challenge on the generated deployment URL. The workflow accepts an HTTPS redirect to `vercel.com/sso-api` with an HTTPS return URL on the tested origin. It also accepts HTML or structured JSON `401` responses with Vercel Authentication markers and an SSO URL for that origin. The Vercel docs describe the login redirect. The response details come from Vercel's Eve client and can change. If the response does not match these checks, the step stops. [Vercel Authentication](https://vercel.com/docs/deployment-protection/methods-to-protect-deployments/vercel-authentication), [Vercel Eve challenge detection](https://github.com/vercel/eve/blob/main/packages/eve/src/services/dev-client/vercel-auth-error.ts)
- The Vercel API response for both URLs (the check requires the same READY deployment ID and the expected project).

If a step fails on the first run, report its log lines. The challenge check logs only the URL label and HTTP status or a fixed error.

## `AUTH_TRUSTED_PROXY=vercel` (Implemented, v0.0.7)

The hosted check passed on 2026-12-02 for deployment `<vercel-deployment-id>` at commit `e5d569ee5920a510166509a97ea0b4fd5c332f31`. Two synthetic sign-ins with different forged `X-Forwarded-For` values both returned `401`. Both requests increased the rate-limit counter for the actual client. Its count increased from 0 to 2. The counters for the forged values and the shared fallback counter did not change.

The retained probe output records these results. The verifier confirmed that the stable origin still pointed to the tested deployment. This result applies only to that deployment. The GitHub Actions run records the deployment and its automated smoke checks. Deploy development run `<github-actions-run-id>`

Set `AUTH_TRUSTED_PROXY=vercel` on Vercel. Leave `TRUSTED_PROXY_HOPS` unset or set it to `0`. The app requires one IP address in the `X-Forwarded-For` header that Vercel sets. Vercel also supplies the forwarded host and protocol. Set `BETTER_AUTH_URL` to the stable HTTPS origin for browser authentication, cookies, and the sign-in redirect. [Vercel request headers](https://vercel.com/docs/headers/request-headers)

Do this check after the first deployment:

1. Find the public IP address of your computer, as the internet sees it (for example in the settings of your router, or on a page of your network provider). Better Auth writes an IPv4 address as it is (an IPv4-mapped IPv6 address `::ffff:a.b.c.d` becomes `a.b.c.d`). It writes an IPv6 address in the full form, with all 8 groups of 4 hexadecimal digits, and keeps only the first 64 bits (the /64 network). For example, `2001:db8:1:2:aaaa::1` becomes `2001:0db8:0001:0002:0000:0000:0000:0000`.
2. In the Neon console, open the **SQL Editor** for the branch `development` and the database `devws_dev`. Run this query and keep the result ("before"):

   ```sql
   SELECT key, count, to_timestamp("lastRequest" / 1000.0) AS last_request
   FROM "RateLimit" WHERE key LIKE '%|/sign-in/email' ORDER BY "lastRequest" DESC;
   ```

3. Send two failed sign-ins with different test `X-Forwarded-For` values. Replace `<DEVELOPMENT_ORIGIN>` with the stable origin. Run the block in Bash. Enter the bypass secret when prompted. The block keeps the header in a temporary file with mode 600 and removes it when it exits. Do steps 3 and 4 within 60 seconds (the rate-limit window).

   ```bash
   (
     set +x
     set -e
     umask 077
     bypass_headers="$(mktemp)"
     trap 'rm -f -- "$bypass_headers"' EXIT
     trap 'exit 1' HUP INT TERM
     unset BYPASS
     IFS= read -rsp 'Vercel bypass secret: ' BYPASS
     printf '\n'
     printf 'x-vercel-protection-bypass: %s\n' "$BYPASS" > "$bypass_headers"
     unset BYPASS
     for ip in 203.0.113.10 198.51.100.20; do
       curl -sS -o /dev/null -w '%{http_code}\n' -X POST "<DEVELOPMENT_ORIGIN>/api/auth/sign-in/email" \
         -H @"$bypass_headers" -H "Origin: <DEVELOPMENT_ORIGIN>" \
         -H "Content-Type: application/json" -H "X-Forwarded-For: $ip" \
         --data '{"email":"proxy-check@example.com","password":"not-a-real-password-0001"}'
     done
   )
   ```

   Expected result: `401` two times. (`429` means that the limit of 5 sign-ins in 60 seconds for your IP address is used. Wait 60 seconds and start again at step 2.)

4. Run the query of step 2 again ("after"). Compare the two results. Other sign-ins in the same time can add or change rows. Thus look only for these items:
   - **Pass:** the row with the key `<your IP address or /64 network>|/sign-in/email` has a `count` that is 2 more than before, or the row is new with `count` 2. (When the old row was older than 60 seconds, the window starts again and the count is 2.)
   - **Fail:** a row with the key `203.0.113.10|/sign-in/email` or `198.51.100.20|/sign-in/email` has a `last_request` from the time of step 3. Vercel then sent the false value.
   - **Fail:** the row `no-trusted-ip|/sign-in/email` has a new `last_request` from the time of step 3, and your row did not change. Vercel then did not send one valid IP address.
   - When your computer uses IPv4 and IPv6, the key can contain the other address family. Then the pass row is the row that changed by 2 at the time of step 3.
5. If the result is "Fail", set `AUTH_TRUSTED_PROXY` to `none` on Vercel, deploy again (workflow `Deploy development`, **Run workflow**), and report the result.

Record the result with the deployment ID and commit SHA.

## Secrets and variables (Implemented, v0.0.7)

Names only. Never put values in the repository, in an issue or in a chat.

### GitHub repository secrets and variable

Add them in **Settings → Secrets and variables → Actions**: the secrets on the tab **Secrets** (section **Repository secrets**), the variable on the tab **Variables** (section **Repository variables**).

| Name                              | Type     | Value (description)                                                                                                                     |
| --------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `NEON_DEVELOPMENT_DIRECT_URL`     | Secret   | Direct (not pooled) URL of the Neon branch `development`, database `devws_dev`. The same value as `DIRECT_URL` in your `apps/web/.env`. |
| `VERCEL_TOKEN`                    | Secret   | A Vercel access token of your account, scope: the development project in your Hobby team, with an expiration date.                      |
| `VERCEL_ORG_ID`                   | Secret   | The ID of the Vercel team that owns the project (`team_...`).                                                                           |
| `VERCEL_PROJECT_ID`               | Secret   | The ID of the Vercel project `devws-development` (`prj_...`).                                                                           |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Secret   | A Protection Bypass for Automation secret of the Vercel project.                                                                        |
| `DEVELOPMENT_ORIGIN`              | Variable | The stable origin, for example `https://<vercel-app-hostname>`. No path, no `/` at the end.                                             |

Store `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` as secrets so GitHub masks the exact values in public logs. The Vercel CLI can print team slugs and user names in URLs and messages. The workflow hides the CLI output. Refer to "Logs".

### Vercel project `devws-development`, environment Production

Vercel has two types of environment variables. The current Vercel documentation (https://vercel.com/docs/environment-variables/sensitive-environment-variables, checked 2026-12-01) calls them **Config** (readable after saving) and **Secret** (write-only after saving). Older dashboards and documents call a Secret a **Sensitive** environment variable (the **Sensitive** toggle). The CLI flag is `--sensitive`. In this document, "Secret" means a Vercel Secret (Sensitive) variable.

| Name                    | Type (Sensitive) | Value                                                                                                          |
| ----------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | Secret (on)      | Pooled URL (host with `-pooler`) of the Neon branch `development`, database `devws_dev`, `sslmode=verify-full` |
| `BETTER_AUTH_SECRET`    | Secret (on)      | A new random value with at least 32 characters. Do not use the value of your local `apps/web/.env`.            |
| `BETTER_AUTH_URL`       | Config (off)     | The same value as `DEVELOPMENT_ORIGIN`                                                                         |
| `SIGNUP_ALLOWED_EMAILS` | Secret (on)      | Your email address (comma-separated list)                                                                      |
| `AUTH_TRUSTED_PROXY`    | Config (off)     | `vercel` (refer to "`AUTH_TRUSTED_PROXY=vercel`")                                                              |
| `TRUSTED_PROXY_HOPS`    | Config (off)     | Unset (default `0`)                                                                                            |

Do not set `DIRECT_URL`, `TEST_DATABASE_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`, `BETTER_AUTH_SECRETS` or `BETTER_AUTH_TELEMETRY_ENDPOINT` on Vercel. Do not add variables to the Preview or Development environments of the Vercel project.

`vercel pull` writes the Production variables to `.vercel/.env.production.local` on the runner (https://vercel.com/docs/cli/pull). The file contains the Config values. It can also contain an entry for each Secret variable with a placeholder value, not the real value: Vercel does not give the value of a Secret variable to the CLI, and for `vercel env pull` the documentation says "the CLI writes a placeholder" (https://vercel.com/docs/cli/env). The `vercel pull` page does not describe this case, so the file is not "Config values only". The build does not use these values: the app reads `DATABASE_URL` and the authentication variables only at runtime, and Vercel gives the real values to the deployment at runtime. The workflow deletes the directory at the end.

### GitHub connections in production (Implemented, G1)

Production GitHub connections stay off. Keep the development App, database and settings separate. Do not copy development credentials to production. The production check stops the release before migration if it finds any of these names in the workflow environment, pulled production settings or production variable metadata. Empty values and hidden Secrets also stop the release.

- `GITHUB_PILOT_BINDING`, `GITHUB_PILOT_PRIVATE_KEY`
- `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET`
- `GITHUB_WEBHOOK_SECRET`

A production App requires separate approval and a change to this check. See the [server settings](github-repository-pilot.md#server-configuration-for-saved-connections-implemented-g1) and [database rollback procedure](database.md#github-project-connections-implemented-g1).

### Personal GitHub connections (Implemented, G2)

Use the [development App guide](github-app-development.md) only in the separate development project. Do not copy the pilot key. The server also disables the App when `DEVWS_DEPLOYMENT=production`.

### Stripe billing configuration (Implemented in the repository, v1.0)

The billing configuration is optional. Set all three variables to enable test-mode billing. Keep the actual values outside Git.

| Name                    | Type   | Placeholder           |
| ----------------------- | ------ | --------------------- |
| `STRIPE_SECRET_KEY`     | Secret | `sk_test_PLACEHOLDER` |
| `STRIPE_WEBHOOK_SECRET` | Secret | `whsec_PLACEHOLDER`   |
| `STRIPE_PRO_PRICE_ID`   | Config | `price_PLACEHOLDER`   |

The production configuration check rejects visible values that start with `sk_live_`, `rk_live_` or `pk_live_`. Vercel does not return Secret values to that check, so it cannot tell a live key from a test key before migrations run. Production billing is not enabled in v1.0: the production release stops before migration while `STRIPE_SECRET_KEY` or `STRIPE_WEBHOOK_SECRET` exists in the Vercel production settings. Set the Stripe variables only on the development (test) project. The server also checks the actual Secret values when it starts. An unset or empty variable disables billing.

The app pins billing requests to Stripe API version `2025-12-15.clover`. Use the same version for webhook snapshot payloads.

<a name="stripe-test-mode-setup-planned-owner"></a>

#### Stripe test-mode setup (Implemented)

On 2026-12-18, the owner completed the Stripe test-mode setup on development. The development Vercel project has `STRIPE_SECRET_KEY` (a key with the `sk_test_` prefix) and `STRIPE_WEBHOOK_SECRET`. The webhook endpoint is configured for the three event types in step 4. An unsigned request to `/api/stripe/webhook` returned HTTP 400.

After the owner merges and deploys a verified build, use a Stripe sandbox or test-mode account for the approved test deployment.

1. Create a Pro product with a recurring price in the test catalog. Save the Price ID for `STRIPE_PRO_PRICE_ID`. [Stripe product and price setup](https://docs.stripe.com/products-prices/manage-prices)
2. Obtain a server-side test secret key for `STRIPE_SECRET_KEY`. The app accepts keys with the `sk_test_` or `rk_test_` prefix. A restricted key must permit the customer, Checkout, billing portal, and subscription operations that the app uses. [Stripe API keys](https://docs.stripe.com/keys)
3. Configure the test-mode [customer portal](https://docs.stripe.com/customer-management/configure-portal) so the test customer can manage and cancel the subscription. Use the same test account as the product and price.
4. In Stripe Workbench, create an event destination for the account. Select **Snapshot** and API version `2025-12-15.clover`. Select the webhook endpoint destination type and register `https://<host>/api/stripe/webhook` using the stable HTTPS host of the test deployment. Select only these three events.

   - `checkout.session.completed`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`

   Copy the signing secret for this endpoint to `STRIPE_WEBHOOK_SECRET`. [Stripe webhook setup](https://docs.stripe.com/webhooks)

5. Set the three environment variables in the approved environment. Save the secret key and signing secret as Vercel Secret variables. Use the real test Price ID in the Config variable. Deploy a verified build so the runtime receives the values. Leave the variables unset in environments where billing must remain disabled.

<a name="stripe-checkout-verification-planned-owner"></a>

#### Stripe Checkout verification (Implemented)

On 2026-12-22, the owner tested Stripe Checkout on hosted development (build `6381b0e`) in the Stripe sandbox only. Checkout succeeded with the 4242 test card. **Account settings** showed **Pro**, source **Stripe subscription**, status **Active**. The owner opened the customer portal and canceled the test subscription there. The owner then ended the subscription immediately in the Stripe sandbox dashboard. **Account settings** showed **Free**, status **Canceled**.

All four webhook deliveries returned HTTP 200.

- `checkout.session.completed` at 20:10:02 UTC
- `customer.subscription.updated` twice at 20:15:12 UTC
- `customer.subscription.deleted` at 20:16:59 UTC

The owner did not test a duplicate delivery on hosted development. The [integration test](../apps/web/tests/integration/stripe-webhook.test.ts) checks that two deliveries of the same Checkout event produce one Pro grant and one audit event. Production billing remains disabled.

To repeat the check, use the Stripe sandbox.

1. Sign in to development with a permitted test account.
2. Open **Account settings**.
3. Complete Checkout with the 4242 test card.
4. Verify that the signed webhook delivery returns HTTP 200.
5. Refresh **Account settings** to check the saved plan.
6. Open **Manage billing**.
7. Cancel the test subscription.
8. After Stripe sends the subscription event, check the saved subscription status and the effective plan.

A duplicate delivery must cause no second grant or audit event. The Checkout return page only shows a notice. The signed webhook controls changes to Stripe grants.

#### Vercel Deployment Protection for Stripe webhooks (Planned, owner)

Stripe must be able to send a POST to the webhook without a Vercel browser session. An already-public HTTPS host needs no protection bypass. The development deploy workflow expects Standard Protection. If the owner selects a protected test host, Stripe needs approved access to that host.

Vercel's OPTIONS Allowlist applies only to preflight requests. Its Deployment Protection Exceptions apply to entire domains. Preserve the existing deployment protection scope. The owner must approve the following procedure for a protected test host.

1. In the Vercel project, open **Settings → Deployment Protection → Protection Bypass for Automation**.
2. Create a separate secret for the Stripe test webhook. Register the URL `https://<host>/api/stripe/webhook?x-vercel-protection-bypass=<BYPASS_SECRET>` in the private Stripe event destination settings. Replace the placeholder there only. Keep the secret separate from the deployment workflow bypass secret.
3. Send a test event from Stripe. Check that the signed POST reaches the app and returns `200`. The app still verifies the Stripe signature for each request. Revoke the dedicated bypass secret when the endpoint is no longer needed, or rotate it and update the endpoint if it is exposed.

An automation bypass secret grants access through Deployment Protection across the project and can bypass some Vercel system and bot protections. Treat the full webhook URL with that query parameter as a secret. Keep it out of Git, logs, screenshots and review text. [Vercel bypass options](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection), [Protection Bypass for Automation](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation)

#### Plan grant coexistence (Implemented in the repository, v1.0)

The effective plan is Pro while at least one active Pro grant exists from either `STRIPE` or `ADMIN_GRANT`. An active or trialing subscription for the configured price gets an open `STRIPE` grant. Other statuses and subscription deletions revoke only `STRIPE` grants. Existing admin grants keep their dates and revocation state. The webhook and admin writes share the per-user advisory lock. Each automatic grant or revocation has a plan audit event with the reserved `STRIPE_SYSTEM_ACTOR_ID` (`00000000-0000-4000-8000-000000000000`). Refer to [database grant rules](database.md#platform-roles-and-plans-implemented-v09-slice-1) and [Stripe security controls](security.md#stripe-test-mode-billing-implemented-in-the-repository-v10).

## Migration policy (Implemented, v0.0.7)

### Expand and contract

The deploy workflow applies the migrations first. Then it deploys the new app version. Between these two steps, the **old** app version runs with the **new** schema. If a deployment fails after the migration, the old version continues to run with the new schema. Thus:

- Each migration must be compatible with the app version that runs now (expand).
- Remove or change an object only in a later release, after no deployed version uses it (contract).
- Example: to rename a column, (1) add the new column and write to both, (2) copy the data and read the new column, (3) in a later release, drop the old column.
- Migrations are forward-only. Do not change a migration after it is applied. Make a new migration.

### Onboarding upgrade (Implemented, v0.8)

The migration `20261217150000_onboarding_timer_evidence` backfills `CompletedTimerSession`. It locks `CompletedTimerSession` and `ProjectTimerRequest` until the transaction ends. For large installations, run the upgrade when database activity is low.

### Work project sharing upgrade (Implemented in the repository)

Schedule `20261222210000_shared_work_project` when database activity is low. PostgreSQL scans `WorkspaceMember` to validate the `CHECK` constraint under an `ACCESS EXCLUSIVE` lock. The lock blocks reads and writes until commit. The 2 s `lock_timeout` limits only the wait for the lock. Allow time for the scan.

After a rollback, the previous app can turn off status sharing even if the member also shared a project. The app updates only `shareWorkStatus`. The [database trigger](database.md#work-project-sharing-implemented-in-the-repository) clears `shareWorkProject` in the same update.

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
| `--base <ref>` | CI, PRs and pushes to `main`           | A migration directory absent from the PR merge base or the previous tip of `main`                                                            | A file of a migration in the base commit was changed, deleted or added (also `migration_lock.toml`).                                                                     |

- In base mode, the check stops if Git returns a migration path that is not valid UTF-8. Check the paths in both commits.
- The database mode compares with the real state of the database. Thus a failed deployment, a skipped deployment or two quick pushes do not hide a migration.
- First deployment: when `_prisma_migrations` does not exist, all migrations are new. The existing migrations pass the check.
- The database mode only reads. It sets `default_transaction_read_only = on` for its session.
- Prisma stores the SHA-256 (hex) of `migration.sql` in `_prisma_migrations.checksum`. The script was compared with the test database (read-only): all checksums are equal.
- The check reports migration names and rule names. For an unexpected error, it shows the fixed message `Migration compatibility check stopped.`

## Preview database policy (Planned)

- v0.0 has no preview deployments.
- When the project adds preview deployments (for example for pull requests), each preview gets its own Neon branch from `development`. The deployment applies the migrations of the pull request to that branch only.
- A preview never connects to a shared database that has a different schema.
- The Neon Free plan permits 10 branches for each project (https://neon.com/docs/introduction/plans). The `development`, `test` and default branches use 3. Delete a preview branch when the pull request closes.

## Production (Implemented in the repository, v0.8)

The production workflow uses a separate Vercel Hobby project and a separate Neon Free project. The default branch of the Neon project holds `devws_prod`. The public origin uses app authentication. The owner controls who can register through `SIGNUP_ALLOWED_EMAILS`. Vercel Hobby permits personal, non-commercial use only. Upgrade to Vercel Pro before you offer paid subscriptions. [Vercel Hobby plan](https://vercel.com/docs/plans/hobby)

Production runs [v1.0.0](roadmap.md#v100-release-and-production-deployment-implemented). Steps 1 to 4 describe the procedure for a new installation. See the [open owner checks](roadmap.md#open-owner-checks-planned-owner) for the current installation.

<a name="1-create-the-production-database-and-roles-planned-owner"></a>

### 1. Create the production database and roles (Implemented procedure)

1. Create a Neon Free project with PostgreSQL 17 in the region you will use for production. Select the default branch. Keep the existing development and test databases in their current project.
2. In **Connect**, select the default branch and its initial database. Turn off connection pooling. Open `psql` as the Neon project owner. Use a private terminal. Use SQL to create the three logins. Neon gives roles created in the Console elevated privileges. [Neon role management](https://neon.com/docs/manage/roles)

   ```sql
   CREATE ROLE devws_prod_migrate LOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
   CREATE ROLE devws_app_runtime LOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
   CREATE ROLE devws_prod_backup LOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
   GRANT devws_prod_migrate TO CURRENT_USER WITH SET TRUE;
   CREATE DATABASE devws_prod OWNER devws_prod_migrate;
   ```

3. Use a different strong password for each role. Store the passwords in your password manager. Use these `psql` commands to set them at the password prompts.

   ```text
   \password devws_prod_migrate
   \password devws_app_runtime
   \password devws_prod_backup
   ```

4. Connect to `devws_prod` as the project owner. Run these statements in the new database. The migration role owns the schema and the objects that the migrations create. After each migration run, the deploy workflow applies the app grants for the runtime role and read grants for the backup role. On a writable primary, the backup login can change its transaction default. The grants prevent writes to app tables and sequences. PostgreSQL built-in privileges still apply, including large-object creation on a writable primary. The archive and manifest use an explicit read-only snapshot.

   ```sql
   ALTER ROLE devws_prod_backup IN DATABASE devws_prod SET default_transaction_read_only = on;
   SET ROLE devws_prod_migrate;
   REVOKE ALL ON DATABASE devws_prod FROM PUBLIC;
   GRANT CONNECT ON DATABASE devws_prod TO devws_app_runtime, devws_prod_backup;
   REVOKE ALL ON SCHEMA public FROM PUBLIC;
   GRANT USAGE ON SCHEMA public TO devws_app_runtime, devws_prod_backup;
   ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON ROUTINES FROM PUBLIC;
   RESET ROLE;
   ```

5. Record the direct hostname of the approved Neon endpoint in `PRODUCTION_DB_ENDPOINT`. Use the hostname from the Neon branch settings. Keep the default-branch endpoint and database name in all three URLs. Use the pooled host for `devws_app_runtime`. Use the direct host for `devws_prod_migrate` and `devws_prod_backup`. Add `sslmode=verify-full` to each URL. URL-encode password characters if necessary. Keep each URL in your password manager until you add it to its destination.

   ```text
   postgresql://<ROLE>:<URL_ENCODED_PASSWORD>@<NEON_HOST>/devws_prod?sslmode=verify-full
   ```

### 2. Create the production Vercel project (Implemented procedure)

1. Run `vercel project create devws-production --scope <HOBBY_TEAM_SLUG>` on your computer. Leave the project disconnected from Git. Set **Root Directory** to `apps/web` and allow the build to include files outside the root directory. Select **Next.js** and the Node.js version from `.nvmrc`. Use the install command in `apps/web/vercel.json`.
2. Choose a stable HTTPS production domain. Use the assigned production domain or attach your own domain. In **Deployment Protection**, use **Vercel Authentication** with **Standard Protection** for generated deployment URLs. The stable production domain is public on Hobby. [Vercel Deployment Protection](https://vercel.com/docs/deployment-protection)
3. Add these variables to the project's **Production** environment. Keep the migration and backup URLs in GitHub only. Generate `BETTER_AUTH_SECRET` with `openssl rand -hex 32`. Keep a secure copy of the value. Remove `DIRECT_URL`, `TEST_DATABASE_URL`, `ALLOW_OPEN_REGISTRATION`, `MAIL_TRANSPORT`, `EMAIL_CAPTURE_DIR`, and Better Auth override variables if present.

   | Name                     | Type   | Value                                                                                                   |
   | ------------------------ | ------ | ------------------------------------------------------------------------------------------------------- |
   | `DATABASE_URL`           | Secret | Pooled URL for `devws_app_runtime`.                                                                     |
   | `BETTER_AUTH_SECRET`     | Secret | New production authentication secret.                                                                   |
   | `SIGNUP_ALLOWED_EMAILS`  | Secret | Comma-separated email addresses of the users who can register. Start with one address that you control. |
   | `BETTER_AUTH_URL`        | Config | The stable HTTPS origin with no path or trailing slash.                                                 |
   | `PRODUCTION_DB_ENDPOINT` | Config | The direct hostname of the approved Neon endpoint.                                                      |
   | `DEVWS_DEPLOYMENT`       | Config | `production`                                                                                            |
   | `AUTH_TRUSTED_PROXY`     | Config | `vercel`                                                                                                |
   | `TRUSTED_PROXY_HOPS`     | Config | `0` or unset.                                                                                           |

4. In **Protection Bypass for Automation**, create a secret for the production release workflow. Record the team and project IDs from Vercel. Create a Vercel access token with the narrowest available scope that includes the production project. Set an expiration date. Keep the token and IDs private.

#### Authentication mail configuration (Implemented in the repository, v0.8)

Set the authentication mail variables on the Vercel **Production** target before the first deployment workflow. Keep the values outside the repository. The configuration check reads the Config variables and checks the scope and type of the Secret. Startup checks the sender and API key format.

| Name                           | Type   |
| ------------------------------ | ------ |
| `EMAIL_VERIFICATION_TRANSPORT` | Config |
| `EMAIL_VERIFICATION_FROM`      | Config |
| `RESEND_API_KEY`               | Secret |

Set `EMAIL_VERIFICATION_TRANSPORT=resend`. Use a sender address on a domain that Resend has verified. Set `RESEND_API_KEY` as a Production Secret. Remove `MAIL_TRANSPORT` and `EMAIL_CAPTURE_DIR` before deployment.

The migration `20261217120000_require_verified_email` marks all users present at migration time as verified so they can sign in. Avoid registration on the prior build between this migration and promotion. The migration gives an existing runtime role `SELECT`, `INSERT` and `DELETE` on `Verification`. It also permits updates to `Account.password` and `Account.updatedAt`. The grant step applies and checks these permissions before the app starts.

<a name="3-set-up-github-environments-and-the-backup-key-planned-owner"></a>

### 3. Set up GitHub environments and the backup key (Implemented procedure)

1. In **Settings → Environments**, configure `production` as shown in [Production hotfixes](#production-hotfixes-implemented). [GitHub environment protection rules](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)
2. Add these values to the `production` environment. Set `PRODUCTION_ENABLED` last. GitHub can create an empty environment when a job first refers to it. The workflow requires this marker and the other inputs before it connects to Neon.

   | Name                              | Location             | Value                                           |
   | --------------------------------- | -------------------- | ----------------------------------------------- |
   | `NEON_PRODUCTION_DIRECT_URL`      | Environment secret   | Direct URL for `devws_prod_migrate`.            |
   | `VERCEL_PRODUCTION_BYPASS_SECRET` | Environment secret   | Vercel Protection Bypass for Automation secret. |
   | `VERCEL_PRODUCTION_TOKEN`         | Environment secret   | Production Vercel access token.                 |
   | `VERCEL_PRODUCTION_ORG_ID`        | Environment secret   | Production Vercel team ID.                      |
   | `VERCEL_PRODUCTION_PROJECT_ID`    | Environment secret   | Production Vercel project ID.                   |
   | `PRODUCTION_ORIGIN`               | Environment variable | Same origin as `BETTER_AUTH_URL`.               |
   | `PRODUCTION_ENABLED`              | Environment variable | `true` after setup.                             |

3. Set the repository Actions secret `PRODUCTION_DB_ENDPOINT` to the direct hostname that you recorded from Neon. The deployment and backup workflows use this variable. Set the same hostname in Vercel Production.

4. On a private computer, install age 1.3.0 or later. Generate a post-quantum key pair (recommended). The second command shows the public recipient.

   ```sh
   umask 077
   age-keygen -pq -o /path/to/offline/production-backup.agekey
   age-keygen -y /path/to/offline/production-backup.agekey
   ```

5. Keep the identity file offline. Keep a second offline copy in a separate secure location. Never upload the identity to GitHub. Keep each previous identity until you no longer need its backups.
6. Set the repository Actions variable `PRODUCTION_BACKUP_RECIPIENT` to the public `age1pq1…` recipient. Copy the full line without spaces or a line break. You can continue to use an existing X25519 recipient (`age1…`).
7. Create `production-backup`. Set its deployment branch rule to `main` only. Keep automatic approval available for the daily schedule. Add the environment secret `NEON_PRODUCTION_BACKUP_URL` with the direct URL for `devws_prod_backup`. Set the environment variable `PRODUCTION_BACKUPS_ENABLED` to `true` after setup. Keep the production credentials in their GitHub environments.

### Production hotfixes (Implemented)

During the redesign, only `release/v1.0` can deploy to production. Check these GitHub settings before each release.

| Setting                                      | Required value                                                                                     |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `production` deployment branches and tags    | Only the branch `release/v1.0`. No tags.                                                           |
| Required reviewer                            | Repository owner. Disable administrator bypass.                                                    |
| Production deployment credentials            | Only in the `production` environment.                                                              |
| Active ruleset for `refs/heads/release/v1.0` | No bypass, direct push, force push or deletion. Require linear history and resolved conversations. |
| Pull requests                                | Require an up-to-date branch and squash merge only.                                                |
| Required checks                              | `Verify`, `Compose smoke` and the commit status `independent-review`.                              |

1. Create a hotfix branch from the latest `release/v1.0`. Open a PR into `release/v1.0`. Never merge `main` into `release/v1.0`.
2. Get approval from an independent reviewer for the exact PR head. Compare the full reviewed SHA with the current PR head SHA. After each change, get a new review. Before the merge, the owner sets the status on the approved head. Replace the placeholders with the repository owner, repository name and full reviewed head SHA.

   ```sh
   gh api --method POST 'repos/<owner>/<repo>/statuses/<reviewed-head-sha>' -f context=independent-review -f state=success
   ```

3. Check all three results. Squash merge the PR. Never write the status again after the merge. Wait for successful push CI with `Verify` on the new release tip.
4. The owner selects **Deploy production → Run workflow** on `release/v1.0`. Enter the full lowercase squash commit SHA in `commit_sha`. Check the run SHA before you approve the `production` job.
5. Apply the fix to `main` in a separate PR. Copy each migration directory with the same name and the same bytes. Get a new review and CI results.

The guard requires one associated PR into the release branch. Its merge SHA must match the run. The latest `independent-review` on the PR head must show success before the merge. Both Git trees must match. The guard refuses incomplete results or more than one page of PRs or statuses. Before promotion, Vercel must report the run SHA for the candidate. The CLI itself sends the SHA that Vercel reports, so this check detects a wrong checkout but cannot prove the origin of the built files.

If the guard refuses the deployment, correct the cause before you start a new deployment.

- If GitHub lists the merged PR and one open PR, close the open PR.
- If push CI failed, run that CI run again. Wait for `Verify` to succeed.
- If the status is late or missing, or the Git trees differ, open a new small hotfix PR. Get a new independent review. Repeat the procedure from step 2.

The deployed baseline `91848d1` has no qualifying PR. The guard refuses it. Use Vercel **Instant Rollback** for recovery.

#### Release of `main` (Planned)

1. Get explicit release approval from the owner.
2. Update `deploy-production.yml`, `deploy-guard.ts`, their tests, this procedure, `docs/security.md` and `docs/roadmap.md`. Review and merge the changes.
3. Apply the release branch rules in the table above to `main`. Require `Verify`, `Compose smoke` and `independent-review` in the ruleset for that branch.
4. Change the branch rule for the `production` environment to `main`. Keep owner approval and disable administrator bypass.

### 4. Deploy and invite the first user (Implemented procedure)

1. Complete the review, merge and CI checks in [Production hotfixes](#production-hotfixes-implemented).
2. Complete the [authentication mail setup](#authentication-mail-configuration-implemented-in-the-repository-v08) for the production project.
3. Open **Actions → Deploy production → Run workflow**. Follow the dispatch and approval steps in [Production hotfixes](#production-hotfixes-implemented). The workflow checks the current tip and its push CI result. It checks Vercel configuration and migration compatibility. It applies the migrations and database grants. It stages a protected deployment. It uses the bypass header to check health, readiness, the sign-in page and the unauthenticated workspace response before promotion. It waits for Vercel to report the final promotion result for that deployment. It then checks the stable assignment and repeats the smoke checks on the public domain. If a public smoke check fails, the workflow can restore the previous assignment while the candidate owns the stable domain. If the result or assignment is uncertain, the owner must check the promotion and stable assignment in Vercel before a retry.
4. In the Vercel dashboard, confirm that the stable domain serves the expected deployment. Open `/api/v1/ready` and `/sign-in` at the production origin. Check that the generated deployment URL requires Vercel Authentication. Use a private database session with the runtime URL to confirm `SELECT current_user, current_database();` returns `devws_app_runtime` and `devws_prod`. Check that the role can read `"Workspace"` and that it cannot read `"_prisma_migrations"`.
5. Run the backup and restore test below before you add production data.
6. Send the production `/sign-up` URL privately to the person whose email address is on the allowlist. Ask the user to register, open the verification link and set a password. Check that the user can sign in and see the **Personal** workspace. With an approved test account, request a reset from **Forgot password?**. Check that the link works one time and that the old session no longer has access. To add or remove addresses, change `SIGNUP_ALLOWED_EMAILS` in Vercel and run **Deploy production** again. Removal prevents new registration with the address. It does not revoke an existing account.

7. After the owner registers, run the [platform admin bootstrap](#platform-admin-bootstrap-implemented-v09-slice-1) from a local checkout. Sign in as the owner and open `/admin`. Check that a user with the default role gets the same 404 page as for an unknown URL.

<a name="platform-admin-bootstrap-implemented-v09-slice-1"></a>

#### Platform admin bootstrap (Implemented in the repository, v0.9 slice 1)

On 2026-12-18, run `50320802644` deployed commit `c9805e5` from `main` to production for the first time. The owner received the verification email and completed registration. After the platform admin bootstrap, the owner confirmed platform `ADMIN` access at `/admin`.

1. Apply both platform roles and plans migrations before you use the command. Use a private Bash terminal at the root of a local checkout. The command refuses to run in CI, on Vercel, or with a runtime or standalone marker.
2. Set `ADMIN_ROLE_DATABASE_URL` to the direct `devws_prod_migrate` connection URL from your password manager. Use the production hostname and `sslmode=verify-full`. Do not put the URL in the command line or in the repository.
3. Independently confirm the hostname and database in the approved production setup. Set `ADMIN_ROLE_CONFIRM_TARGET` to `<direct-host>:5432/devws_prod`. Use the lowercase direct host and actual port. For an IPv6 host, use brackets.
4. Enter the owner's registered address at the prompt. The terminal keeps the input private. The dry run prints the user ID. Check that it is the intended account.

   ```sh
   read -r -s -p 'Owner email: ' owner_email
   printf '\n'
   printf '%s\n' "$owner_email" | pnpm --filter web admin:role -- --role ADMIN
   ```

5. Run the script with `--apply`. The output gives the user ID and the new audit event ID if the role changed. Use `--role USER` with the same procedure to remove platform admin access.

   ```sh
   printf '%s\n' "$owner_email" | pnpm --filter web admin:role -- --role ADMIN --apply
   ```

6. Unset the two environment variables and the email variable when you finish.

### 5. Check the encrypted backup and restore (Implemented in the repository, v0.8)

The backup workflow and CI use age v1.4.0. The installer checks the SHA-256 digest of the official Linux amd64 archive before extraction. The workflow accepts one native post-quantum or X25519 recipient. A post-quantum identity requires age 1.3.0 or later. The restore script checks the local version before it starts PostgreSQL.

<a name="verify-the-production-backup-planned-owner"></a>

#### Verify the production backup (Implemented)

The manual backup succeeded before the v1.0.0 deployment. Scheduled production backups succeeded each day from 2026-12-19 through 2026-12-22.

On 2026-12-22, the owner verified scheduled run `51034997277` (created `2026-12-22T10:32:27Z`, workflow head `6381b0e`). The owner used `.github/scripts/test-production-restore.sh` to restore the backup in an isolated database on a trusted local computer with PostgreSQL 18.7 and age 1.4.0. The script reported `Restore test passed. Table counts and migration checksums match.`

Repeat the [restore test every three months](maintenance.md#backup-and-restore-checks-implemented-v10-preparation-slice-1).

1. In **Actions → Backup production**, choose **Run workflow** on `main`. Check that the run succeeds and that the artifact contains only `database.dump.age` and `manifest.json.age`. The workflow runs daily at 03:23 UTC and retains artifacts for seven days. The two files come from the same read-only PostgreSQL snapshot. The workflow streams the dump into age. The manifest contains table row counts and migration checksums. Anyone with read access to this public repository can download the ciphertext. Keep the age identity offline and out of GitHub. [GitHub artifact access](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)
2. Download and extract the artifact from that run on a trusted local computer. Install PostgreSQL 17 or later server and client tools, `age`, Node.js and the project dependencies. Put `initdb`, `pg_ctl`, `createdb` and `pg_restore` on `PATH`. Use a checkout with the migrations from the backup date or later. Run the script as an unprivileged user from the repository root.

   ```sh
   pnpm install --frozen-lockfile
   .github/scripts/test-production-restore.sh /path/to/extracted-backup /path/to/offline/production-backup.agekey
   ```

3. Check for `Restore test passed. Table counts and migration checksums match.` The script starts a disposable local PostgreSQL cluster on a private Unix socket. It compares all table counts and the migration ledger to the encrypted manifest. It also checks the applied migration names and checksums against the checkout. The script removes the local cluster at exit. Keep the identity file offline after the test. The dump covers the app schema and its data. It does not contain role passwords, PostgreSQL grants, or Vercel configuration. Keep those recovery inputs separately.
4. Check the **Backup production** run history regularly. GitHub can delay scheduled jobs. It disables schedules in an inactive public repository after 60 days. Enable the workflow again if GitHub disables it. Run a manual backup and restore test after a database upgrade or key change. Keep an offline copy of a known-good encrypted artifact for recovery after GitHub removes it. [GitHub schedule limits](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
5. Use the Neon Free restore window as a second recovery layer. Verify in Neon that the project's restore history is set to the available maximum of six hours. Use a scratch branch to inspect a restore point before you change the default branch. [Neon Free restore window](https://neon.com/faqs)

### 6. Roll back production (Planned, owner)

Before you change the production domain assignment or promote a deployment manually, wait for **Deploy production** to stop. If you cancel the workflow, wait for the run to end. Cancellation does not reverse applied migrations or grants. A deployment or promotion request can still finish in Vercel after cancellation. Check the migration ledger and the Vercel domain assignment. Wait for pending Vercel operations to finish before you make the change.

1. Check the failed workflow step, the migration ledger and the Vercel deployment that serves the stable domain. If the migration succeeded and the previous app still works with the expanded schema, keep the schema. If the ledger has an unfinished migration, stop and inspect the failed migration in the private database session before you retry.
2. For an application rollback, use **Instant Rollback** in the production Vercel project. Hobby permits rollback to the previous production deployment. Check the serving deployment, `/api/v1/health`, `/api/v1/ready` and sign-in after the rollback. Promote a verified deployment to resume automatic domain assignment. Then run **Deploy production** again. [Vercel Instant Rollback](https://vercel.com/docs/instant-rollback)
3. For data loss, identify the restore point and test the data in a scratch branch or a local cluster. A database restore removes writes after the restore point. Stop production writes before you start database recovery. Use the Neon history for recent data loss. For older loss, use the database setup steps above to create a fresh database and the three roles. In the fresh database only, restore the verified dump as `devws_prod_migrate` with `pg_restore --clean --if-exists --no-owner --no-acl --single-transaction`. Verify the migration ledger. Update the approved endpoint in GitHub and Vercel. Update the three URLs and follow the deploy procedure to apply the grants and check the app. Keep the existing database until you verify the app and data on the replacement database.

## Rollback (Implemented, v0.0.7)

### Application

1. In the Vercel dashboard, open the project `devws-development` and click **Instant Rollback**. On the Hobby plan, you can roll back only to the previous production deployment (https://vercel.com/docs/instant-rollback).
2. The database stays at the new schema. Expand-and-contract makes sure that the previous app version works with it.
3. After a rollback, Vercel does not assign the stable domain to new production deployments. Then the step "Check that the development origin points to the new deployment" of the deploy workflow fails.
4. To end the rollback, promote a deployment: in the dashboard, click **Manage** on the production deployment tile, or run `vercel promote <deployment URL>`. Then run the deploy workflow again (**Run workflow**).

### Database

- Migrations are forward-only. To undo a migration, make a new migration that reverses it, with the normal check.
- The Neon Free plan has a restore window of up to 6 hours (https://neon.com/docs/introduction/plans). Use it only for data loss. A restore also removes the changes of the local development work, because both use `devws_dev`.

### GitHub connection migration recovery (Implemented, G1)

Keep the previous build in service. Wait for the migration process to stop. In a private session, check the target database, the failed step and the unfinished entry in `_prisma_migrations`. Compare its checksum with the migration file. Get the owner's approval before you repair data, remove an index or resolve a failure. A retry with an unresolved failure stops with `P3009`.

- If `20261223100000_github_connections` timed out, confirm that PostgreSQL rolled back the transaction. Remove the cause of the lock timeout.
- If `20261223101000_validate_github_connections` failed, keep the expansion. Identify the failed constraint and the rows that violate it. For example, a pilot fingerprint must contain 64 lowercase hexadecimal characters. Repair the invalid data with the owner. Check both the connection constraint and the connector foreign key before you retry.
- If `20261223102000_github_connector_index` failed, check the index before you resolve the failure. A cancelled `CREATE INDEX CONCURRENTLY` can leave an invalid index. A retry with that index in place fails with `42P07`.

Use this query for the index in the `public` schema. Use the installation's schema if it differs.

```sql
SELECT indisvalid, pg_get_indexdef(indexrelid)
FROM pg_index
WHERE indexrelid = to_regclass('public."ProjectGitHubRepository_connectedBy_workspaceId_projectId_idx"');
```

If the index is absent, skip the removal. If it is valid or its table or columns differ from the migration, stop for review. If the definition matches and `indisvalid` is false, run this statement outside a transaction.

```sql
DROP INDEX CONCURRENTLY public."ProjectGitHubRepository_connectedBy_workspaceId_projectId_idx";
```

1. After the repair, set `DIRECT_URL` for the verified target in a private session.
2. Replace `<failed_migration>` with the exact failed directory name. Run `pnpm --filter @devws/web exec prisma migrate resolve --rolled-back <failed_migration>`. Keep the records of successful migrations.
3. Use the normal approved deployment procedure to apply the pending migrations (`pnpm --filter @devws/web db:deploy`).
4. Check that the ledger shows all three migrations as complete. Check that both constraints have `convalidated = true` in `pg_constraint`. Check that the index query returns `indisvalid = true`.
5. Check the [runtime grants](database.md#runtime-role-upgrade-implemented-g1) before you switch builds.

### GitHub flow recovery (Implemented, G2)

Keep migration `20261223110000_github_connection_flow` on application rollback. The previous build ignores flows. It can still operate the pilot and disconnect a saved connection. Keep the G2 grants until the G2 build stops serving requests. Before you return to G2, check both tables against the G2 runtime grant list.

If the migration fails, keep the previous build. Follow the [G1 recovery procedure](#github-connection-migration-recovery-implemented-g1) for the failed transaction. Verify the checksum and rollback before you resolve the failure. Remove the cause of the lock timeout. After the approved retry, check the migration ledger, foreign keys, indexes and grants. Do not remove successful migrations.

G2 can read an underscore in a GitHub owner name. The previous build hides the name and URL of such a connection. It cannot read lists that contain such links or attachments. G2 refuses those writes. Keep the existing attachment constraint. See the [G3 rollback requirement](roadmap.md#next-phases-planned).

### Project timer recovery (Implemented, v0.1 fourth slice)

The Manual Time build can serve requests after `20261203120000_project_timers` is applied. The migration adds the timer tables and guards in one transaction. Its locks can delay writes while the migration runs. If a timer is unfinished, the guards reject manual entries and corrections that overlap its work. They also reject an archive of its project. The old build can return a generic server error for these requests. A rejected request leaves the existing data and timer state intact.

If deployment fails after the migration, inspect the failed workflow step. Check which deployment the stable URL serves. If there is a generated URL, check which deployment it serves. Use read-only checks to inspect the timer tables and guards and the finished and rolled-back status in `_prisma_migrations`. Compare the applied checksum with the committed migration. If the migration finished, the checksum matches, and the objects are present, keep the expanded schema. Fix the deployment failure, then use the normal review, Verify, and deployment procedure. If the ledger has an unfinished failure, the checksum differs, or the database objects do not match the ledger, stop and ask the owner before you take recovery action.

Before an application rollback, identify a compatible deployment by its ID and SHA. Check for unfinished timers with a read-only count of rows in `ProjectTimer` that have a project ID. When possible, have the owner decide whether to stop their timer in **Time** before rollback. Check the count again after the stable URL changes, because a timer can start during the change. Rollback keeps the expanded schema and all timer data. Running timers continue, and paused timers stay paused. The old build has no timer controls. If rollback must happen first, keep the guards in place. Follow the application recovery procedure above to restore a verified build with timer controls on the stable URL. After rollback or recovery, check the deployed SHA, deployment status, URL assignments, Vercel Authentication, and authorized health and readiness. After recovery, the owner can manage the timer in **Time**.

Keep the timer migration in each forward fix. Keep the existing timer state, saved intervals, request receipts, and completed entries. Ask the owner before any destructive recovery.

### Earnings recovery (Implemented, v0.1 sixth slice)

The Time summaries build can serve requests after the migration `20261204120000_billable_earnings`. The migration adds the billing columns, price segment table, and coverage guard in one transaction. It can delay writes while it holds locks. Entries that the old build creates remain Unreviewed. The old build can correct entries without price segments.

After an earnings build saves price segments, a rollback to the Time summaries build keeps the segments and billing choices. The old build has no earnings controls. It can read saved time. The coverage guard rejects an interval correction that would leave gaps, overlaps, or price segments outside the entry. This includes entries that keep price segments while non-billable. The old build can return a generic server error. A rejected correction leaves the entry bounds, revision, and prices intact.

If a deployment fails after the migration, identify the build that the stable URL serves. Inspect the failed workflow step. Use read-only checks to compare the applied checksum and ledger status with the committed migration. Check that the added columns, price segment table, indexes, and coverage guard are present. If the migration finished and the checks agree, keep the expanded schema. Use the normal review, Verify, and deployment procedure to restore a build with earnings support. Check the deployed SHA, URL assignments, deployment protection, health, and readiness after recovery.

If the ledger has an unfinished failure or the checksum or schema differs, stop and ask the owner before recovery. Keep the migration and coverage guard in each forward fix.

### Manual link recovery (Implemented, v0.1 eighth slice)

The Monthly Dashboard build can serve requests after the manual link migration. The migration adds link tables and a task index. It can delay task writes while it holds locks. It does not update saved records. The Monthly Dashboard build does not display the new links. An application rollback keeps the tables, saved links, and creation keys.

If deployment fails after the migration, identify the build that the stable URL serves. Inspect the failed workflow step. Use read-only checks to compare the applied checksum, ledger status, tables, foreign keys, and indexes with the committed migration. If the migration finished and the checks agree, keep the expanded schema. Use the normal review, Verify, and deployment procedure to restore a build with manual link support. Check the deployed SHA, URL assignments, deployment protection, health, and readiness after recovery.

If the ledger has an unfinished failure or the checksum or schema differs, stop and ask the owner before recovery. Keep the link tables and creation keys in each forward fix.

### Invoice preparation (Implemented, v0.6 fourth slice)

The migration `20261215140000_invoice_preparation` adds the invoice tables and their guards. The previous application can use the expanded schema. To restore the previous application, keep the migration and all invoice records. After you restore the invoice feature, read the saved invoices before you prepare more invoices. The saved source claims still apply.

<a name="definition-of-done-items-8-to-10-planned-owner"></a>

## Definition of done, items 8 to 10 (Implemented and Planned)

Use the review procedure and manual deployment for the v0.0.7 checks.

| Item | Text for v0.0.7                                                                                                                                                                                     | Check                                                                                                                                                                                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8    | GitHub Actions CI is green on `main`. Follow "Review before merge".                                                                                                                                 | After the fast-forward merge of v0.0.7, the run of `CI` for the new tip of `main` shows the job `Verify` with a green check. "Review before merge" is in this document, in `AGENTS.md` and in `README.md`.                                    |
| 9    | The development deployment is manual (`workflow_dispatch` on `main`), it is reachable only through Vercel Deployment Protection (Vercel Authentication, All Deployments), and the smoke tests pass. | The run of `Deploy development` passes. The challenge check reports Vercel Authentication for both URLs. In a private browser window, each URL shows the Vercel login.                                                                        |
| 10   | Two quick manual runs of `Deploy development`: the second run waits in the Actions log until the first run is complete.                                                                             | Click **Run workflow** two times, quickly. The log of the second run shows that it waits for the run in the concurrency group `deploy-development`. It starts after the first run is complete. Both runs deploy (both use the tip of `main`). |

The table records the original v0.0.7 criteria. The current workflow checks Standard Protection on generated URLs and app authentication on the stable origin.

### Items 8 and 9 (Planned, owner)

For item 8, check the `Verify` result on `main` after the v0.0.7 merge. For item 9, [deployment verification](#deployment-verification) records protection on both original URLs. Check the original deployment records for the private browser test.

### Item 10 (Implemented)

On 2026-12-19, both manual **Deploy development** runs succeeded at commit `aecd3d0`. All times are UTC.

- Run `50418367533` started at 00:29:16 and finished at 00:30:41.
- GitHub created run `50418370667` at 00:29:12. It waited in the `deploy-development` concurrency group until the first run finished. It started at 00:30:45 and finished at 00:32:15.

## Review before merge (Implemented, v0.0.7, procedure)

The owner and each agent follow this procedure:

1. Do the work of a milestone on its own branch (`v0.0.N-<name>`). Do not commit directly to `main`.
2. Push the branch. Open a PR against `main`. Each update to the PR starts CI for the new head.
3. An independent review of the branch happens before the merge (a person or a separate review agent that did not write the change).
4. Before the merge, the owner opens **Actions → CI** for the latest PR update. Compare the PR head SHA with `git rev-parse <branch>`. Check that the run and `Verify` succeeded for this head. Accept skipped integration, E2E and Compose jobs only for a documentation-only PR.
5. Merge with fast-forward only:

   ```sh
   git switch main
   git merge --ff-only v0.0.N-<name>
   git push origin main
   ```

   If `--ff-only` fails, rebase the branch on `main`, push it, wait for `Verify` again, and get a new review of the change.

6. Do not force-push to `main` (`git push --force` or `--force-with-lease` on `main`). Do not delete `main`.
7. After the push to `main`, wait for the full push run and `Verify` to succeed for the new tip of `main`. Then start the deployment by hand (`Deploy development`, **Run workflow**, branch `main`). The deploy guard refuses a commit without a green `Verify`.

## External actions for the owner (Planned, owner)

The development setup below is a procedure for another approved installation or a configuration change. The repository records earlier successful development deployments. The procedures above cover production deployment and the separate Stripe test on development.

Do these steps in this order. They create external resources. The agent did not do them. Values are never put in the repository. The Neon branches `development` and `test` already exist: do not change them.

### 1. GitHub repository

1. Create a repository on GitHub. Name: `developer-workspace`. Owner: your personal account. Do not add a README, a license or a `.gitignore` (the repository has them).
2. Set the visibility to **Public**. Use GitHub Free on your personal account. Store workflow secrets as repository secrets. Keep write access with the owner.
3. Add the remote and push `main` and the milestone branches. CI starts for pushes to `main` and for PRs.

### 2. Vercel project

1. Use the Vercel **Hobby** plan. Limits and terms (https://vercel.com/docs/plans/hobby, https://vercel.com/docs/limits/fair-use-guidelines):
   - Hobby is free and for non-commercial personal use only. Commercial use needs Pro.
   - Each month: 1,000,000 function invocations, 4 hours of Active CPU, 360 GB-hours of provisioned memory, 100 GB of Fast Data Transfer. 100 deployments each day. 1 concurrent build (https://vercel.com/docs/monorepos/monorepo-faq: "Hobby plans are limited to 1 Concurrent Build"). The workflow builds on GitHub, not on Vercel.
   - When a limit is exceeded, you must usually wait 30 days before you can use the feature again.
   - Runtime logs: 1 hour.
2. Create the project `devws-development` in your Hobby team. Do not connect the Git repository (recommended). For example, run `vercel project add devws-development` on your computer. If you import the Git repository in the dashboard, `apps/web/vercel.json` stops Git deployments.
3. In **Settings → Build and Deployment**: Framework Preset **Next.js**. Root Directory **`apps/web`**. **Include files outside the root directory in the Build Step**: on (the app uses `packages/contracts`). Node.js Version **24.x**.
4. In **Settings → Functions**, select a region near the Neon region (for example `fra1` for AWS Europe Central). The default is `iad1` (Washington, D.C.).
5. In **Settings → Deployment Protection**, use **Vercel Authentication** with **Standard Protection**, as required by the current development workflow.
6. In the same page, **Protection Bypass for Automation**: create one secret (name: `github-actions-deploy`). Copy it for step 4.
7. In **Settings → Environment Variables**, add the variables of "Vercel project `devws-development`, environment Production", for the **Production** environment only.
8. Copy the stable production domain of the project (for example `<vercel-app-hostname>`). This is `DEVELOPMENT_ORIGIN`, with `https://`.
9. In **Account Settings → Tokens**, create a token for the deploy workflow. Scope: select your Hobby team, then the development project (not All Projects). Expiration: for example 30 days. Write the expiration date in your calendar.
10. Copy the Team ID (**Team Settings → General**) and the Project ID (**Project Settings → General**).

### 3. Neon (no change)

- Use the existing branch `development`. Copy the direct URL (without `-pooler`) and the pooled URL of `devws_dev` from **Connect**, with `sslmode=verify-full`.
- Free plan limits (https://neon.com/docs/introduction/plans): 10 branches for each project, 1 GB of storage for each project (20 GB in total), 100 CU-hours for each project each month, scale to zero after 5 minutes (always on), restore window up to 6 hours. When the compute hours are used, Neon suspends the compute until the next month. The deployed app and the CI do not use the `test` branch (CI has its own database).

### 4. GitHub repository secrets and variable

1. Open **Settings → Secrets and variables → Actions**.
2. On the tab **Secrets**, add the repository secrets of "GitHub repository secrets and variable" (names only in this document).
3. On the tab **Variables**, add the repository variable `DEVELOPMENT_ORIGIN`.
4. In **Settings → Actions → General**, keep **Workflow permissions** at **Read repository contents and packages permissions** (the default for new repositories). The workflows ask for more permissions per job when they need them.

### 5. Review before merge (no GitHub setting)

Follow "Review before merge" for each milestone.

### 6. First deployment

1. Merge v0.0.7 into `main` with fast-forward only (refer to "Review before merge"). Wait until `Verify` is green for the new tip of `main`.
2. Set the [authentication mail variables](#authentication-mail-configuration-implemented-in-the-repository-v08) on the development project's Vercel **Production** target.
3. Open **Actions → Deploy development → Run workflow**. Select the branch `main`. Start the workflow.
4. Do the check in "`AUTH_TRUSTED_PROXY=vercel`".
5. Do the checks in "Definition of done, items 8 to 10".
6. Sign up on `DEVELOPMENT_ORIGIN` with your allowed email. The stable origin uses application authentication. Open the verification link and set a password. Sign in.

## Costs of GitHub Actions (Implemented, v0.0.7, estimates)

GitHub Actions usage on standard hosted runners is free for public repositories. [GitHub Actions billing](https://docs.github.com/en/actions/concepts/billing-and-usage).

### Estimate for one run

On 21 December 2026, 15 successful serial `Verify` jobs took 21 to 26 minutes. The median was 21 minutes 45 seconds. Integration tests took the most time. The parallel workflow gives each integration and E2E job 45 minutes for tests and downloads.

In [run 50865321117, attempt 1](https://github.com/AtanasRaev/developer-workspace/actions/runs/50865321117/job/156997901181), the Chromium installation took 7 minutes 26 seconds. The job reached the previous 30-minute limit during the E2E tests. CI now installs only the Chromium headless shell and its dependencies.

The deployment estimates use the original 2-core runner without caches. Actual run times can differ.

| Deploy step (job `Deploy development`)                              | Minutes (estimate)      |
| ------------------------------------------------------------------- | ----------------------- |
| Setup, guard, install, migration check and migration                | 2 to 3                  |
| Vercel CLI download, `vercel pull`, `vercel build`, `vercel deploy` | 3 to 5                  |
| Alias check and smoke tests                                         | 0.5 to 1.5              |
| **Total for one deploy run**                                        | **about 6 to 9, use 8** |

The parallel jobs use more runners at the same time. In [run 50949877304](https://github.com/AtanasRaev/developer-workspace/actions/runs/50949877304), dependency installation took about 8 seconds. Chromium installation took about 20 seconds. These times give little scope for savings from a shared cache for fork PRs.

The workflow keeps the Playwright results for seven days after an E2E failure. The artifact name includes the shard number, as in `playwright-results-1`.

## Limits and risks (Implemented, v0.0.7)

- The deployed development environment and local development share `devws_dev`. A local `db:migrate` changes the database of the deployed app. Use `db:migrate --create-only` and let the deploy workflow apply the migration, or make sure that the migration is compatible with the deployed version.
- The deployment-workflow bypass secret skips Deployment Protection for each deployment of the project. Keep this secret only in the repository secrets. Regenerate it when it can be known by others, then update the GitHub secret. A protected Stripe test webhook uses a separate bypass secret with the same project-wide access. Keep the Stripe endpoint URL private.
- Repository secrets are available to workflow runs on each branch. Only people with write access can start such runs. Refer to "Residual risk".
- The Vercel token can deploy and change the development project. Keep its scope limited to this project, use an expiration date and rotate it.
- `NEON_DEVELOPMENT_DIRECT_URL` uses the owner role of the development branch. A role with fewer permissions is Planned (v0.8).
- `pnpm dlx` downloads the Vercel CLI from the npm registry in each run. The `vercel` version is exact, but some transitive dependencies have version ranges, and the download is not in `pnpm-lock.yaml`. The code runs with `VERCEL_TOKEN` in its environment (refer to "Vercel CLI").
- The deploy workflow was checked with `actionlint` and ShellCheck, and the guard logic has unit tests with a fake GitHub API. The workflow did not run on GitHub yet.

### Project-scoped token inspection (Implemented, v0.0.7)

The first hosted run found that Vercel CLI 65.16.0 `inspect` requests account identity and returns "User not found" with the project-scoped token. Upload works with that token. Keep the token scoped to the development project. `apps/web/scripts/check-deployment-alias.ts` uses `GET /v13/deployments/{idOrUrl}` with the team ID to resolve both URLs instead. It rejects API redirects, errors, malformed data, another project, non-READY deployments and different IDs. It retries six times, ten seconds apart. API failures print no response data.
