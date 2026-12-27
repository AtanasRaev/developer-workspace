# Developer Workspace

Developer Workspace is an open-source workspace for developers. It helps developers manage projects, tasks, time, development activity, AI agent monitoring, Team workspaces and finances in one application.

## Status

**[v1.0.0](https://github.com/AtanasRaev/developer-workspace/releases/tag/v1.0.0) was released and deployed to production on 2026-12-22.** Production billing remains disabled.

| Area                                                                                         | Status                            |
| -------------------------------------------------------------------------------------------- | --------------------------------- |
| Repository, toolchain, web app shell                                                         | Implemented (v0.0.1)              |
| Database connection, schema, migrations, test database guard                                 | Implemented (v0.0.2)              |
| Authentication, restricted registration, sessions, rate limits, personal workspace bootstrap | Implemented (v0.0.3)              |
| Workspace access checks, API foundation, logging                                             | Implemented (v0.0.4)              |
| Frontend foundation: sign-up, sign-in, overview, Content Security Policy                     | Implemented (v0.0.5)              |
| Tests: unit, integration, E2E (Playwright), fresh migration                                  | Implemented (v0.0.6)              |
| CI, deployment of the development environment, migration check, documentation                | Implemented (v0.0.7)              |
| Projects and hourly-rate history                                                             | Implemented (v0.1)                |
| Tasks in Projects                                                                            | Implemented (v0.1)                |
| Manual time entries and corrections                                                          | Implemented (v0.1)                |
| Project timers                                                                               | Implemented (v0.1)                |
| Weekly time summaries and calendar                                                           | Implemented (v0.1)                |
| Billable hours and estimated earnings                                                        | Implemented (v0.1)                |
| Monthly Personal workspace dashboard                                                         | Implemented and deployed (v0.1)   |
| Manual repository and pull-request links                                                     | Implemented and released (v0.1.0) |

All eight Personal workspace slices are in the v0.1.0 release. Full daily-use acceptance remains open. The [roadmap](docs/roadmap.md#v100-release-and-production-deployment-implemented) records the deployment results and open owner checks. See the [v1.0.0 release notes](docs/release-notes-v1.0.0.md) for the release scope and upgrade procedure.

### Contribution workflow (Implemented, v0.0.7)

The repository is public. Follow this procedure for each milestone.

1. Work on a milestone branch (`v0.0.N-<name>`). Do not commit to `main`.
2. An independent review of the branch happens before the merge.
3. The CI job `Verify` must be green for the branch head commit. The owner checks it in the Actions tab.
4. Merge with fast-forward only (`git merge --ff-only`). Do not force-push to `main`.
5. The deployment of the development environment is manual: **Actions → Deploy development → Run workflow** on `main`.

Details: "Review before merge" in [docs/deployment.md](docs/deployment.md).

## Requirements

- Node.js 24 (see `.nvmrc`).
- pnpm 10.34.9. Corepack installs this version from the `packageManager` field in `package.json`.
- Network access during `pnpm install` and `pnpm build`.

## Self-hosting (Implemented, v0.8)

Read the [getting started guide](docs/getting-started.md) to register, create a project, and record your first work session.

Use Docker Compose to run the web app and PostgreSQL on your computer or server. Follow the [self-hosting guide](docs/self-hosting.md) to start the services and register the first user.

## Local development

1. Make sure that Corepack is available:

   ```sh
   corepack --version
   ```

2. If the command is not found, install Corepack with npm:

   ```sh
   npm install --global corepack@0.36.0
   ```

3. Enable pnpm through Corepack:

   ```sh
   corepack enable pnpm
   ```

   If you cannot write to the global Node.js `bin` directory, use a directory that is on your `PATH`:

   ```sh
   corepack enable pnpm --install-directory ~/.local/bin
   ```

4. Make sure that the pnpm version is 10.34.9. Run this command in the repository root:

   ```sh
   pnpm --version
   ```

5. Install the dependencies:

   ```sh
   pnpm install --frozen-lockfile
   ```

6. Start the development server:

   ```sh
   pnpm dev
   ```

7. Open http://localhost:3000.

The database setup (Neon branches, `.env`, migrations) is in [docs/database.md](docs/database.md). The tests and their safety rules are in [docs/testing.md](docs/testing.md).

### Authentication variables (Implemented, v0.0.3)

Authentication needs these variables in `apps/web/.env`. `apps/web/.env.example` shows the format.

| Variable                | Value                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`    | Random secret with at least 32 characters. Do not commit it.                                   |
| `BETTER_AUTH_URL`       | Origin of the app, for example `http://localhost:3000`. Do not add a path.                     |
| `SIGNUP_ALLOWED_EMAILS` | Comma-separated email addresses that can register. An empty value rejects all registrations.   |
| `AUTH_TRUSTED_PROXY`    | Optional. The proxy that sets the client IP for the rate limits: `none` (default) or `vercel`. |

Leave `AUTH_TRUSTED_PROXY` empty for local development and for each host that is not Vercel. Then all clients share one rate-limit counter for each path. Set `vercel` only on Vercel. Other values stop authentication at startup.

To make a value for `BETTER_AUTH_SECRET`, run this command:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

To register, add your email address to `SIGNUP_ALLOWED_EMAILS`. Configure [email delivery or local capture](docs/self-hosting.md#capture-mail-without-network-access-implemented-v08). Restart the development server. Open the verification link before you sign in.

### Sign up locally (Implemented, v0.8)

1. Make sure that your email address is in `SIGNUP_ALLOWED_EMAILS` in `apps/web/.env`.
2. Start the development server (`pnpm dev`).
3. Open http://localhost:3000/sign-up.
4. Enter your name and email address. Select **Create account**. The browser opens **Check your email**.
5. Open the link in your email. Enter your name and a password with 15 to 128 characters.
6. Select **Set password**. This verifies your email.
7. Select **Sign in**. Sign in with your email address and password. The browser opens your workspace overview.

Use http://localhost:3000/sign-in to sign in again. The pages are described in [docs/frontend.md](docs/frontend.md).

Do not set `BETTER_AUTH_TRUSTED_ORIGINS`, `BETTER_AUTH_SECRETS`, `BETTER_AUTH_TELEMETRY` or `BETTER_AUTH_TELEMETRY_ENDPOINT`. If one of them has a value, authentication does not start. Exception: `BETTER_AUTH_TELEMETRY` can be `0` or `false`. Refer to [docs/security.md](docs/security.md).

The integration tests and the E2E tests set their own synthetic authentication values. They do not use the authentication values in `apps/web/.env`. Refer to [docs/testing.md](docs/testing.md).

The security rules for authentication are in [docs/security.md](docs/security.md).

### API (Implemented, v0.0.4)

The REST API is under `/api/v1`. For a quick check, start the development server and open these URLs:

| URL                                       | Result                                      |
| ----------------------------------------- | ------------------------------------------- |
| http://localhost:3000/api/v1/health       | `200` when the process runs                 |
| http://localhost:3000/api/v1/ready        | `200` when the database answers, else `503` |
| http://localhost:3000/api/v1/openapi.json | The OpenAPI 3.1 document                    |

The routes, the response format, the error codes and the authorization rules are in [docs/api.md](docs/api.md).

## Commands

| Command                                                    | Purpose                                                                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `pnpm dev`                                                 | Start the web app in development mode                                                                                    |
| `pnpm build`                                               | Make a production build of the web app                                                                                   |
| `pnpm lint`                                                | Run ESLint in all packages                                                                                               |
| `pnpm typecheck`                                           | Run the TypeScript compiler (no output)                                                                                  |
| `pnpm test`                                                | Run the unit tests (no database)                                                                                         |
| `pnpm test:integration`                                    | Run the integration tests against the test database (`TEST_DATABASE_URL`)                                                |
| `pnpm test:e2e`                                            | Run the Playwright E2E tests against a production build and the test database. It replaces the build in `apps/web/.next` |
| `pnpm format`                                              | Format all files with Prettier                                                                                           |
| `pnpm format:check`                                        | Check the format of all files                                                                                            |
| `pnpm --filter @devws/web db:check-migrations --base main` | Migration compatibility check against a Git commit (refer to [docs/deployment.md](docs/deployment.md))                   |

## Repository structure

```
.github/workflows/        CI (ci.yml) and the manual deployment of the development environment (deploy-dev.yml)
.github/scripts/          Vercel CLI wrapper without account details in the logs
apps/web/                 Next.js web app (user interface and REST API)
  vercel.json             Vercel settings (no Git deployments)
  scripts/                Migration compatibility check, deploy guard
  prisma/                 Prisma schema and migrations
  src/proxy.ts            Proxy: session cookie check for /app, Content Security Policy
  src/app/                Pages: landing, sign-in, sign-up, error page
  src/app/(app)/          Signed-in area: layout with session check, overview (/app)
  src/app/api/auth/       Authentication route (Better Auth)
  src/app/api/v1/         REST API routes
  src/lib/                Environment validation, database client, authentication configuration,
                          logger, request context, readiness check
  src/lib/api/            API handler, error responses, pagination cursor
  src/lib/page-session.ts Session read for server components (no refresh)
  src/lib/security/       Content Security Policy
  src/components/         UI components, forms, sign-out button, session keep-alive
  src/modules/identity/   Registration allowlist, personal workspace bootstrap, current user,
                          browser auth client and error messages
  src/modules/workspaces/ Authentication and workspace authorization, workspace queries
  tests/                  Unit, integration and E2E tests (see docs/testing.md)
apps/cli/                 CLI timer controls, task reads and local Herdr monitoring
apps/github-webhook/      GitHub merge webhook receiver
packages/contracts/       Shared Zod schemas, error codes, OpenAPI document (@devws/contracts)
docs/                     Project documentation
```

## Documentation

| Document                                                           | Content                                                                    |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| [docs/vision.md](docs/vision.md)                                   | Long-term product vision                                                   |
| [docs/roadmap.md](docs/roadmap.md)                                 | Versions and milestones                                                    |
| [docs/projects-slice.md](docs/projects-slice.md)                   | Projects and hourly-rate history                                           |
| [docs/tasks-slice.md](docs/tasks-slice.md)                         | Tasks in Projects                                                          |
| [docs/manual-time-slice.md](docs/manual-time-slice.md)             | Manual time entries and corrections                                        |
| [docs/project-timers-slice.md](docs/project-timers-slice.md)       | Project timers                                                             |
| [docs/time-summaries-slice.md](docs/time-summaries-slice.md)       | Weekly time summaries and calendar                                         |
| [docs/billable-earnings-slice.md](docs/billable-earnings-slice.md) | Billable hours and estimated earnings                                      |
| [docs/manual-links-slice.md](docs/manual-links-slice.md)           | Manual repository and pull-request links                                   |
| [docs/cli-login-slice.md](docs/cli-login-slice.md)                 | Local CLI login and saved credentials on Linux                             |
| [docs/architecture.md](docs/architecture.md)                       | Modules, request flow, planned event model                                 |
| [docs/database.md](docs/database.md)                               | Database setup, schema, conventions, test database guard                   |
| [docs/api.md](docs/api.md)                                         | REST API conventions and routes                                            |
| [docs/frontend.md](docs/frontend.md)                               | Pages, forms, components                                                   |
| [docs/security.md](docs/security.md)                               | Authentication, authorization, logs, CSP, Deployment Protection            |
| [docs/testing.md](docs/testing.md)                                 | Tests and their safety rules                                               |
| [docs/deployment.md](docs/deployment.md)                           | CI, deployment, migration policy, rollback, external actions for the owner |
| [AGENTS.md](AGENTS.md)                                             | Rules for AI coding agents                                                 |
| [CHANGELOG.md](CHANGELOG.md)                                       | Release history                                                            |

## Known limitations

| Item                                | Description                                                                                                                                                                                                                                                                                                                      | Action                                                                                                                                                    |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ESLint 9                            | The ESLint team [ended support](https://eslint.org/version-support/) on 6 August 2026. The project accepts the risk of no further security fixes for this development tool. The installed `eslint-config-next` plugins (`eslint-plugin-import`, `eslint-plugin-react` and `eslint-plugin-jsx-a11y`) do not support ESLint 10.    | Update to ESLint 10 when these plugins support it.                                                                                                        |
| Font download during build          | The default build uses `next/font/google` to download Inter. The app serves the font from its own origin.                                                                                                                                                                                                                        | For an offline build, run `node apps/web/scripts/with-font-fixture.ts pnpm build`. The fixture serves the installed Inter font on the loopback interface. |
| Pages render on request             | The Content Security Policy uses a new nonce for each request. Next.js adds the nonce only during dynamic rendering. Thus the root layout calls `connection()`, and no page is static.                                                                                                                                           | See [docs/security.md](docs/security.md).                                                                                                                 |
| Advisory GHSA-7589-6fvf-x4pw (high) | `pnpm audit` reports `effect@3.20.0` through `prisma → @prisma/config`. `@prisma/config` pins this exact version. Only the Prisma CLI uses it, to read the project's own `prisma.config.ts`. The runtime client (`@prisma/client`) does not use it.                                                                              | Update `prisma` when a release uses `effect` 3.22.1 or later. Do not force an override.                                                                   |
| Authentication limits               | The project configuration for Better Auth 1.7.30 requires an allowed address and an email verification link for registration. Without a trusted proxy (`AUTH_TRUSTED_PROXY=none`), all clients share one rate-limit counter for each path. The hosted `vercel` check passed for the development deployment tested on 2026-12-02. | See [docs/security.md](docs/security.md).                                                                                                                 |
| API responses from Next.js          | A path under `/api/v1` with a slash at the end gets a `308` redirect from Next.js, without `x-request-id`. Unknown paths and wrong methods get the error envelope (`404 NOT_FOUND`, `405 METHOD_NOT_ALLOWED`).                                                                                                                   | See [docs/api.md](docs/api.md).                                                                                                                           |
| E2E browser and server setup        | `pnpm install` does not install the Chromium browser. Some Linux hosts do not have the system libraries for Chromium. The E2E server uses the internal value `__NEXT_PROCESSED_ENV` of `@next/env` to prevent Next.js from loading `apps/web/.env`.                                                                              | See [docs/testing.md](docs/testing.md) for the verified version. After a Next.js update, make sure that the E2E server does not load `apps/web/.env`.     |
| Turbopack in restricted sandboxes   | `next build` uses Turbopack. In some sandboxes, Turbopack cannot open its worker ports ("Operation not permitted").                                                                                                                                                                                                              | Use `pnpm --filter @devws/web exec next build --webpack` only to diagnose. The default build is the reference.                                            |

## License

Developer Workspace is licensed under the GNU Affero General Public License v3.0. See `LICENSE`.
