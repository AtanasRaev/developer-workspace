# Architecture

This document describes the structure of the application, the modules, the request flow and the planned event model. The product goals are in [docs/vision.md](vision.md). The versions are in [docs/roadmap.md](roadmap.md).

## Principles (Implemented, v0.0)

| Principle              | Rule                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Modular monolith       | One deployable Next.js application. Each business domain is a module in `apps/web/src/modules/<domain>/`.                      |
| API-first              | All clients (web app, CLI, agents) use the same REST API under `/api/v1`. Business logic is not duplicated in the clients.     |
| Multi-tenant           | Each workspace-owned record has an indexed `workspaceId`. The server checks the membership for each operation.                 |
| Stateless server       | The server keeps no important state in memory. Sessions and rate-limit counters are in PostgreSQL.                             |
| Provider-independent   | Standard PostgreSQL connections (`@prisma/adapter-pg`). Neon and Vercel are hosts only. Self-hosting is Planned (v0.8).        |
| Secure by default      | Authentication, workspace authorization, validation, rate limits, CSP, logs without secrets ([docs/security.md](security.md)). |
| Build for the end goal | The structure supports the end goal. Each version adds only the functions that it needs. There are no empty modules.           |

## Repository (Implemented, v0.0)

| Path                  | Content                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `apps/web/`           | The Next.js application: pages, REST API, modules, Prisma schema and migrations, tests          |
| `packages/contracts/` | `@devws/contracts`: Zod schemas, types, error codes, the OpenAPI document. No server-only code. |
| `.github/workflows/`  | CI and the deployment of the development environment ([docs/deployment.md](deployment.md))      |
| `docs/`               | Documentation                                                                                   |

Planned packages (added only when a version needs them): `apps/cli` (v0.2), an API client package (v0.2), agent skills (v0.2).

## Layers (Implemented, v0.0)

```
Clients          Web pages (React server and client components)    CLI, agents (Planned, v0.2)
                         │ fetch (same origin)                              │ HTTPS + API token (Planned)
                         v                                                  v
Edge of the app  src/proxy.ts: CSP nonce, optimistic session check for /app
                         │
API              /api/auth/* (Better Auth)          /api/v1/* (apiHandler)
                         │                                   │
Modules          identity, workspaces  (Planned: projects, tasks, time-tracking, finance, ...)
                         │
Data access      Prisma client (getDb), transactions, Prisma adapter for Better Auth
                         │
Database         PostgreSQL (Neon in the cloud, own PostgreSQL for self-hosting)
```

### Modules (Implemented, v0.0)

| Module       | Location                           | Responsibility                                                                                                      |
| ------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `identity`   | `apps/web/src/modules/identity/`   | Registration allowlist, personal workspace bootstrap, current user (`/api/v1/me`), browser auth client, form errors |
| `workspaces` | `apps/web/src/modules/workspaces/` | `requireAuth`, `requireWorkspaceMember`, `requireWorkspaceRole`, workspace queries                                  |

Shared infrastructure is in `apps/web/src/lib/`: environment validation, database client, authentication configuration, logger, request context, API handler and errors, page sessions, Content Security Policy.

### Planned modules

| Module          | Version | Responsibility                                                        |
| --------------- | ------- | --------------------------------------------------------------------- |
| `projects`      | v0.1    | Projects, hourly rates and rate history                               |
| `tasks`         | v0.1    | Features, bugs, priorities, statuses                                  |
| `time-tracking` | v0.1    | Work sessions and breaks. The server is the source of truth for time. |
| `finance`       | v0.1    | Billable hours and earnings. Decimal values, ISO 4217 currencies.     |
| `repositories`  | v0.3    | GitHub repositories, branches, pull requests, commits                 |
| `agents`        | v0.2    | CLI and agent sessions, API tokens, agent usage                       |
| `integrations`  | v0.5    | External reports, webhooks                                            |
| `presence`      | v0.4    | Online status and active work sessions of team members                |
| `notifications` | v0.5    | User notifications                                                    |
| `analytics`     | v0.1+   | Reports from indexed SQL queries                                      |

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

- GitHub Actions builds, tests and deploys. Vercel runs the prebuilt output. Neon hosts PostgreSQL.
- Migrations run in the deploy workflow before the deployment, never at application startup.
- Details: [docs/deployment.md](deployment.md).

## Event model (Planned, v0.5)

v0.0 has no event system and no event library. This section describes the plan, so that later modules can add events without a change to the module boundaries.

### Event names

Events have the format `<entity>.<past-tense verb>`:

| Event                 | Source module   | Version that adds it |
| --------------------- | --------------- | -------------------- |
| `project.created`     | `projects`      | v0.1                 |
| `task.created`        | `tasks`         | v0.1                 |
| `task.updated`        | `tasks`         | v0.1                 |
| `task.completed`      | `tasks`         | v0.1                 |
| `session.started`     | `time-tracking` | v0.1                 |
| `session.paused`      | `time-tracking` | v0.1                 |
| `session.resumed`     | `time-tracking` | v0.1                 |
| `session.stopped`     | `time-tracking` | v0.1                 |
| `member.joined`       | `workspaces`    | v0.4                 |
| `pull_request.merged` | `repositories`  | v0.3                 |
| `report.received`     | `integrations`  | v0.5                 |

Each event has: `id` (UUIDv7), `type`, `workspaceId`, `occurredAt` (UTC), `actorId` (or `null`), `version` and a `payload`. The payload contains IDs and changed fields. It does not contain secrets, tokens or AI prompts.

### Stages

1. **In-process (until external delivery is necessary):** a module calls the functions of other modules directly, in the same transaction when necessary. There is no event bus.
2. **Transactional outbox (Planned, v0.5):** the module writes the business change and an `OutboxEvent` row in the same database transaction. Thus an event exists only when the change exists. A worker reads the open rows in order, delivers them, and marks them as delivered.
3. **Delivery with retries:** a failed delivery gets a new attempt later, with an increasing delay and a maximum number of attempts. After the last attempt, the row stays for a manual check.
4. **Idempotent consumers:** a consumer can get one event more than one time. Each consumer records the event `id` that it processed (for example a unique `(consumer, eventId)` row) in the same transaction as its own change. A repeated event then changes nothing.
5. **Incoming webhooks** (GitHub, external reports) use the same rule: a unique delivery ID prevents duplicate processing (`WebhookEvent`, Planned v0.3 and v0.5).

The background job system (for example Inngest or a database queue) is selected in v0.5. The outbox table is independent of it.

## Local agent monitoring (Planned, v0.7)

A local Devaxis connector sends authorized observations to `/api/v1` over outbound HTTPS. A small provider adapter reads Herdr on the same device. The device identity, consent checks, synchronization, and server-side activity model apply to future providers. The design reuses CLI conventions and the v0.5 outbox pattern. See the [connector plan](v0.7-herdr.md#connector-and-data-flow-planned).

## Scaling (Planned)

Measure first, then add infrastructure. Planned steps when measurements show a need: connection pooling (implemented through the Neon pooler), indexes for new queries, aggregation tables for reports, a real-time provider for presence (v0.4), durable background jobs (v0.5), error tracking and metrics.
