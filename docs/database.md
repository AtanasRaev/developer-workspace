# Database

This document describes the database setup, the schema, the conventions and the invariants.

## Connection (Implemented, v0.0.2)

| Item          | Value                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| Database      | PostgreSQL. Neon is the host. The application does not depend on Neon.                                      |
| ORM           | Prisma 7.10.1 (`prisma-client` generator, output in `apps/web/src/generated/prisma`, not in Git)            |
| Driver        | `@prisma/adapter-pg` with `pg`. This is a standard PostgreSQL driver, so self-hosted PostgreSQL also works. |
| Configuration | `apps/web/prisma.config.ts`                                                                                 |
| Client        | `getDb()` in `apps/web/src/lib/db.ts`. One client per server instance. The client is made on first use.     |

Prisma 7 does not use `url` or `directUrl` in `schema.prisma`. The connection URLs are set as follows:

| Variable            | Connection                        | Used by                                            |
| ------------------- | --------------------------------- | -------------------------------------------------- |
| `DATABASE_URL`      | Pooled (Neon host with `-pooler`) | The application at runtime (`getDb()`)             |
| `DIRECT_URL`        | Direct                            | Prisma CLI migrate commands (development database) |
| `TEST_DATABASE_URL` | Direct                            | Integration tests and `pnpm db:test:deploy`        |

`DB_TARGET=test` sets the Prisma CLI to `TEST_DATABASE_URL`. The default target is `development`.

The server validates `DATABASE_URL` when `getDb()` runs for the first time (`apps/web/src/lib/env/server.ts`). `prisma generate` and `next build` do not need database variables.

## Environments (Implemented, v0.0.2)

| Environment                                    | Database                                       | Database name |
| ---------------------------------------------- | ---------------------------------------------- | ------------- |
| Development (local and, from v0.0.7, deployed) | Neon branch `development`                      | `devws_dev`   |
| Testing (local)                                | Neon branch `test`                             | `devws_test`  |
| Testing (CI, from v0.0.7)                      | PostgreSQL service container, new for each run | `devws_test`  |
| Production                                     | Not created in v0.0 (Planned, v0.8)            | —             |

### Test database guard

Automated tests must not change development or production data. `apps/web/tests/setup/db-guard.ts` does these checks:

1. `TEST_DATABASE_URL` must be set.
2. The database name in `TEST_DATABASE_URL` must end with `_test`.
3. `TEST_DATABASE_URL` must not point to the same host, port and database as `DATABASE_URL` or `DIRECT_URL`.
4. Before it deletes data, the test reads `current_database()` from the server. The name must end with `_test`.

If a check fails, the tests stop before they change data. Integration tests set `DATABASE_URL` to `TEST_DATABASE_URL`.

## Neon setup (do this one time)

You do these steps in the Neon console. Do not paste connection strings into chat or into files that Git tracks.

1. Create a Neon project. Name: `developer-workspace`. Use PostgreSQL 17. Select a region near you (for example AWS Europe Central, Frankfurt).
2. Do not use the default branch (`main` or `production`). Keep it empty. It is reserved for production (v0.8).
3. Create a branch `development` from the default branch.
4. Create a branch `test` from the default branch.
5. On the `development` branch, create the database `devws_dev`.
6. On the `test` branch, create the database `devws_test`.
7. Copy `apps/web/.env.example` to `apps/web/.env`.
8. In the Neon console, open **Connect** for the `development` branch and the `devws_dev` database.
   1. Turn on **Connection pooling**. Copy the string into `DATABASE_URL`.
   2. Turn off **Connection pooling**. Copy the string into `DIRECT_URL`.
9. Open **Connect** for the `test` branch and the `devws_test` database. Turn off **Connection pooling**. Copy the string into `TEST_DATABASE_URL`.

   In each of the three strings, change `sslmode=require` to `sslmode=verify-full`. The `pg` driver then checks the server certificate and host name. `pg` v9 will make `sslmode=require` weaker.

10. Apply the migrations to the development database:

    ```sh
    pnpm --filter @devws/web db:deploy
    ```

11. Apply the migrations to the test database:

    ```sh
    pnpm --filter @devws/web db:test:deploy
    ```

12. Run the integration tests:

    ```sh
    pnpm test:integration
    ```

## Commands (Implemented, v0.0.2)

