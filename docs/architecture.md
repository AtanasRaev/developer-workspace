# Architecture

This document describes the structure of the application, the modules, the request flow and the event model. The product goals are in [docs/vision.md](vision.md). The versions are in [docs/roadmap.md](roadmap.md).

## Principles (Implemented, v0.0)

| Principle              | Rule                                                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Modular monolith       | One primary Next.js application and an isolated GitHub webhook receiver. Each business domain is a module in `apps/web/src/modules/<domain>/`. |
| API-first              | All clients (web app, CLI, agents) use the same REST API under `/api/v1`. Business logic is not duplicated in the clients.                     |
| Multi-tenant           | Each workspace-owned record has an indexed `workspaceId`. The server checks the membership for each operation.                                 |
| Stateless server       | The server keeps no important state in memory. Sessions and rate-limit counters are in PostgreSQL.                                             |
| Provider-independent   | Standard PostgreSQL connections (`@prisma/adapter-pg`). Neon and Vercel are hosts only. Self-hosting is implemented in v0.8.                   |
| Secure by default      | Authentication, workspace authorization, validation, rate limits, CSP, logs without secrets ([docs/security.md](security.md)).                 |
| Build for the end goal | The structure supports the end goal. Each version adds only the functions that it needs. There are no empty modules.                           |

## Repository (Implemented, v0.0 to v0.7)

| Path                   | Content                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------- |
| `apps/web/`            | The Next.js application: pages, REST API, modules, Prisma schema and migrations, tests          |
| `packages/contracts/`  | `@devws/contracts`: Zod schemas, types, error codes, the OpenAPI document. No server-only code. |
| `.github/workflows/`   | CI, development and production deployments, and [production backups](deployment.md)             |
| `apps/cli/`            | Local CLI, Herdr connector and read-only MCP process (v0.2, v0.7)                               |
| `apps/github-webhook/` | Isolated GitHub webhook receiver (v0.3)                                                         |
| `.agents/skills/`      | Local timer skill (v0.2)                                                                        |
| `docs/`                | Documentation                                                                                   |

The CLI uses its own HTTP client in `apps/cli/src/api.ts`. The original plan listed a separate API client package. No separate package is currently needed.

## Layers (Implemented, v0.0 to v1.0)

```
Clients          Web pages (React server and client components)    CLI, agent skills (Implemented, v0.2)
                         │ fetch (same origin)                              │ HTTPS + scoped token (Implemented, v0.2)
                         v                                                  v
Edge of the app  src/proxy.ts: CSP nonce, optimistic session check for /app
                         │
API              /api/auth/* (Better Auth)          /api/v1/* (apiHandler)
                         │                                   │
Modules          identity, workspaces, projects, tasks, time-tracking, finance, ... (Implemented, v0.1 onward)
                         │
Data access      Prisma client (getDb), transactions, Prisma adapter for Better Auth
                         │
Database         PostgreSQL (Neon in the cloud, own PostgreSQL for self-hosting)
```

### Foundation modules (Implemented, v0.0)

| Module       | Location                           | Responsibility                                                                                                      |
| ------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `identity`   | `apps/web/src/modules/identity/`   | Registration allowlist, personal workspace bootstrap, current user (`/api/v1/me`), browser auth client, form errors |
| `workspaces` | `apps/web/src/modules/workspaces/` | `requireAuth`, `requireWorkspaceMember`, `requireWorkspaceRole`, workspace queries                                  |

Shared infrastructure is in `apps/web/src/lib/`: environment validation, database client, authentication configuration, logger, request context, API handler and errors, page sessions, Content Security Policy.

### Additional modules (Implemented, v0.1 to v1.0)

