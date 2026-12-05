# Roadmap

Each version must be usable alone and has a completion criterion. The product goals are in [docs/vision.md](vision.md). The release history is in [CHANGELOG.md](../CHANGELOG.md).

## v0.0 — Technical foundation (Implemented, v0.0.1 to v0.0.7)

Goal: the architecture, the development environment, the tests and the deployment, without product features.

| Milestone | Content                                                                                                  | Status                                                                                                                                                                      |
| --------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| v0.0.1    | Repository, pnpm monorepo, Next.js, TypeScript, Tailwind CSS, ESLint, Prettier                           | Implemented                                                                                                                                                                 |
| v0.0.2    | Prisma, migrations, Neon branches, test database guard                                                   | Implemented                                                                                                                                                                 |
| v0.0.3    | Better Auth, restricted registration, sessions, rate limits, personal workspace bootstrap                | Implemented                                                                                                                                                                 |
| v0.0.4    | Workspace authorization, `/api/v1` foundation, OpenAPI, structured logs                                  | Implemented                                                                                                                                                                 |
| v0.0.5    | Sign-up, sign-in, overview page, Content Security Policy                                                 | Implemented                                                                                                                                                                 |
| v0.0.6    | Unit, integration and E2E tests, fresh-migration test, security fixes                                    | Implemented                                                                                                                                                                 |
| v0.0.7    | CI, manual deployment of the development environment with a deploy guard, migration check, documentation | Implemented. The development environment is active. The hosted trusted-proxy check passed for the deployment tested on 2026-12-02. See [docs/deployment.md](deployment.md). |

Completion criterion: the application is deployed to a development environment, users can authenticate, migrations work, the automated tests run and workspaces are isolated. The definition of done has 12 items. Items 8 to 10 need the external setup. For the owner decision (private repository on GitHub Free), items 8 to 10 are changed: CI green on `main` with a procedural review before merge (no branch protection), a manual deployment behind Vercel Deployment Protection, and two quick manual deploy runs where the second waits. Refer to [docs/deployment.md](deployment.md), "Definition of done, items 8 to 10".

## v0.1 — Personal workspace (Planned)

The first version for daily use.

The first slice is [Projects and hourly-rate history](projects-slice.md). The second slice is [Tasks in Projects](tasks-slice.md). The third slice is [Manual time entries and corrections](manual-time-slice.md). The fourth slice is [Project timers](project-timers-slice.md). The fifth slice is [Time summaries and calendar](time-summaries-slice.md). The sixth slice is [Billable hours and estimated earnings](billable-earnings-slice.md). The seventh slice is the Monthly Personal workspace dashboard. It is deployed to the development environment. The owner accepted it. The eighth slice is [Manual repository and pull-request links](manual-links-slice.md). It is implemented on the slice branch. Release is pending.

- Projects: create, edit, archive, hourly rates with history.
- Tasks: features, bugs, priorities, descriptions, statuses.
- Time tracking: start, pause, resume, stop. Manual entries and corrections.
- Dashboard: today, this week, this month, the active session. Calendar with daily hours for each project.
- Finances: billable hours and estimated earnings.
- Manual links to pull requests and repositories.

Completion criterion: the application can replace spreadsheets and other time-tracking tools.

Owner acceptance for daily use remains open.

## v0.2 — CLI, API tokens and agent skills (Implemented and owner-accepted for local Linux)

- The [first slice](terminal-start-slice.md) covers explicit project setup, terminal timer start, project tokens, and the saved branch at start. The [second slice](cli-timer-lifecycle-slice.md) adds status, pause, resume, and non-billable stop with opt-in timer control tokens.
- CLI (`workspace login`, `setup`, `start`, `pause`, `resume`, `stop`, `status`, `tasks`). It finds Git repositories and the current project and branch. It uses the REST API.
- Revocable API tokens. The [CLI task reads slice](cli-tasks-slice.md) adds list and detail commands for the mapped project with an explicit task read token.
- [CLI login](cli-login-slice.md) saves existing project tokens in a Linux keyring for explicit use with `--saved`. The hidden prompt remains available. Token issuance and revocation use the browser.
- Agent skills that use the CLI.

The owner completed CLI setup, login with saved credentials, task list and detail, timer start, pause, resume, non-billable stop, logout, and token revocation on a local Linux desktop. The database check confirmed 80 non-billable seconds across two work intervals and no unfinished timer.

Saved credentials are available only on Linux. On macOS and Windows, the CLI uses the hidden token prompt. Owner acceptance did not include macOS or Windows.

Hosted CLI access remains deferred. The Hobby dashboard for `devws-development` does not show the control to allow `Development → Production` in the project's Trusted Sources rules. The cause is unresolved. Use the hosted app in the browser and the CLI locally.

Completion criterion: a developer can manage a complete work session without the web dashboard.

## v0.3 — GitHub integration (Planned)

GitHub App authentication, repositories, branches, pull requests, commits, issues and webhooks. Development activity is connected to tasks and sessions with explicit links and reliable rules.

Completion criterion: developers do not copy most GitHub links manually.

## v0.4 — Teams and collaboration (Planned)

Team workspaces, invitations, membership management, shared projects, assignments, role permissions, work status, live presence (an active work session is different from an online device), team analytics.

Completion criterion: a team can use a shared workspace. Personal projects and financial data without permission stay private.

## v0.5 — Event system and external integrations (Planned)

Transactional outbox, background processing with retries and idempotency, external reports, webhooks, status synchronization, notifications (refer to [docs/architecture.md](architecture.md), "Event model").

Completion criterion: a report from an external application becomes a workspace task automatically, with reliable synchronization and no duplicates.

## v0.6 — Advanced finances (Planned)

Clients, project budgets, payments, invoices, timesheet exports, development cost reports.

Completion criterion: freelancers can prepare billing data without a separate spreadsheet.

## v0.7 — Advanced AI integration (Planned)

MCP, agent hooks, more than one agent for each session, model statistics, token usage where available, local activity detection, automatic summaries, agent monitoring.

Completion criterion: the application collects most development metadata automatically, with explicit user consent.

## v0.8 — Distribution and production hardening (Planned)

Self-hosting with Docker Compose, public registration (after email verification and password recovery), production environment and database, security hardening, runtime database role with minimum permissions, `trustedProxies` for self-hosting, onboarding, accessibility, performance, backups, data export.

Completion criterion: a developer who does not know the project can install or register, connect a project and start work without help.

## v0.9 and v1.0 (Planned)

v0.9: public beta and feedback. v1.0: stable APIs, reliable integrations, documented deployment options, tested security boundaries and a maintenance process.

## Not built in v0.0

| Feature                                                        | Version |
| -------------------------------------------------------------- | ------- |
| Projects, tasks, time tracking, earnings dashboard             | v0.1    |
| CLI, API tokens, agent skills                                  | v0.2    |
| GitHub integration                                             | v0.3    |
| Team invitations, live presence                                | v0.4    |
| Event system, external reports, webhooks                       | v0.5    |
| Advanced billing                                               | v0.6    |
| MCP, agent monitoring                                          | v0.7    |
| Docker self-hosting, public registration, production hardening | v0.8    |