Run these commands from the repository root with `pnpm --filter @devws/web <command>`.

| Command          | Purpose                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `db:generate`    | Generate the Prisma client. `pnpm install` also does this (`postinstall`).                                                      |
| `db:validate`    | Validate `schema.prisma`.                                                                                                       |
| `db:migrate`     | Make a new migration from schema changes and apply it to the development database. Use `--create-only` to review the SQL first. |
| `db:deploy`      | Apply the migrations to the development database.                                                                               |
| `db:status`      | Show the migration status of the development database.                                                                          |
| `db:test:deploy` | Apply the migrations to the test database.                                                                                      |

## Migration strategy (Implemented, v0.0.2)

- Migrations are SQL files in `apps/web/prisma/migrations/`. Git tracks them.
- Do not change a migration after it is applied to a shared database. Make a new migration.
- Make migrations with `db:migrate --create-only`, read the SQL, then apply it.
- Some constraints are added with manual SQL because the Prisma schema cannot express them (see "Manual constraints"). Prisma does not detect these objects as drift. A generated migration must not drop them.
- Migrations are forward-only. Breaking changes use expand-and-contract over two releases.
- (Planned, v0.0.7) A controlled CI job applies the migrations before deployment. The application never applies migrations at startup.

## Schema (Implemented, v0.0.2)

| Table             | Purpose                                                   | Keys and constraints                                                                                        |
| ----------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `User`            | Identity. Better Auth owns the core fields (from v0.0.3). | PK `id`; unique `email`                                                                                     |
| `UserPreferences` | Timezone and currency of a user                           | PK and FK `userId` → `User` (cascade); currency check                                                       |
| `Workspace`       | Personal or team environment                              | PK `id`; unique `slug`; FK `ownerId` → `User` (restrict); index `ownerId`; one PERSONAL workspace per owner |
| `WorkspaceMember` | Membership and role of a user in a workspace              | PK `(workspaceId, userId)`; FK `workspaceId` (cascade), FK `userId` (cascade); index `userId`               |

Enums: `WorkspaceType` (`PERSONAL`, `TEAM`), `WorkspaceRole` (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`).

The authentication tables `Session`, `Account` and `Verification` are added in v0.0.3.

### Manual constraints

| Name                                     | Rule                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------- |
| `workspace_one_personal_per_owner`       | Partial unique index on `Workspace(ownerId) WHERE type = 'PERSONAL'` |
| `UserPreferences_currency_iso4217_check` | `currency` must be three upper-case letters                          |

## Conventions

| Data                                | Representation                                                                                            | Status        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------- |
| Identifiers                         | UUIDv7, generated by the application (`@default(uuid(7)) @db.Uuid`)                                       | Implemented   |
| Timestamps                          | `timestamptz(3)`, stored in UTC                                                                           | Implemented   |
| Foreign keys                        | Always declared, always indexed, `onDelete` always explicit                                               | Implemented   |
| Timezone                            | IANA identifier (for example `Europe/Sofia`)                                                              | Implemented   |
| Currency                            | ISO 4217 alphabetic code                                                                                  | Implemented   |
| Workspace ownership of data         | Every workspace-owned table has an indexed `workspaceId`                                                  | Planned, v0.1 |
| Hourly rates                        | `Decimal(19,4)`                                                                                           | Planned, v0.1 |
| Intermediate financial calculations | Decimal with more precision. Do not use JavaScript floating-point numbers.                                | Planned, v0.1 |
| Final monetary amounts              | Round to the minor units of the currency (ISO 4217 exponent). Not all currencies have two decimal places. | Planned, v0.1 |
| Durations                           | Integer seconds                                                                                           | Planned, v0.1 |
| One active work session per user    | Partial unique index on the open sessions of a user                                                       | Planned, v0.1 |

## Invariants

### Workspace ownership

The owner is stored in `Workspace.ownerId`, and as a `WorkspaceMember` row with role `OWNER`. These rules apply:

1. The user in `Workspace.ownerId` always has an `OWNER` membership in that workspace.
2. A change of ownership changes `ownerId` and the memberships in one transaction.
3. No operation removes the membership of the owner.
4. The ownership of a personal workspace cannot be transferred.

Status: v0.0 has no operation that changes ownership or removes members. The personal workspace bootstrap (v0.0.3) creates the workspace and the owner membership in one transaction.