| Module                      | Version | Responsibility                                                                                                                                                                                                                  |
| --------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `projects`, `manual-links`  | v0.1    | Projects, hourly rates, rate history, budgets (v0.6) and manual GitHub links                                                                                                                                                    |
| `tasks`                     | v0.1    | Features, bugs, priorities, statuses and Team assignments (v0.4)                                                                                                                                                                |
| `time-tracking`             | v0.1    | Timers, work intervals and time entries. The server is the source of truth for time.                                                                                                                                            |
| `finance`                   | v0.1    | Billable hours, earnings and development cost reports (v0.6). Use decimal values and ISO 4217 currency precision. See [calculation rules](billable-earnings-slice.md#calculation-and-write-safety-implemented-v01-sixth-slice). |
| `terminal-tokens`           | v0.2    | Scoped tokens for project timer and task operations                                                                                                                                                                             |
| `github-repositories`       | v0.3    | GitHub repository connections, branches, pull requests, commits and issues                                                                                                                                                      |
| `workspaces`                | v0.4    | Team membership, invitations, sharing preferences and online presence                                                                                                                                                           |
| `integrations`              | v0.5    | External reports, status sync and notifications                                                                                                                                                                                 |
| `clients`, `invoices`       | v0.6    | Client assignment, invoice preparation and manual payments                                                                                                                                                                      |
| `herdr`                     | v0.7    | Device enrollment, intake, private monitoring, activity and attention alerts                                                                                                                                                    |
| `data-export`, `onboarding` | v0.8    | Personal and workspace exports, and first-run checklist                                                                                                                                                                         |
| `plans`, `feedback`         | v0.9    | Platform roles, plan grants and beta feedback                                                                                                                                                                                   |
| `billing`                   | v1.0    | Stripe test-mode sessions and webhook handling. Development Checkout verification remains open. Production billing is disabled.                                                                                                 |

The initial plan proposed separate `agents`, `presence`, `notifications` and `analytics` modules. The current modules contain the implemented functions. Add separate modules only when necessary.

Rule: a module owns its tables and its business rules. Other modules call its exported functions. They do not write its tables directly.

## Request flow (Implemented, v0.0.4 and v0.0.5)

### `/api/v1` request

1. `src/proxy.ts` does not run for `/api` paths. Next.js adds the security headers of `next.config.ts`.
2. The route file exports the result of `apiHandler` (`apps/web/src/lib/api/handler.ts`).
3. `apiHandler` makes a request ID (or uses a valid `x-request-id`), and runs the request in a request context. Each log line of the request has this ID.
4. It validates the path and query parameters with the Zod schema from `@devws/contracts`.
5. For a route with authentication: `requireAuth()` reads the session (Better Auth), repairs an incomplete personal setup, and returns the user.
6. For a workspace route: `requireWorkspaceMember` or `requireWorkspaceRole` checks the membership. The query uses the `workspaceId` that these functions return, never the raw client value.
7. The module function runs the query (Prisma, `getDb()`).
8. `apiHandler` validates the response data against the schema and sends the envelope `{ "data": ... }` or the error envelope with `requestId`.

Details: [docs/api.md](api.md).

### Page request

1. `src/proxy.ts` makes a new nonce and sends the Content Security Policy. For `/app`, it redirects to `/sign-in` when there is no session cookie (optimistic check only).
2. The `(app)` layout reads the session with `requirePageSession` (no refresh). Server components read data through the module functions.
3. Client components call `/api/auth` and `/api/v1` with `fetch` on the same origin.

Details: [docs/frontend.md](frontend.md) and [docs/security.md](security.md).

### Authentication request

`/api/auth/*` goes to Better Auth through `apps/web/src/app/api/auth/[...all]/route.ts`. The route rejects paths that are not enabled. Better Auth checks the Origin, the rate limit and the credentials. After a sign-up and a sign-in, the bootstrap makes sure that the personal workspace exists.

## Deployment architecture (Implemented, v0.0.7)

- GitHub Actions builds, tests and deploys the hosted app. Vercel runs the prebuilt output. Neon hosts PostgreSQL. Docker Compose runs the app and PostgreSQL on the operator's host (v0.8).
- Hosted migrations run in the deploy workflow before deployment. Compose runs migrations in a separate service before the web app starts. Local development uses the Prisma CLI.
- Details: [docs/deployment.md](deployment.md).

## Event model (Implemented, v0.5)

Modules call exported functions directly, in the same transaction when necessary. The app has no general in-process event bus. The database outbox handles GitHub merge facts and external reports.

### Event names

| Event                 | Source          | Status            |
| --------------------- | --------------- | ----------------- |
| `pull_request.merged` | GitHub receiver | Implemented, v0.5 |
| `report.received`     | `integrations`  | Implemented, v0.5 |

`OutboxEvent` has an ID, type, workspace ID, occurrence time, optional actor ID, version, and a reference to the merge fact or report. It also has claim, attempt, delivery and failure fields. The event stores references to records, without secrets, tokens or AI prompts. Event IDs use UUIDv7.

### Stages

1. **Transactional outbox (Implemented, v0.5).** The intake transaction saves the merge fact or external report and its `OutboxEvent`. The worker claims due rows, processes them and marks them as delivered.
2. **Delivery with retries (Implemented, v0.5).** A failed delivery gets another attempt with increasing delay and a finite retry budget. A terminal event stays available for operator review.
3. **Idempotent consumers (Implemented, v0.5).** `OutboxConsumerCompletion` records the consumer and event ID in the transaction that processes the event. An exact retry does not repeat the business change.
4. **Incoming webhooks and reports (Implemented, v0.3 and v0.5).** The receiver checks the delivery ID. Report intake checks the project and external report ID. Both check duplicate requests.

The job system selected in v0.5 is a PostgreSQL queue with a GitHub Actions worker (`merge-outbox.yml`). It also has a manual dispatch. The [outbox guide](v0.5-outbox.md) records the retry rules and live development results. Scheduled delivery evidence remains planned.

### Additional event types (Planned)

The initial event model proposed `project.created`, `task.created`, `task.updated`, `task.completed`, `session.started`, `session.paused`, `session.resumed`, `session.stopped` and `member.joined`. These are possible future event types. The current project, task, timer and Team operations use direct database transactions.

## Local agent monitoring (Implemented, v0.7)

A local Devaxis connector sends authorized observations to `/api/v1` over outbound HTTPS. A small provider adapter reads Herdr on the same device. The device identity, consent checks, synchronization, and server-side activity model apply to future providers. The connector reuses CLI conventions. Intake saves observations and receipt state in one transaction. See the [connector guide](v0.7-herdr.md#connector-and-data-flow-implemented-v07).

## Scaling (Planned)

Measure first, then add infrastructure. The Neon pooler, indexed queries, Team presence with an expiry value (v0.4), and the PostgreSQL outbox (v0.5) are implemented. Report aggregation tables, a real-time provider if needed, error tracking and metrics remain planned.
