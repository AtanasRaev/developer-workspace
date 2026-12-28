# Database

This document describes the database setup, the schema, the conventions and the invariants.

## Connection (Implemented, v0.0.2)

| Item          | Value                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Database      | PostgreSQL. Neon is the host. The application does not depend on Neon.                                                                |
| ORM           | Prisma 7.10.1 (`prisma-client` generator, output in `apps/web/src/generated/prisma`, not in Git)                                      |
| Driver        | `@prisma/adapter-pg` with `pg`. This is a standard PostgreSQL driver, so self-hosted PostgreSQL also works.                           |
| Configuration | `apps/web/prisma.config.ts`                                                                                                           |
| Client        | `getDb()` in `apps/web/src/lib/db.ts`. One client per server instance. The client is made on first use.                               |
| Pool          | `pg` pool with `connectionTimeoutMillis: 5000` (`CONNECTION_TIMEOUT_MS`) and `query_timeout: 10000` (`QUERY_TIMEOUT_MS`), from v0.0.4 |

Prisma 7 does not use `url` or `directUrl` in `schema.prisma`. The connection URLs are set as follows:

| Variable            | Connection                        | Used by                                            |
| ------------------- | --------------------------------- | -------------------------------------------------- |
| `DATABASE_URL`      | Pooled (Neon host with `-pooler`) | The application at runtime (`getDb()`)             |
| `DIRECT_URL`        | Direct                            | Prisma CLI migrate commands (development database) |
| `TEST_DATABASE_URL` | Direct                            | Integration tests and `pnpm db:test:deploy`        |

`DB_TARGET=test` sets the Prisma CLI to `TEST_DATABASE_URL`. The default target is `development`. Other values stop the Prisma CLI.

The server validates `DATABASE_URL` when `getDb()` runs for the first time (`apps/web/src/lib/env/server.ts`). `prisma generate` and `next build` do not need database variables.

The application, Prisma CLI, scripts, and test helpers set the session time zone to UTC when they connect.

The pool stops the attempt to open a new connection after 5000 ms. Without this limit, `pg` waits without end when the database cannot be reached, and requests wait in the pool. `/api/v1/ready` has its own limit of 2000 ms (see [docs/api.md](api.md)).

`pg` stops the wait for the result of one query after 10000 ms (`query_timeout`). Without this limit, a database that accepts connections but does not answer keeps each caller waiting without end. The limit is longer than the readiness limit, so `/api/v1/ready` gives its own `503` first. It is a client limit only: `pg` returns an error to the caller, but the database server can continue to run the query, and the connection can stay busy until the server answers. The project does not set a server `statement_timeout`.

## Application runtime grants (Implemented, v0.8)

The Docker Compose migration service and the hosted development role setup use the same table and column grants for `devws_app_runtime`. The runtime uses `Account` to add and read password login records. It uses `UserPreferences` to add and read the initial preference record. These tables grant `SELECT` and `INSERT` to the runtime.

The runtime can select, insert, update, and delete rows in `AuthEmailToken`. It can update only `password` and `updatedAt` in `Account`. Self-host and production grant scripts use the same grant list. Team invitation codes use `AccountEmailVerification`.

On each Compose startup, the migration service removes routine and sequence grants in the `public` schema from `PUBLIC` and the runtime role. It gives the runtime permission to call the two timer overlap functions. It also removes default grants on routines and sequences for objects that the migration operator creates. Direct grants to the worker and webhook roles stay in effect. Setup stops if it finds an unexpected routine, sequence, or default grant.

## Environments (Implemented, v0.0.2)

| Environment                                    | Database                                       | Database name |
| ---------------------------------------------- | ---------------------------------------------- | ------------- |
| Development (local and, from v0.0.7, deployed) | Neon branch `development`                      | `devws_dev`   |
| Testing (local)                                | Neon branch `test`                             | `devws_test`  |
| Testing (CI, from v0.0.7)                      | PostgreSQL service container, new for each run | `devws_test`  |
| Production                                     | Separate Neon project                          | `devws_prod`  |

Production uses separate [database roles](deployment.md#1-create-the-production-database-and-roles-implemented-procedure) for migrations, the app and backups. The [v1.0.0 deployment](roadmap.md#v100-release-and-production-deployment-implemented) applied the Stripe billing and Herdr observation ID migrations.

### Test database guard

Automated tests and `DB_TARGET=test` Prisma CLI commands must not change development or production data. `apps/web/prisma/db-target-guard.ts` does these checks:

1. `TEST_DATABASE_URL` must be set.
2. `TEST_DATABASE_URL`, `DATABASE_URL` and `DIRECT_URL` must be valid `postgres://` or `postgresql://` URLs. Each URL must have these parts:
   - A host. Without a host, the driver uses `PGHOST` or a local socket, and the guard cannot compare it.
   - A path with exactly one segment, for example `/devws_test`. The driver uses only the first segment as the database name. Thus the guard rejects `/devws_dev/x_test`, `/devws_dev//x_test` and a name that contains an encoded `/` (`%2F`).
3. The query string of each URL must not contain `host`, `hostaddr`, `port`, `user`, `password`, `dbname` or `database`. The `options` parameter must not contain `endpoint=` or `project=`. The password must not start with `endpoint=`. These values can change the server, user, database or Neon endpoint that the driver uses. Other parameters, for example `sslmode` and `channel_binding`, are permitted.
4. The database name in `TEST_DATABASE_URL` must end with `_test`.
5. `TEST_DATABASE_URL` must not point to the same host, port and database as `DATABASE_URL` or `DIRECT_URL`. Before the guard compares the URLs, it normalizes them:
   - It decodes percent-encoded database names.
   - It changes the host to lowercase and removes one trailing dot.
   - For hosts that end with `.neon.tech`, it removes `-pooler` from the first part of the host. Thus the pooled and the direct host of one Neon endpoint are equal.
   - It uses port `5432` when the URL has no port.
6. `TEST_DATABASE_URL` must contain a user name. Without a user name, the driver uses `PGUSER` or the operating system user. The user name must be different from the user name in `DATABASE_URL` and `DIRECT_URL`. If `DATABASE_URL` or `DIRECT_URL` has no user name, the guard does not compare the user names for that URL.
7. Before it deletes data, the test reads `current_database()` from the server. The name must end with `_test`.

After check 7, `resetTestDatabase` (`apps/web/tests/setup/reset-db.ts`) truncates all application tables. This includes the authentication tables `Session`, `Account`, `Verification` and `RateLimit` (from v0.0.3).

The error messages do not show URLs, hosts, user names or passwords.

Known limit: the guard does not use DNS. It cannot find two different names for one server, for example `127.0.0.1` and `localhost`. Checks 4 and 7 give the primary protection.

If a check fails, the tests stop before they change data. Integration tests set `DATABASE_URL` to `TEST_DATABASE_URL`.

The same guard (checks 1 to 6) runs in `apps/web/prisma.config.ts` when `DB_TARGET=test`. It runs before each Prisma CLI command, for example `pnpm --filter @devws/web db:test:deploy`. If a check fails, the command stops before it connects to a database.

## Neon setup (do this one time)

You do these steps in the Neon console. Do not paste connection strings or passwords into chat or into files that Git tracks.

1. Create a Neon project. Name: `developer-workspace`. Use PostgreSQL 17. Select a region near you (for example AWS Europe Central, Frankfurt).
2. Do not use the default branch (`main` or `production`). Keep it empty. It is reserved for production (v0.8).
3. Create a branch `development` from the default branch.
4. Create a branch `test` from the default branch.
5. On the `development` branch, create the database `devws_dev`.
6. Make a strong password for the test role. Run this command on your computer:

   ```sh
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

   Do not use this password for a different role or branch.

7. In the Neon console, open the **SQL Editor**. Select the `test` branch and the `neondb` database. Make sure that the branch is `test`. Run this SQL. Replace `<TEST_PASSWORD>` with the password from step 6:

   ```sql
   CREATE ROLE devws_test_owner LOGIN PASSWORD '<TEST_PASSWORD>';
   GRANT devws_test_owner TO neondb_owner;
   CREATE DATABASE devws_test OWNER devws_test_owner;
   ```

   The role `devws_test_owner` exists only on the `test` branch. It cannot connect to the `development` branch. Use SQL to create this role. A role that you create in the Neon console gets the `neon_superuser` role, and the test role must not have it. On PostgreSQL 16 and later, `neondb_owner` must be a member of the role before it can create a database for that role. If a database `devws_test` already exists, run `DROP DATABASE devws_test;` before `CREATE DATABASE`.

8. Copy `apps/web/.env.example` to `apps/web/.env`.
9. In the Neon console, open **Connect** for the `development` branch and the `devws_dev` database.
   1. Turn on **Connection pooling**. Copy the string into `DATABASE_URL`.
   2. Turn off **Connection pooling**. Copy the string into `DIRECT_URL`.
10. Open **Connect** for the `test` branch and the `devws_test` database. Turn off **Connection pooling**. Copy the string into `TEST_DATABASE_URL`. Then change the user name in `TEST_DATABASE_URL` from `neondb_owner` to `devws_test_owner`. Change the password to the password from step 6. Do not put the `neondb_owner` credentials into `TEST_DATABASE_URL`.

    In each of the three strings, change `sslmode=require` to `sslmode=verify-full`. The `pg` driver then checks the server certificate and host name. `pg` v9 will make `sslmode=require` weaker.

11. Make sure that the test credentials cannot connect to the development database. Do this step before you apply migrations or run tests. You need `psql` 16 or later (libpq 16 or later). Replace `<DIRECT_URL host>` with the host from `DIRECT_URL`. Run this command:

    ```sh
    psql "postgresql://devws_test_owner@<DIRECT_URL host>/devws_dev?sslmode=verify-full&sslrootcert=system" -c "SELECT 1"
    ```

    `sslrootcert=system` tells `psql` to use the CA certificates of the operating system. Without it, `psql` can stop with `root certificate file ... does not exist` before it sends the password.

    When `psql` asks for the password, type the password from step 6. Do not put the password in the command.

    - Expected result: the connection fails with `password authentication failed for user "devws_test_owner"` (SQLSTATE `28P01`). Continue with step 12.
    - If the command connects and shows a result, stop. The test credentials work on the development database. Do steps 6 and 7 again, then do this step again.

12. Apply the migrations to the development database:

    ```sh
    pnpm --filter @devws/web db:deploy
    ```

13. Apply the migrations to the test database:

    ```sh
    pnpm --filter @devws/web db:test:deploy
    ```

14. Run the integration tests:

    ```sh
    pnpm test:integration
    ```

> **Warning:** Do not use **Reset from parent** on the `test` branch. Do not delete and create the `test` branch again. These actions remove the role `devws_test_owner` and the database `devws_test`. If you do one of these actions, do steps 6, 7, 10, 11, 13 and 14 again.

## Commands (Implemented, v0.0.2)

Run these commands from the repository root with `pnpm --filter @devws/web <command>`.

| Command               | Purpose                                                                                                                                                   |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db:generate`         | Generate the Prisma client. `pnpm install` also does this (`postinstall`).                                                                                |
| `db:validate`         | Validate `schema.prisma`.                                                                                                                                 |
| `db:migrate`          | Make a new migration from schema changes and apply it to the development database. Use `--create-only` to review the SQL first.                           |
| `db:deploy`           | Apply the migrations to the development database.                                                                                                         |
| `db:status`           | Show the migration status of the development database.                                                                                                    |
| `db:test:deploy`      | Apply the migrations to the test database.                                                                                                                |
| `db:check-migrations` | Migration compatibility check (v0.0.7): `--base <git-ref>` or `--database` (reads `DIRECT_URL`, read-only). Refer to [docs/deployment.md](deployment.md). |

## Migration strategy (Implemented, v0.0.2)

- Migrations are SQL files in `apps/web/prisma/migrations/`. Git tracks them.
- Do not change a migration after it is applied to a shared database. Make a new migration.
- Make migrations with `db:migrate --create-only`, read the SQL, then apply it.
- Some constraints are added with manual SQL because the Prisma schema cannot express them (see "Manual constraints"). Prisma does not detect these objects as drift. A generated migration must not drop them.
- Migrations are forward-only. Breaking changes use expand-and-contract over two releases.
- (Implemented, v0.0.6) `apps/web/tests/integration/fresh-migration.test.ts` applies all migrations to a new, empty schema in the test database and then drops the schema. Refer to [docs/testing.md](testing.md).
- (Implemented, v0.0.7) The deploy workflow (`.github/workflows/deploy-dev.yml`) applies the migrations to Neon `development` before it deploys the app. The application never applies migrations at startup. Refer to [docs/deployment.md](deployment.md).
- (Implemented, v0.0.7) Before the deploy workflow applies a migration, `pnpm --filter @devws/web db:check-migrations --database` checks it. A new migration with `DROP`, `RENAME` or `ALTER ... TYPE` needs the line `-- expand-contract-approved`. A changed applied migration stops the deployment. CI does the same check for each pull request (`--base`). Refer to "Migration policy" in [docs/deployment.md](deployment.md).
- (Implemented, v0.0.7) CI applies all migrations to a new, empty PostgreSQL service container for each run.

### Migrations (Implemented, v0.0.2 and v0.0.3)

| Migration                          | Version           | Content                                                                                     |
| ---------------------------------- | ----------------- | ------------------------------------------------------------------------------------------- |
| `20261130170000_init`              | v0.0.2            | `User`, `UserPreferences`, `Workspace`, `WorkspaceMember`, enums and the manual constraints |
| `20261130200000_auth`              | v0.0.3            | `Session`, `Account`, `Verification`, `RateLimit`, their indexes and foreign keys           |
| `20261202120000_projects`          | v0.1 first slice  | `Project`, `ProjectRate`, currency enum, indexes, and constraints                           |
| `20261202130000_tasks`             | v0.1 second slice | `Task`, task enums, indexes, and constraints                                                |
| `20261202220000_manual_time`       | v0.1 third slice  | `TimeEntry`, indexes, and constraints                                                       |
| `20261203120000_project_timers`    | v0.1 fourth slice | Timer, interval, and receipt tables and write guards                                        |
| `20261204120000_billable_earnings` | v0.1 sixth slice  | Billing choices, price segments, a rate lookup index, and a price coverage guard            |

### Client records and project assignment (Implemented, v0.6 second slice)

- Migration `20261215120000_project_clients` adds `Client` and the nullable `Project.clientId` column. Existing projects keep their data and start with a null client ID. The earlier app can still use the schema after the migration.
- The client's only business field is its display name. The API validates the name before it writes the record.
- The foreign key from `Project(workspaceId, clientId)` to `Client(workspaceId, id)` permits a null client ID. It rejects a reference to a client in a different workspace. Both column pairs have indexes.
- If `devws_app_runtime` exists, the migration grants it SELECT and INSERT on `Client` and UPDATE on `name` and `updatedAt`. The role setup script grants the same access when it makes a new role.

### Project budgets (Implemented, v0.6 third slice)

Migration `20261215130000_project_budgets` adds nullable `budgetAmount` and `budgetCurrency` columns to `Project`. Existing rows keep their data and start with both columns set to null. The previous app can continue to read and write projects.

`budgetAmount` uses `DECIMAL(17, 2)`. `budgetCurrency` uses the existing `ProjectCurrency` enum. Check constraints require both values or two nulls. A saved amount must be positive and cannot be NaN. JPY and KRW require whole amounts. The API checks precision before the database write.

The migration adds no tables and changes no grants. The runtime uses its existing access to `Project`. The application checks current workspace ownership before it reads or writes a budget.

### Make a migration without a database (Implemented, v0.0.3)

This method does not need a database connection. v0.0.3 used it for `20261130200000_auth`. Do these steps in `apps/web`:

1. Keep a copy of the previous `prisma/schema.prisma`.
2. Change `prisma/schema.prisma`.
3. Make the SQL:

   ```sh
   pnpm exec prisma migrate diff --from-schema <previous schema> --to-schema prisma/schema.prisma --script
   ```

4. Put the output into `prisma/migrations/<timestamp>_<name>/migration.sql`.
5. Read the SQL. Make sure that it does not drop the manual constraints.
6. Apply the migration with `db:deploy` and `db:test:deploy`.

## Schema (Implemented, v0.0.2 and v0.0.3)

| Table             | Purpose                                                                             | Keys and constraints                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `User`            | Identity. Better Auth owns the core fields (v0.0.3).                                | PK `id`; unique `email`                                                                                     |
| `UserPreferences` | Time zone, currency and appearance of a user                                        | PK and FK `userId` → `User` (cascade); currency check                                                       |
| `Workspace`       | Personal or team environment                                                        | PK `id`; unique `slug`; FK `ownerId` → `User` (restrict); index `ownerId`; one PERSONAL workspace per owner |
| `WorkspaceMember` | Membership and role of a user in a workspace                                        | PK `(workspaceId, userId)`; FK `workspaceId` (cascade), FK `userId` (cascade); index `userId`               |
| `Session`         | Login session. Better Auth owns it (v0.0.3).                                        | PK `id`; unique `token`; FK `userId` → `User` (cascade); index `userId`                                     |
| `Account`         | Credential account. Better Auth owns it (v0.0.3). `password` holds the scrypt hash. | PK `id`; FK `userId` → `User` (cascade); index `userId`                                                     |
| `Verification`    | Legacy Better Auth verification table.                                              | PK `id`; index `identifier`                                                                                 |
| `RateLimit`       | Rate-limit counters. Better Auth owns it (v0.0.3). `key` is `<ip>\|<path>`.         | PK `id`; unique `key`                                                                                       |

Enums: `WorkspaceType` (`PERSONAL`, `TEAM`), `WorkspaceRole` (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`).

### Authentication tables (Implemented, v0.0.3)

- Better Auth reads and writes `User`, `Session`, `Account`, `Verification` and `RateLimit` through the Prisma adapter. Do not change these tables without a check against Better Auth 1.7.31.
- Better Auth stores `User.email` in lower case.
- Prisma makes the ids of the authentication tables with `@default(uuid(7))`. Better Auth does not make the ids (`generateId: "uuid"`).
- `RateLimit.lastRequest` is a `BIGINT` with the time in epoch milliseconds. Better Auth uses this format. This column is an exception to the `timestamptz(3)` convention.
- GitHub requests also use `RateLimit`, for example with the keys `github|list|<userId>` and `github|graphql|<appId>|<installationId>`. See [their rules](#github-list-permissions-implemented-g3-part-1).
- `RateLimit` has no foreign key. When a counter starts a new window, Better Auth deletes the rows that are older than the longest rate-limit window.
- Refer to [docs/security.md](security.md) for the sessions, the rate limits and the registration rules.

### Manual constraints

| Name                                     | Rule                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------- |
| `workspace_one_personal_per_owner`       | Partial unique index on `Workspace(ownerId) WHERE type = 'PERSONAL'` |
| `UserPreferences_currency_iso4217_check` | `currency` must be three upper-case letters                          |

### Projects and hourly rates (Implemented, v0.1 first slice)

- The migration adds the `Project` and `ProjectRate` tables. It adds a PostgreSQL enum for the supported rate currencies. It does not update existing rows.
- Both tables have an index that starts with `workspaceId`. The rate table has a foreign key on `(workspaceId, projectId)`.
- A project has a unique creation key in its workspace. Each edit checks the active state and the expected revision in the update. A rate change increments the project revision and adds the history row in one transaction.
- The database checks for a nonnegative project revision, a positive rate revision, and a nonnegative rate amount. Rates use `Decimal(19,4)`. The server reads the database clock after it advances the project revision. Project revisions determine the history order when effective times are equal.
- Renaming and archiving affect only the project row. The rate history remains available for archived projects. Refer to the [approved slice](projects-slice.md) for the supported currencies and retry rules.

### Project colors and icons (Implemented, P6a)

The migration `20261228200000_project_marks` adds two nullable text columns to `Project`. Existing rows keep all their data. Both new fields are null until the Owner saves a value. The database stores no calculated defaults.

`Project_color_check` and `Project_icon_check` accept only null or a value from the [API lists](api.md#project-colors-and-icons-implemented-p6a). The checks use the `C` collation. The first migration uses `NOT VALID`. The separate migration `20261228201000_validate_project_marks` validates both checks. Each migration sets a two-second lock timeout.

The hosted and self-hosted runtime roles have `SELECT`, `INSERT` and `UPDATE` on the table. These permissions apply to both new columns. No grant changes are necessary.

### Project tasks (Implemented, v0.1 second slice)

- The migration adds the `Task` table and the type, priority, and status enums. It does not update existing rows.
- The composite foreign key keeps a task in the workspace of its project. The task list index and unique creation key both start with the workspace ID and project ID.
- A task revision starts at 0. Task writes check that the project is active in the same transaction. The parent row lock blocks a concurrent archive until the task write ends. A task edit also checks the task revision before it writes.
- An archived project keeps its tasks available for reading. Refer to the [approved slice](tasks-slice.md) for the task rules.

### Manual time entries (Implemented, v0.1 third slice)

- The migration adds the `TimeEntry` table. It does not update existing rows. A composite foreign key keeps each entry in the workspace of its project. The table has indexes for the project list and workspace overlap checks.
- Start and end are UTC instants at whole-second precision. The database checks their precision and order. The API calculates duration in whole seconds from the saved instants.
- Each write locks its authorized Personal workspace row, then the scoped project row. The workspace lock serializes time writes across projects. The project lock coordinates writes with archiving. The API checks for overlaps after it obtains both locks. This includes entries in archived projects.
- A creation key is unique in its project. A correction checks the entry revision, and a successful change increases the revision. Refer to the [approved slice](manual-time-slice.md) for the interval and retry rules.

### Project timers (Implemented, v0.1 fourth slice)

- `ProjectTimer` has one row per workspace after its first start. It keeps the revision for stale requests after a stop. `ProjectTimerSegment` keeps the closed intervals of an unfinished timer. `ProjectTimerRequest` keeps a receipt for each successful request.
- Time writes and project archives use the workspace lock before the project lock. A stop saves separate `TimeEntry` rows, clears the timer reservations, and saves the request receipt in one transaction.
- The additive migration keeps prior data. It installs guards for manual time writes and project archives from the previous build. Refer to the [approved slice](project-timers-slice.md) for the lock and compatibility rules.

### Account email verification (Implemented, v0.4)

- The additive migration `20261212130000_account_email_verification` adds one challenge row per account. The row can also record a completed verification. The migration does not verify any existing account.
- Migration `20261217130000_address_bound_auth` adds `User.addressVersion` and `AuthEmailToken`. The app uses the saved address for mail delivery. An address change increases the version, clears the verification flag, deletes challenges, tokens and sessions, and revokes terminal tokens and Herdr devices. The trigger uses the caller's privileges. It fixes the function search path and uses the schema of the User table. The function has no PUBLIC execution grant.
- Keep the table, trigger, and accepted memberships if you restore an earlier app build. Restore a build from before Team invitations if you must roll back both changes.

### Team invitations (Implemented, v0.4)

- The additive migration `20261212120000_team_invitations` creates `TeamInvitation`. It keeps the Team, issuing owner, invitee account, normalized email, and lifecycle timestamps. Only active invitations appear in the app. User and workspace deletion follows the foreign keys and removes related invitations.
- The Team row lock serializes issue, revoke, and accept. Acceptance also locks the recipient's account to check its current verified address. The membership and the acceptance timestamp commit together.
- The migration grants SELECT and INSERT on the new table and UPDATE only on the acceptance and revocation timestamps if `devws_app_runtime` exists. A fresh role setup includes the same grants. The receiver and ingest owner get no grants on this table.
- An earlier build can use the expanded schema. Keep the table, timestamps, and accepted memberships when you roll back. The earlier build does not process invitations. Roll back the application only.

### Team member removal (Implemented, v0.4)

- The migration `20261212140000_team_member_removal` adds a membership version. Existing memberships have a null version. The database gives each new membership a random UUID, including when a former Member joins again.
- The migration grants DELETE on `WorkspaceMember` to an existing `devws_app_runtime` role. A fresh role setup includes this grant. The migration gives no additional access to the webhook roles.
- The API checks Team ownership and deletes only the selected Member record. The Team row lock serializes removal with invitation changes. The accepted invitation stays in the database.
- To roll back, restore the previous app build. Keep the migration record and existing data. The previous build does not use this grant.

### Team task assignment (Implemented, v0.4)

- The migration adds the `TeamTaskAssignment` table. Its primary key permits one assignee for each task.
- The foreign keys keep the task and membership in the same workspace. When the database deletes the membership, it also deletes its assignments.
- Assignment and removal use the same Team row lock. Assignment also locks the project and checks that it is active.

### Team membership changes (Implemented, v0.4)

- Leave, removal, and transfer use the Team row lock. Transfer changes the Team owner and both roles in one transaction. It gives both memberships new versions.
- The migration `20261213130000_team_membership` adds `Task.completedAssignees`. Before the app deletes a membership, it saves the user ID and name for its Done tasks. The membership foreign key clears the active assignments.
- The membership migration grants `UPDATE ("ownerId")` on `Workspace` to an existing `devws_app_runtime` role. The GitHub Team migration adds `updatedAt`. Migration `20261228210000_team_name` adds only `UPDATE ("name")`. Fresh role setup gives the same three update permissions. The runtime cannot change `slug` or `type`.
- To roll back, restore the previous app build. Keep the migration and saved Team ownership. The previous build cannot show the saved task attribution or save new attribution during removal.

### Work status sharing preference (Implemented, v0.4)

The migration adds `WorkspaceMember.shareWorkStatus` with a default of `false`. Existing and new memberships start with sharing off. Membership deletion removes the preference. The migration uses the existing runtime permissions on `WorkspaceMember`.

### Work project sharing (Implemented in the repository)

Migration `20261222210000_shared_work_project` adds `WorkspaceMember.shareWorkProject` as `BOOLEAN NOT NULL DEFAULT false`. Each existing membership keeps its `shareWorkStatus` value. No membership starts with project sharing on. The check constraint `WorkspaceMember_project_requires_status` permits project sharing only when status sharing is on.

The server checks the membership version and clears both preferences in one update when the member turns off status sharing. Leaving the Team or removal deletes the membership. Both preferences start off if the member joins again.

After an application rollback, the previous version updates only `shareWorkStatus`. When this value changes from `true` to `false`, the trigger `WorkspaceMember_clear_work_project_sharing` sets `shareWorkProject` to `false` before PostgreSQL checks the row. This lets members stop sharing after a rollback. Turning on status sharing again does not restore project sharing.

PostgreSQL scans `WorkspaceMember` to validate the `CHECK` constraint. It holds an `ACCESS EXCLUSIVE` lock until the transaction ends. The 2 s `lock_timeout` limits only the wait for the lock. The scan can take longer.

### Team project timers (Implemented, v0.4)

- `TeamProjectTimer` keeps one state and revision for each user in a Team. `TeamProjectTimerSegment` keeps the closed intervals of an unfinished timer.
- Timer transitions, project archives, and membership changes take the Team workspace lock first. An archive fails if any member has an unfinished timer in that project. The second migration adds the foreign key for the current membership without a lock on the Workspace table. Before the app deletes a membership, it closes the timer and saves worked intervals as non-billable time in the same transaction.
- A stop saves `TimeEntry` rows, the completed timer session, and its receipt in one transaction. Entries from Team timers keep the user ID. Overlap checks compare entries and timers for the same user. Manual entries have no timer user ID and use the manual overlap checks.
- Team receipts keep a separate member request key. The receipt link in a completed session uses the internal request key. Personal timer records and receipts use their existing keys.
- The migration grants `SELECT, INSERT, UPDATE` on `TeamProjectTimer` and `SELECT, INSERT, DELETE` on `TeamProjectTimerSegment` to an existing `devws_app_runtime` role. It also grants `EXECUTE` on `time_entry_overlaps_team_project_timer` to that role. New role setup includes the same grants.

### Completed session intervals (Implemented, S1)

Migration `20261228090000_time_entry_session` adds nullable `TimeEntry.completedSessionId` without a default. The foreign key includes the workspace and project IDs. It checks new writes immediately. The migration uses `NOT VALID` to avoid a scan under the initial lock. Migration `20261228091000_time_entry_session_index` builds `TimeEntry_session_idx` concurrently on workspace, project, session and start time. Migration `20261228092000_validate_time_entry_session` validates the foreign key separately. Both transactions use a two-second lock timeout.

If the index build fails, follow the [index recovery procedure](deployment.md#github-connection-migration-recovery-implemented-g1) for migration `20261228091000_time_entry_session_index` and index `TimeEntry_session_idx`. Check the migration checksum, the index definition and `indisvalid`. Stop for review if the index is valid or the definition differs. With approval, remove only the matching invalid index with `DROP INDEX CONCURRENTLY` outside a transaction. If the index is absent, skip removal. Resolve the failed migration as rolled back. Apply it again. Verify the migration record and index validity.

In S1 the runtime role can read and insert entries. It can update only `startsAt`, `endsAt`, `billable`, `revision` and `updatedAt`. The backup role keeps read access. The export omits the internal link. For rollback, keep the new migration service and replace only the web image. Older writers omit the link.

A start receipt has no interval IDs or exact start instant. A correction can change either end of an interval. A stop during a pause can follow the last interval. A matching end time cannot prove the full chain of entries. The migration leaves all earlier entries unlinked.

### Work session details (Implemented, S2)

Migration `20261228120000_work_session_details` adds nullable `taskId` and `description` to both timer tables, `CompletedTimerSession` and `TimeEntry`. Sessions get a nonnegative revision with a constant default of zero. No backfill is necessary. Composite foreign keys check the workspace, project and task together. Checks enforce a trimmed single line of 1 to 200 characters when present. Idle timers and entries linked to a session must have both fields null.

The first transaction adds the constraints with `NOT VALID`. Migration `20261228121000_validate_work_session_details` validates them separately. Both use a two-second lock timeout. Existing indexes restrict the checks to the workspace or project. The app has no individual task delete. A project deletion removes the dependent rows together. No new index is necessary.

The runtime role can update only `taskId`, `description` and `revision` on completed sessions. Entry updates gain only the two detail columns. Role setup removes prior broad grants on each run. The backup role retains read access.

For an application rollback, keep the expanded schema and the current migration service. You can restore the previous server while timers run. A web stop, a terminal stop or a Team member removal still saves the time. **The previous server loses the task and description for that run.** Previously saved sessions keep their details.

The trigger function `clear_previous_timer_details()` runs before an update of `projectId` on either timer table. If the project changes or becomes null and both details stay unchanged, the trigger clears both fields. This prevents a later project from inheriting the details. The current server reads the details before it clears the timer. It saves them on the session in the same transaction. The idle checks still apply.

### Online presence (Implemented, v0.4)

`WorkspaceMember` stores the sharing setting and one nullable expiry value. The database clock sets the expiry. The online list excludes expired values. An activity request replaces the value for that membership. Turning sharing off clears the value. Deleting a membership removes both values. The app saves no activity history.

### Team last active (Implemented, T2)

Migration `20261228190000_team_last_active` adds `WorkspaceMember.shareLastActive` with a constant default of false and nullable `lastActiveHour` of type `timestamptz(3)`. Existing rows have no saved hour. The migration copies no presence data. One check requires a null hour without consent. The other permits only finite UTC hour boundaries. Migration `20261228191000_validate_team_last_active` validates both checks after the first transaction releases its exclusive lock. Each migration limits the lock wait to two seconds.

The runtime role keeps its previous access to the existing columns. The migration and role setup replace table grants for SELECT, INSERT and UPDATE with column grants. Only SELECT and UPDATE apply to the two new columns. New memberships use the defaults. The DELETE grant stays in effect.

The activity update uses the database statement time. It checks the membership version and consent again. It writes the UTC hour only if the saved hour is absent or earlier. Disabling sharing clears the hour in the same update. A departure or removal deletes the row. A transfer keeps the row and its settings.

Apply both migrations before the new server. For rollback, keep the migration service and grants. The previous server can still write online presence. It does not record last active signals.

## Conventions

| Data                                        | Representation                                                                                                                            | Status                         |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Identifiers                                 | UUIDv7, generated by the application (`@default(uuid(7)) @db.Uuid`)                                                                       | Implemented                    |
| Timestamps                                  | `timestamptz(3)`, stored in UTC. Exception: `RateLimit.lastRequest` (epoch milliseconds).                                                 | Implemented                    |
| Foreign keys                                | Always declared, always indexed, `onDelete` always explicit                                                                               | Implemented                    |
| Timezone                                    | IANA identifier (for example `Europe/Sofia`)                                                                                              | Implemented                    |
| Currency                                    | ISO 4217 alphabetic code                                                                                                                  | Implemented                    |
| Workspace ownership of data                 | Every workspace-owned table has an indexed `workspaceId`                                                                                  | Implemented, v0.1 first slice  |
| Hourly rates                                | `Decimal(19,4)`                                                                                                                           | Implemented, v0.1 first slice  |
| Intermediate financial calculations         | Sum exact rate units multiplied by duration in seconds. Use integer arithmetic for rounding.                                              | Implemented, v0.1 sixth slice  |
| Final monetary amounts                      | Round each total to the minor unit of its currency (ISO 4217 exponent).                                                                   | Implemented, v0.1 sixth slice  |
| Durations                                   | Integer seconds                                                                                                                           | Implemented, v0.1 third slice  |
| One unfinished timer per Personal workspace | Primary key on `ProjectTimer.workspaceId`                                                                                                 | Implemented, v0.1 fourth slice |
| Workspace list query                        | Index on `WorkspaceMember(userId, workspaceId)` for `GET /api/v1/workspaces`. v0.0.4 uses the `userId` index and sorts. No migration now. | Planned, v0.1                  |

## Billable earnings (Implemented, v0.1 sixth slice)

- `TimeEntry.billable` is nullable. A null value means Unreviewed. The migration leaves existing entries in this state.
- `TimeEntryPriceSegment` has a foreign key to the entry in the same workspace. Each segment has whole-second bounds. It contains a decimal hourly rate, currency, and source rate revision, or three null values for time without a rate.
- The deferred coverage guard checks the final state after an entry write. Segments must cover the complete entry without gaps or overlaps when an entry is billable or when it retains snapshots.
- The writer keeps the workspace lock before it takes the project lock. It takes the project lock before it reads rate history. The rate lookup index uses workspace, project, effective timestamp, and revision.
- The timer stop saves its billing choice in the request receipt. An older stop receipt has a null choice. A retry of that stop treats the old choice as non-billable.
- See the [earnings design](billable-earnings-slice.md) for calculation rules and the [deployment runbook](deployment.md) for old-build compatibility.

## Invariants

### Workspace ownership

The owner is stored in `Workspace.ownerId`, and as a `WorkspaceMember` row with role `OWNER`. These rules apply:

1. The user in `Workspace.ownerId` always has an `OWNER` membership in that workspace.
2. A change of ownership changes `ownerId` and the memberships in one transaction.
3. No operation removes the membership of the owner.
4. The ownership of a personal workspace cannot be transferred.

Team ownership transfer is implemented in v0.4. The Personal workspace bootstrap (v0.0.3) creates the workspace and the Owner membership in one transaction.

## Personal workspace bootstrap (Implemented, v0.0.3)

`ensurePersonalWorkspace(userId)` in `apps/web/src/modules/identity/bootstrap.ts` makes sure that each user has a complete personal setup. Each attempt is one interactive transaction. The transaction does these steps:

1. It finds the `PERSONAL` workspace of the user. If there is none, it creates a workspace with the name `Personal` and the slug `p-<workspace id>`.
2. It creates the `OWNER` membership with `INSERT … ON CONFLICT DO NOTHING` (`createMany` with `skipDuplicates`).
3. If the owner has a membership with a different role, it changes the role back to `OWNER`.
4. It creates the `UserPreferences` row with `INSERT … ON CONFLICT DO NOTHING`. The database defaults set the time zone (`UTC`), currency (`EUR`) and appearance (`SYSTEM`).

Rules:

- The function is idempotent. A repeated call creates no rows. It creates missing rows again.
- When a concurrent call creates the personal workspace first, the transaction fails with a conflict on `workspace_one_personal_per_owner`. The function then runs the complete transaction again. It does a maximum of 3 attempts (`MAX_ATTEMPTS`).
- All other errors stop the function immediately. It does not try again.

Authentication runs the bootstrap after each session creation. The first verified sign-in creates the Personal workspace. If the bootstrap fails, the server logs one fixed message with the error code only. Sign-in remains available. The next authenticated `/api/v1` request repairs the setup (see below). The next sign-in also runs the bootstrap again.

### Repair in `requireAuth` (Implemented, v0.0.4)

`requireAuth()` (`apps/web/src/modules/workspaces/authorization.ts`) repairs a setup that is not complete. This occurs, for example, when the bootstrap in an authentication hook failed.

1. After the session check, `hasCompletePersonalSetup(userId)` runs one read-only query. The query checks that the `UserPreferences` row exists, and that a `PERSONAL` workspace of the user exists with an `OWNER` membership of the user.
2. When the result is false, `requireAuth` runs `ensurePersonalWorkspace(userId)`.
3. When the repair fails, `requireAuth` throws the error. The request fails with `500 INTERNAL_ERROR` (fail closed).

- A complete setup costs one query and no transaction.
- There is no cache. Each authenticated `/api/v1` request runs the check. Thus a record that is deleted is created again on the next request.
- `apps/web/tests/integration/authorization.test.ts` deletes the preferences and the membership, and makes sure that `requireAuth` creates them again without duplicates, also with 10 concurrent calls.

**Dependency on Prisma internals:** `isUniqueViolation` (`apps/web/src/lib/prisma-errors.ts`) finds the constraint name in internal Prisma error data (`meta.driverAdapterError.cause.constraint.index`). With a driver adapter, Prisma 7.10.1 does not set `meta.target`. A Prisma upgrade can change this data. `apps/web/tests/integration/prisma-errors.test.ts` finds such a change. If the detection fails, a concurrent bootstrap does not try again. The server logs the error, and the next authenticated request or sign-in repairs the setup.

## Invoice records (Implemented, v0.6 fourth slice)

- `Invoice` stores the project and client IDs and names at creation. It also stores the currency, total, and creation time. A draft has a null number and finalization time. A finalized invoice has both values.
- `InvoiceLine` stores the source entry ID and revision, the UTC work interval, the duration in seconds, the line amount, and the rate breakdown. The invoice supplies the line currency. Each saved rate segment has a four-place hourly rate, billable seconds, and an amount. The database requires at least one segment. The segment durations and amounts must add to the line duration and amount. The primary key of `InvoiceLine` makes each source entry ID unique in its workspace.
- The server writes the draft and all lines in one transaction. Each line claims its source entry. The line has no foreign key to the source entry. Corrections and deletions of time entries can continue. They cannot change the saved lines or release a claim. Deleting a draft deletes its lines in the same transaction. Finalized claims remain with the invoice. The foreign keys permit administrative deletion of the entire workspace.
- Multiply each saved rate by its duration in seconds. Add the exact products and divide by 3,600. Round the total half up to the currency minor unit. For JPY and KRW, use whole units. For the other supported currencies, use two decimal places. For each segment, subtract the previous rounded running total from the new rounded running total. Use work start time, then source entry ID, to order the lines. Use start time to order the segments in each line. The line amounts add to the saved total.
- The server holds the workspace row lock for invoice writes. Finalization assigns the next number in the workspace, starting at 1. The unique index on the workspace ID and invoice number also checks uniqueness. Each line insert or text update writes a new version of its draft row. Finalization locks that row and checks the line count and total. PostgreSQL rejects finalization if a repeatable-read transaction has an older version of the row. A retry returns the saved invoice with the same number and time. The database prevents changes to finalized invoices and their lines.
- The migration creates two tables, foreign keys, indexes, and state guards. It changes no existing columns or rows. It removes table grants from PUBLIC and non-owner default grantees. The runtime can select, insert, and delete invoices. It can update only `number`, `finalizedAt` and `dueDate`. It can select and insert invoice lines. It can update only `InvoiceLine.text` on a draft. The database removes draft lines through the foreign key.

### Invoice due dates (Implemented, F2)

The migration adds `Invoice.dueDate` as a nullable `date` with no default. All existing invoices keep their values and have a null due date. The lock wait limit is two seconds. The migration releases the exclusive lock before it validates the check constraint. It adds only the column grant for updates to `dueDate`.

The server locks the workspace before it changes the due date or finalizes the invoice. The state guard permits a change to the due date alone on a draft. Finalization changes only `number` and `finalizedAt`. The database rejects a due date earlier than the UTC date of `finalizedAt` minus one day. This limit permits local dates west of UTC. The server checks the exact local day with the database time that it saves as `finalizedAt`.

The server calculates `overdue` from the balance, the due date and the current Owner's local day. It reads the time zone and payments in the same repeatable read transaction. The database does not store the flag.

The database also limits due dates to 0001-01-01 through 9999-12-31. A separate migration validates this constraint. If you roll back to a server from before F2, keep the migrations. That server does not check the local day. Do not finalize drafts with a due date until the new server runs again.

### Invoice line text (Implemented, F2b)

Apply the migrations before the server update. The first line migration adds nullable `InvoiceLine.text` without a default or a table rewrite. The next migration validates the constraint. Each migration limits the lock wait to two seconds. The constraint permits one trimmed line without control characters. It uses the project name limit of 200 Unicode code points. This also permits all task titles of up to 200 UTF-16 code units.

The server saves the default with the draft. It locks the workspace for edits and finalization. The line guard permits a change to the text alone on a draft. It writes a new version of the parent row to prevent finalization from an older snapshot. Finalization freezes the saved text without a new lookup. Earlier servers can create and finalize lines with null text. Keep the migrations on rollback. An earlier server does not show saved line text.

## Manual invoice payments (Implemented, v0.6 fifth slice)

- `InvoicePayment` stores the positive amount in the invoice currency, the calendar date, the request ID, and the UTC recording time. The request ID is unique within the invoice.
- `InvoicePaymentReversal` stores the original payment ID and the UTC recording time. Its foreign key points to a payment in the same workspace and invoice. The database permits one reversal per payment. The original payment supplies the full reversal amount.
- The database generates a UUID for each payment and reversal. It reserves the UUID in `InvoicePaymentRecordId` in the same transaction. The primary key of that table makes each record ID unique across both record types and all workspaces. The runtime has no access to the table.
- The server checks current workspace ownership and locks the workspace first. The database locks the invoice for each payment or reversal and requires a finalized invoice. The lock makes writes for the same invoice run one at a time. Each write creates a new version of the invoice row with the same values. PostgreSQL rejects a concurrent write that uses an earlier repeatable-read snapshot.
- The database checks the scale of the submitted payment amount. JPY and KRW require whole units. Other currencies permit at most two decimal places. The database rejects excess decimal places. After it locks the invoice, the database checks that the net amount paid is between zero and the invoice total.
- The payment foreign keys prevent deletion of an invoice with payments and deletion of a payment with a reversal. This also prevents deletion of a workspace that contains an invoice with payments.
- The net amount paid is the sum of payments that have no reversal. The outstanding balance is the saved invoice total minus the net amount paid. A zero balance gives **Paid**, including when the invoice total is zero. A positive balance with no net payment gives **Unpaid**. A positive balance with a net payment gives **Partially paid**.
- The migration adds three tables and changes no saved invoice totals. It removes grants from PUBLIC and non-owner default grantees. It gives the runtime SELECT and INSERT on the payment and reversal tables. Only the owner has EXECUTE on the guards. The runtime keeps its existing grants on the invoice and workspace tables.

## Herdr devices and submissions (Implemented, v0.7 slice 3)

- The additive migration `20261215180000_herdr_device_intake` adds `HerdrDevice` and `HerdrSubmission`. PostgreSQL generates both record IDs. The device points to the enrolling membership. The enrollment guard requires the current Personal owner. A submission points to its device in the same workspace. Removing the membership removes its enrollments and receipts.
- The intake transaction locks the device row and checks the credential digest, current membership, and revocation. Revocation takes the same lock. A submission trigger checks the scope and active state again. It checks the stream identity, sequence, and time bounds before it advances the device state. It records freshness only for a new valid heartbeat. The unique keys stop submission ID reuse and repeated stream positions.
- The migration removes grants to PUBLIC and other default grantees on the two new tables and the guard functions. The runtime can select and insert specified columns. The initial migration allows updates only to `HerdrDevice.revokedAt`. The submission trigger updates stream state with the function owner's authority. The migration changes no grant on `Workspace`, `WorkspaceMember`, or `RateLimit`. The role setup script includes the same grants for the new tables.
- To roll back, restore the previous application build. Keep the migration and its rows.

## Herdr device names (Implemented, B1)

Migration `20261226190000_herdr_device_names` adds a nullable text column without a default. Existing rows have a null name. The `NOT VALID` check applies to each insert and update without a scan of old rows. The migration sets a two-second lock timeout. It grants the runtime role `SELECT`, `INSERT` and `UPDATE` on the new column only. The previous application can still enroll and revoke devices. Keep the column if you roll back the application.

## Herdr agent profiles (Implemented, B3)

Migration `20261227070000_herdr_profiles` adds `HerdrAgentProfile`. The membership foreign key and Personal owner check bind each profile to its workspace and user. A partial unique index uses the lowercase NFKC form of the name with the ICU locale `und-x-icu` for active profiles. The server checks the limits under a membership lock. The role is a label.

The migration requires an empty `HerdrAgentSession` table. It checks for rows under the exclusive lock before it changes the schema. Both time columns are mandatory and have no default. On the first insert, the intake trigger sets `firstAcceptedAt` to the server receipt time and `firstBaselineAt` to the device baseline time. A later stream cannot overwrite these times. The first acceptance time orders history. The device time breaks ties in one slot.

Each `HerdrAgentSession` has a nullable profile ID, a nullable release time, an assignment revision and a dismissal flag. The `NOT VALID` foreign key checks new writes without a table scan. Its composite key excludes profiles from other workspaces. The deferred delete check allows the membership cascades to finish in either order. Device deletion removes its sessions. Membership deletion removes both devices and profiles. This applies when the owner account or workspace is removed.

Profile writes lock the owner membership and check the workspace owner. Assignments and archive operations take all necessary device locks in ID order with `NOWAIT`. The session lock timeout is 30 ms. On contention the server rolls back the transaction before it waits 25 ms. After four failed attempts it returns HTTP 409 `profile_busy_try_again`. Archive and move set `releasedAt` only on open sessions without a previous release. An earlier exit preserves the whole assignment. Reads use one repeatable snapshot.

The migration waits up to 500 ms for `SHARE ROW EXCLUSIVE` on `WorkspaceMember`. It requests the same lock on `HerdrDevice` and `ACCESS EXCLUSIVE` on `HerdrAgentSession` with `NOWAIT`. A failed attempt releases all locks before a 150 ms delay. After 20 seconds the migration stops. The next three index builds run concurrently with normal traffic in separate migrations. The unique index permits one open session without a release per profile.

### Profile migration recovery (Implemented, B3)

Keep the previous server in service. Wait for the failed process to stop. Follow the [deployment recovery procedure](deployment.md). Check the target database, schema, failed `_prisma_migrations` row, checksum and PostgreSQL error in private. Get owner approval before repair. Use the migration login on the same target for all commands.

**Nonempty session table.** SQLSTATE `55000` and `HerdrAgentSession must be empty before the agent profile migration` mean that the target already contains at least one durable session. The migration rolls back. It deletes nothing. Prisma can report only an aborted transaction. Run `pnpm --filter @devws/web db:status`. The command can list only the later pending migrations. To identify the failed migration, run this query in the verified schema.

```sql
SELECT migration_name, checksum
FROM "_prisma_migrations"
WHERE finished_at IS NULL AND rolled_back_at IS NULL;
```

Confirm that the ledger shows `20261227070000_herdr_profiles`. Check its checksum against the migration file. Confirm the PostgreSQL error. Verify the rollback as in step 1. Keep the previous application in service. Stop the upgrade and preserve the rows. Check the target and the source of the sessions with the owner. Do not mark the migration as applied. If the rows must remain, obtain a separate migration plan. Only after an approved repair, check that `SELECT count(*) FROM "HerdrAgentSession";` returns zero. Then go to step 4.

1. For a lock failure in `20261227070000_herdr_profiles`, confirm SQLSTATE `55P03` and `Could not lock Herdr profile tables within 20 seconds`. Check that the transaction rolled back. The table `HerdrAgentProfile`, function `guard_herdr_profile_owner()` and session columns `firstAcceptedAt`, `firstBaselineAt`, `profileId`, `releasedAt`, `assignmentRevision` and `suggestionDismissed` must be absent. The B2 session table and original `mark_herdr_attention()` must remain. Stop if these checks fail. Wait for the conflicting transaction to finish. Go to step 4.
2. For a failed concurrent build, identify the pair in the table below. Wait until the builder stops. Run the catalog query below. Check the schema, table, index definition, uniqueness, predicate and `indisvalid` against the migration SQL. If the index is valid, keep it. Stop for a separate ledger review. Stop also for a different definition or an unexpected object.
3. If the index is absent, go to step 4. If the matching index is invalid, run only its `DROP INDEX CONCURRENTLY` command outside a transaction. The example uses the history index in `public`. Substitute the verified schema and index. Check that the index is now absent.
4. Set `failed` to the exact failed migration name. Run the resolve command below only for that entry. Use the approved migration procedure to apply the remaining migrations. Check migration status and the ledger. Repeat the catalog query. Require all three matching, valid indexes before the server upgrade.

| Migration                              | Index on `HerdrAgentSession`                        |
| -------------------------------------- | --------------------------------------------------- |
| `20261227071000_herdr_live_profile`    | `HerdrAgentSession_live_profile`                    |
| `20261227072000_herdr_profile_history` | `HerdrAgentSession_profile_history`                 |
| `20261227073000_herdr_slot_history`    | `HerdrAgentSession_workspaceId_deviceId_slotId_idx` |

```sql
SELECT n.nspname, c.relname, i.indrelid::regclass, i.indisvalid, pg_get_indexdef(c.oid)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_index i ON i.indexrelid = c.oid
WHERE n.nspname = current_schema() AND c.relname IN (
    'HerdrAgentSession_live_profile', 'HerdrAgentSession_profile_history',
    'HerdrAgentSession_workspaceId_deviceId_slotId_idx'
);
```

```sql
DROP INDEX CONCURRENTLY public."HerdrAgentSession_profile_history";
```

```sh
pnpm --filter @devws/web exec prisma migrate resolve --rolled-back "${failed:?}"
pnpm --filter @devws/web db:deploy
pnpm --filter @devws/web db:status
```

For an application rollback, keep the B3 migrations, migration image and runtime grants. The earlier web application ignores the new fields. Its role setup expects the earlier grants.

## Durable Herdr sessions (Implemented, B2 part 1)

Migration `20261227020000_herdr_agent_sessions` adds `HerdrAgentSession`. The primary key contains the workspace ID, device ID and random agent session UUID. The partial unique index allows one open run per slot on each device. The device counter limits all runs to 65,536. An exit or replacement closes a run permanently. An absent run keeps its slot until an exit or replacement. The limit of 256 open runs includes absent runs. The membership and device foreign keys remove the records on deletion.

The observation guard locks the device. The session guard checks the baseline mode and current readings before the accept trigger changes the stream. A durable baseline checks incoming IDs and the open slots. The attention trigger saves accepted runs, exits and the device count in the receipt transaction. It keeps previous evidence only for a matching session with continuous heartbeat coverage. A new transition on a baseline uses `baselineAttention`. This keeps the original constraint on `attentionPositions`. The runtime can select session data and supply the mode and exits. Only the trigger can change session records and attention markers.

The session guard rejects a conflicting known state at the same observation time in a continuous durable session. The intake time check includes this rule when it calculates the minimum time for the proposed inventory. A repeated state or an `unknown` reading can use the same time.

`HerdrCoverage.carryUntil` stores the previous heartbeat receipt time plus 90 seconds during a continuous durable stream change. The first new heartbeat clears this deadline. If the heartbeat arrives at or after the deadline, the trigger clears the pending alerts. It sets the start of continued Working to the new baseline time. The receipt markers stay in history. A gap or another baseline cancels the pending deadline.

The link guard checks the current stream under the same device lock. For a durable run the next trigger saves the first stream ID in the existing unique key. All links to that run use that fixed value. The monitor supplies the current stream ID when the run is present. This keeps the existing index and the earlier links. A legacy ID cannot select a durable link.

Apply the SQL first. Constant defaults keep earlier receipts in legacy mode. There is no receipt rewrite, backfill or new index on an existing table. Install the new server before enabling durable submissions. For rollback, stop durable submissions first. Restore the earlier server and use legacy submissions. Keep the migration and data. For self-hosted Compose, keep the B2 migration image and runtime grants when you restore the earlier web image. The earlier role check rejects the B2 grants. The earlier server shows links under their saved streams and counts each stream separately.

### Lock order and recovery (Implemented)

The migration first requests `ACCESS EXCLUSIVE` on `HerdrDevice`. This lets an intake transaction that already holds the device lock finish its receipt insert and update the device. It also lets a transaction that has inserted its receipt commit. Link creation takes a shared device lock before it inserts the link. Enrollment, rename and revocation write the device. Transfer changes owner access. The migration takes no lock on user, membership, project or workspace rows.

Account and workspace deletion can cascade to the device and its child records. Link removal can lock the association without locking the device. Each attempt waits up to 500 ms for the device lock. Then it requests `ACCESS EXCLUSIVE` on `HerdrSubmission`, `SHARE ROW EXCLUSIVE` on `HerdrAssociation` and `ACCESS EXCLUSIVE` on `HerdrCoverage`. All three child locks use `NOWAIT` to prevent a wait in reverse order.

Each attempt runs in a PostgreSQL subtransaction. A lock conflict, lock timeout or detected deadlock rolls back that attempt and releases all its locks. The migration waits 150 ms before it tries again. Submissions and link changes can continue during this delay. A successful attempt keeps all four locks until the migration commits. The remaining SQL uses a two-second lock timeout.

The migration stops with SQLSTATE `55P03` after about 20 seconds of unsuccessful attempts. Other errors stop the migration immediately. A successful retry inside the migration requires no ledger repair.

The development and production workflows stop on a migration failure. The self-host command also stops before it changes the runtime role. None resolves the failed entry automatically. Prisma can show only `current transaction is aborted` and leave the failure log in the ledger empty. Check the PostgreSQL error log for `Could not lock the Herdr device, submission, association and coverage tables within 20 seconds`. A plain Prisma retry with an unresolved entry stops with `P3009`. Use the following procedure only for a confirmed lock failure.

1. Keep the previous application in service. Wait for the failed process to stop.
2. Follow the [migration recovery procedure](deployment.md). Check the target, failed entry, checksum and lock error in private. Confirm the transaction rolled back. The session table, device counter, coverage deadline and new receipt columns must be absent.
3. After owner approval, run `pnpm --filter @devws/web exec prisma migrate resolve --rolled-back 20261227020000_herdr_agent_sessions` against that same database.
4. When the conflicting transaction finishes, use the approved deployment procedure to run `pnpm --filter @devws/web db:deploy` again. Check the migration ledger before the server upgrade.

### Local read and write measurements (Implemented)

PostgreSQL 17.11 ran on loopback with asynchronous commits and fsync off. Each device had one durable Codex run, one baseline, 480 changes and 960 heartbeats over eight hours. Each value is the median of seven calls after two warmup calls. The test measured an authenticated one-reading request and the complete unfiltered owner monitor read. It excludes network and browser time. The large session table had 65,536 sessions on the submitting device, including 65,535 ended sessions. Other devices had one session each.

| Devices | Stored on submitting device | Submit, ms | Read monitor, ms |
| ------: | --------------------------: | ---------: | ---------------: |
|       1 |                           1 |       5.45 |            15.69 |
|       1 |                      65,536 |       3.25 |            14.00 |
|      20 |                           1 |       5.23 |           109.46 |
|      20 |                      65,536 |       3.59 |           112.07 |
|      40 |                           1 |       3.15 |           197.52 |
|      40 |                      65,536 |       3.03 |           214.19 |

The previous comparison on PostgreSQL 17.12 used 11 measured calls. With one device, main (`586f64a`) took 6.92 ms for intake and 18.05 ms for monitoring. The first B2 version took 5.03 and 15.54 ms. With 20 devices, main took 4.38 and 123.59 ms. The first B2 version took 5.37 and 130.42 ms. Host load, disk waits and cache state affect these figures.

Nested `auto_explain` plans showed one history index row for the provider and one sequence index row for the baseline mode on each submission. The state check used the current device and agent. The following monitor plans show rows per device for the small and large session tables respectively. The recent counts include the extra submission samples.

| Devices | Recent receipts              | History             | Earlier changes            | First heartbeat   |
| ------: | ---------------------------- | ------------------- | -------------------------- | ----------------- |
|       1 | Bitmap index scan, 193 / 203 | Index scan, 51 / 51 | Sequential scan, 420 / 420 | Index scan, 1 / 1 |
|      20 | Index scan, 184 / 184        | Index scan, 51 / 51 | Index scan, 420 / 420      | Index scan, 1 / 1 |
|      40 | Index scan, 182 / 182        | Index scan, 51 / 51 | Index scan, 421 / 421      | Index scan, 1 / 1 |

The planner chose one sequential scan for earlier changes on the small receipt table. Larger tables used `HerdrSubmission_history_idx`. The recent range used `HerdrSubmission_recent_idx`. The continuous path reused the sequence-one lookup on `HerdrSubmission_deviceId_streamId_sequence_key`. The separate replay range did not execute. Replay requires a cutoff of at most 4,096 receipts. Earlier changes and readings each have a limit of 2,048. Earlier evidence can supply time only. Neither alert marker array adds a count from before the hour. The monitor leaves planner settings unchanged.

## Herdr stream provider (Implemented, A2 part 1)

Migration `20261226120000_herdr_core_intake` replaces two functions. Under the device lock, `guard_herdr_observation_ids` checks the last receipt other than a heartbeat in the same workspace, device and stream. The history index supports this lookup. An empty baseline leaves the choice of provider to the first reading. The guard rejects unknown, mixed or changed providers before it changes the stream state. The function `record_herdr_agent_identities` records both providers with the existing identity key.

The migration keeps the triggers, function owners and grants. It sets the same search path and a two-second lock timeout. It changes no saved row. For an application rollback, keep the migration. Earlier builds can still accept Herdr submissions. They cannot accept new herdr-core readings.

## Herdr observation IDs (Implemented)

The migration `20261219120000_herdr_observation_ids` adds the `HerdrObservationId` table. Its primary key supplies a unique index on `workspaceId`, `deviceId`, and `observationId`. The device record identifies the developer. The index applies across all streams. Removing a device removes its observation IDs.

The migration `20261219114000_herdr_pending_observation_ids` adds the `observationIdsPending` column with a constant default of `true`. This step does not rewrite the receipt table. The migration `20261219115000_herdr_pending_observation_index` builds a partial GIN index on the workspace, device, and observation IDs of pending receipts with `CREATE INDEX CONCURRENTLY`. Intake can continue during the index build. The migration `20261219120000_herdr_observation_ids` changes the default to `false` and installs the empty ledger and the receipt triggers in a short transaction with a two-second lock timeout. The `sourceReceiptId` column identifies the receipt that supplies each ID. The new receipts have a ledger key for each observation ID.

The deploy workflow applies `20261219121000_backfill_herdr_observation_ids` next. This migration reads the existing receipts in ID order, one receipt per transaction. Each transaction has a two-second lock timeout. It processes a maximum of 256 observation IDs and locks only one device. The device lock releases at the end of the transaction. The triggers record new receipts during the backfill. The backfill checks each ID against its source receipt. If a key has the same source, it can process that receipt again. If a key has a different source, or a receipt contains duplicate IDs, the migration fails. After the check succeeds, the transaction sets the receipt's pending flag to `false`. This removes the receipt from the partial index in the same transaction that saves its keys.

During the backfill, a second guard uses the partial GIN index to check the device binding's pending receipts under the same device lock. The guard uses indexed expressions for all three keys. It disables sequential scans only for its query. Reuse of an ID from a pending receipt gives the same HTTP 409 `CONFLICT` response as reuse of a ledger key. The backfill can complete after this rejection because intake saved no duplicate receipt. After all batches commit, the migration disables the pending-receipt guard. The partial index has no more pending observation receipts. New receipts use the ledger guard only.

Duplicate IDs that existed before the ledger and its guards were installed can stop the backfill. The deploy workflow stops if the migration fails. The previous application can continue to accept receipts. The migration preserves all receipts, alert markers, and keys from completed batches. The pending-receipt guard stays active until the backfill completes. Get the owner's approval before you resolve a failed migration and retry it. A retry checks the receipts again from the start. Successful completion confirms that every stored observation has a unique key.

A guard checks the index under the device lock before the accept trigger changes the stream or coverage. A duplicate causes the insert to return no row, which the intake API reports as HTTP 409 `CONFLICT`. An AFTER INSERT trigger adds the IDs only after a receipt insert succeeds. The unique index also prevents duplicate IDs at the database level. The app runtime has no access to the table or its functions. The previous application build uses the same receipt interface and conflict response.

## Herdr monitoring and links (Implemented, v0.7 slice 4)

- The migration adds `HerdrAssociation` and indexes on the intake tables. It keeps existing intake data. PostgreSQL generates each link ID. The runtime cannot supply or update this ID.
- Each link refers to a device in the same workspace and owner scope. Its target is a project, a task in that project, or a completed work session in that project. Foreign keys check these relationships. The unique index permits one link from each device, stream, and agent session to each target.
- The insert guard locks the current membership, device, and target records. For legacy writes it requires a fresh heartbeat, an accepted baseline, and an eligible observation in the active stream. It refuses writes after an archive, gap, revocation, or stream change. A duplicate insert cannot add a second row. The API removes one row by its scoped link ID.
- The migration removes grants to PUBLIC and other default grantees on the new table and guard. The runtime can select and delete links. It can insert only the link scope and target columns. The guard runs with the owner's authority. The runtime gains column-level SELECT on stream state and normalized receipt data. Existing UPDATE grants stay in effect.
- To roll back, restore the previous application build. Keep the migration and its rows.

## Durable session links (Implemented, C server)

The migration adds `HerdrAssociation.automatic` with a constant false default. It retries short lock attempts. Existing rows stay manual. The runtime can read the flag but cannot set it. The backup role reads the complete row. Keep the schema in place for an application rollback.

The receipt trigger uses only the IDs that the session insert returns. It checks the device, Personal owner membership and open project in the receipt transaction. It skips locked candidates. The receipt digest includes the proposal. The trigger removes the field before it stores observations or updates activity. Removal needs no separate record because the session already exists.

The first stream ID identifies the durable link across streams. Manual writes and removals lock the device. The guard checks the stored session and the target before replacement. A manual insert removes the automatic row and gets a new ID. A stale removal cannot delete this replacement. The composite device and target keys still apply. Account, membership, device or target deletion removes the dependent rows. Revocation and archive preserve the rows.

## Herdr agent identity index (Implemented, v0.9)

The `HerdrAgentIdentity` table has one row for each workspace, device, stream, and agent session. The primary key is the index for this identity. The intake trigger records the last accepted agent type, sequence, and one-based array position in the same transaction as the receipt. An observation can change this record even when its observation time prevents a change to the current reading. Rejecting a receipt or retrying an accepted receipt does not change the record.

The three migrations add the table and intake trigger, backfill the table, and replace the identity lookup in the link guard. The backfill reads a maximum of 128 receipts in primary key order in each transaction. It sets a local two-second lock timeout before the first query and at the start of each batch. It commits each batch. The intake trigger records new receipts during the backfill. The sequence and array position checks prevent older receipts from changing newer identity records. The backfill can run again after an interruption. If a batch fails, inspect the migration ledger. Get the owner's approval before you resolve the failed migration as rolled back and retry it. The link guard continues to use the previous lookup until the backfill is complete.

The identity table and its functions have no app runtime grants. The link guard uses the indexed identity and keeps the existing membership, target, device, baseline, stream, and freshness checks. Removing a device removes its identity records. The submission history remains the source data for the identity table. The identity record is derived data.

## Herdr observed activity and attention (Implemented, v0.7 slice 5)

The additive migration `20261215200000_herdr_activity` adds a recent-receipt index, an attention column, and a trigger. The column has an empty default. Existing receipts keep their IDs and data and receive no alerts. The trigger runs after intake accepts a submission under the device lock. It stores the one-based batch position of each confirmed transition on the same receipt. Receipt uniqueness prevents a retry from adding markers.

The app runtime gains column-level SELECT on `HerdrSubmission.attentionPositions`. The trigger determines the marker. The app runtime gains no INSERT or UPDATE access to the column. The migration removes PUBLIC and non-owner default EXECUTE grants from the trigger function.

Migration `20261227130000_herdr_finished_turns` adds `HerdrSubmission.finishedPositions` and replaces both activity functions in one transaction. Each value is the one-based position of a **Done** reading that follows **Working**. The same column applies to observation batches and durable baselines. Only the trigger determines which readings qualify. There is no backfill. Earlier receipts keep an empty array. An open session can supply the preceding **Working** reading.

The migration keeps the function signatures, owners, search paths and permissions. The runtime and backup roles can read the new column. The runtime cannot insert or update it. Apply the migration before the new server. For an application rollback, keep the migration and grants. The earlier server can still insert receipts without the column.

## Herdr agent alerts (Implemented, D3)

Migration `20261227140000_herdr_alerts` adds `HerdrAlert` and three preference columns. It retries the device and receipt locks with a bounded wait. It also locks `UserPreferences` for the constant defaults. Apply the migration before the new server. For an application rollback, keep the schema and grants. The earlier server can still write receipts and omit the new preference fields.

The receipt trigger writes one row per device, receipt and marked position under the intake device lock. The BEFORE trigger can see a return to work later in the same batch. The receipt does not yet exist. As in `HerdrAgentState`, the receipt ID has no foreign key. Device deletion cascades to alerts. The trigger retains the original receipt and position for a continuing request. Only an ordered change to Working sets `resolvedAt`. An earlier open session can resume without an alert row. There is no backfill or cleanup job.

The migration keeps the function owners, signatures, search paths and permissions. If present, the runtime role can read alerts and update only `readAt`. The backup role can read alerts and the identity sequence. The history index orders equal receipt times by identity. A partial index covers unread rows by workspace, kind and receipt time. The summary stops after 101 enabled unread rows. It matches blocked sessions to the unique receipt positions for the current count.

`UserPreferences.notifyAttention` and `notifyErrors` default to true. `notifyFinished` defaults to false. These switches affect only the unread count.

## Herdr daily totals (Implemented, E1b)

Migration `20261227150000_herdr_history` adds two empty tables. It does not change existing receipts. `HerdrHistoryDay` uses the workspace, device and start time as its key. It keeps the local date, time zone, exclusive end, save time and completion flag. The same date can occur twice after a time zone change. The foreign key to the device removes its days on deletion.

`HerdrHistorySession` includes the end time and completion flag in the day reference. PostgreSQL checks both time limits. A session must have a true completion flag. The foreign key prevents a session from referring to an incomplete day. The last time can equal the exclusive end. The unique constraint treats null stream IDs as equal for durable sessions. A legacy session needs its stream ID. Counts and durations cannot be negative. Deletion of a day removes its sessions. No foreign key depends on a receipt.

The server uses `FOR NO KEY UPDATE` on the device to wait for pending intake and profile releases. It releases the device lock before calculation. The intake trigger sets receipt time from the database clock under that lock. It rejects a decrease for the device. The ten-minute delay exceeds the 125-second limit for later evidence. If another save holds the advisory lock for the device, the new save returns immediately. Each transaction reads the last saved end and saves one day with all its sessions. If the day or its earlier evidence exceeds the receipt limit, the server saves only the day with `complete = false`. It can then save later days. A failed transaction leaves that day available for another attempt.

The migration tries to lock `HerdrDevice` in `SHARE ROW EXCLUSIVE` mode for up to 500 ms per attempt. It waits 150 ms between attempts and stops after 20 seconds. Other locks have a two-second timeout. The migration removes default grants on the new tables. If the roles exist, it grants the runtime role `SELECT` and `INSERT` only. It grants the backup role `SELECT` only. Role setup applies the same grants.

Apply the migration before the new server. For a self-hosted rollback, change only the web image. Keep the new migration service image, both tables and the grants. The earlier migration service rejects the new grants. The earlier server can continue to insert receipts. It does not save daily totals. The new server resumes at the first missing day.

## Onboarding preference (Implemented, v0.8)

The migration adds `UserPreferences.onboardingHidden` with a default of `false`. The app derives checklist status from Personal workspace records. The runtime can update `onboardingHidden` and `updatedAt` for this operation.

## Appearance (Implemented, P4b)

Migration `20261228220000_appearance` adds `UserPreferences.appearance` as a required text column. Existing and new rows use `SYSTEM` by default. The previous server can omit this column on insert and update. The migration grants `devws_app_runtime` UPDATE on this additional column only. The role setup script gives the same permission.

The check constraint accepts `SYSTEM`, `LIGHT` and `DARK`. Migration `20261228221000_validate_appearance` validates the constraint in a separate transaction. Both migrations limit each lock wait to two seconds.

## Account preferences (Implemented, F1)

Migration `20261228160000_finance_preferences` grants `devws_app_runtime` permission to update only two more `UserPreferences` columns, `timezone` and `currency`. It skips the grant if the role does not exist. It changes no table definition, default or saved row. The existing update grants cover only `updatedAt`, `onboardingHidden`, `notifyAttention`, `notifyErrors` and `notifyFinished`. The self-host and production role scripts use the same column list.

Apply the migration before the new server. For a self-hosted rollback, keep the new migration service and grants. The earlier web image can read the preferences. The server checks a single time zone with `pg_input_is_valid` on a timestamp with that zone. It does not scan `pg_timezone_names`.

The local cost report checks `startsAt` and `endsAt` against the range. The existing workspace indexes on these columns support short ranges. The server reads the project count, entries, saved prices, invoices, payments and reversals in one repeatable read transaction.

## Platform roles and plans (Implemented, v0.9 slice 1)

- `User.platformRole` defaults to `USER`. `ADMIN` gives access to platform administration. Workspace roles stay in `WorkspaceMember`.
- `20261217160000_platform_roles_and_plans` adds the role column, grant and audit tables, and privileges in one transaction. Its local lock timeout is two seconds. If the migration cannot get a lock in that time, PostgreSQL cancels the transaction. Check for long transactions before you retry.
- `20261217161000_platform_email_prefix_index` builds the case-insensitive email prefix index with `CREATE INDEX CONCURRENTLY`. It runs outside a transaction so account reads and writes can continue. If the build fails, check the migration ledger and the validity of the index before you retry.
- `PlanGrant` holds the target user, plan, source, start time, optional end time, revocation fields, reason, and timestamps. The reason is at most 240 characters. The history index uses the user ID, start time in descending order, and grant ID in descending order.
- The active interval includes the start and excludes the end. Revoked grants do not apply. The effective plan is Pro while a Pro grant from either source is active. The query selects the highest active plan, then the latest start time and grant ID. The Pro end date is the latest end date of all active Pro grants. If one active Pro grant has no end date, Pro has no end date. If no grant applies, the effective plan is Free. Current reads use PostgreSQL time. The user, current plan, and history page use the same snapshot in a read-only repeatable-read transaction.
- Admin grant and revoke transactions take the same advisory lock for the target user. A different active `ADMIN_GRANT` blocks creation. The writer reads PostgreSQL time after it gets the lock. Use the same lock for future grant writers.
- `PlatformAuditEvent` records role, grant, and revoke changes in the same transaction as the change. It stores IDs and action-specific fields. The table trigger rejects updates and deletes. The application role can insert events. It cannot change a platform role or delete or truncate the event table.
- `ADMIN_GRANT` identifies grants that a platform admin creates. `STRIPE` identifies grants that the test-mode Stripe webhook creates. Both writers take the same advisory lock for the account.
- Active or trialing subscriptions for the configured Pro price give the account an open Pro grant. The webhook saves the state of each subscription under the account lock. It revokes the `STRIPE` grant only when no saved subscription gives Pro. The webhook reads the current subscription from Stripe for Checkout completion and subscription updates. It records a deletion so that a late event cannot restore the deleted subscription. The webhook records the revocation time in `revokedAt`. The reserved UUID `00000000-0000-4000-8000-000000000000` identifies the Stripe service in `grantedBy`, `revokedBy`, and the corresponding plan audit events. Account IDs use UUID version 7.
- The plan audit events and billing customer changes commit in the same transaction as the processed Stripe event ID. The admin grant history API returns `ADMIN_GRANT` records. Its effective plan includes both sources. The admin user page reads both grant sources from the same history query.

## Feedback (Implemented, v0.9 slice 2)

`Feedback` stores account submissions. Its foreign key removes feedback when the account record is deleted. The list indexes sort by creation time and ID. Separate indexes support reads by user, status, and category. A unique index allows one record per user and submission ID. The submission ID can be null. The runtime can select records and insert submissions. It can update only status, admin note, and the update time.

The feedback table and its indexes start empty. Each migration uses a two-second local lock timeout.

1. `20261217163000_feedback_audit_action` adds `FEEDBACK_STATUS_CHANGED`. The migration commits before any statement uses the new value. The existing actions stay valid.
2. `20261217164000_feedback_audit_metadata` adds nullable columns and a replacement metadata check with `NOT VALID`. The replacement check applies to new writes. The old check also applies.
3. `20261217165000_validate_feedback_audit` validates the replacement check in a separate transaction. The database can continue normal writes during validation.
4. `20261217166000_finish_feedback_audit_check` removes the old check after validation. The replacement preserves the rules for role and plan events. The append-only trigger and table privileges still apply.

## Stripe billing records (Implemented in the repository, v1.0)

- `20261218140000_stripe_plan_grant_source` adds `STRIPE` to `PlanGrantSource` and commits the change. Existing grant records keep their source. `20261218141000_stripe_billing` adds the two billing tables. Each migration uses a two-second local lock timeout.
- `BillingCustomer` has one record per user. Its primary key is `userId`. The foreign key removes the record when the user is deleted. `stripeCustomerId` has a unique index. `stripeSubscriptionId`, `subscriptionStatus` and `currentPeriodEnd` can be null. These fields show one subscription that gives Pro, or the last changed subscription if none give Pro.
- `20261218193000_stripe_subscriptions` adds `BillingSubscription` and copies saved subscription state from `BillingCustomer`. Each record has a unique Stripe subscription ID and refers to its customer by user ID. The index on `userId` and `givesPro` supports grant reconciliation. The foreign key removes the records when the customer is deleted. The migration uses a two-second local lock timeout.
- `ProcessedStripeEvent` has one record per Stripe event ID. The primary key prevents two records for the same event. The database supplies the default `processedAt` timestamp. Event records have no reference to a user.
- The runtime can select and insert records in the three billing tables. It can update only the subscription ID, status and period end in `BillingCustomer`. It can update the status, period end, Pro flag and deletion flag in `BillingSubscription`. It has no direct delete grant on these tables and no update grant on `ProcessedStripeEvent`.

## GitHub attachments (Implemented in the repository)

Migration `20261222120000_github_attachments` adds `GitHubAttachmentKind` and `GitHubAttachment` in one transaction. The local lock timeout is two seconds. Each UUIDv7 row refers to one task or completed timer session. Both foreign keys include the workspace and project IDs. Parent deletion removes the rows. A connection change leaves them intact.

The database checks the fields for each kind and the cleared state after removal. Each parent has a list index and two partial unique indexes. One reserves each creation key, including removed receipts. The other prevents duplicate active targets by repository ID, kind and SHA-256 digest. The digest covers the decimal issue number, exact UTF-8 branch name or full commit SHA. On a digest match, the service compares the original target and rejects a mismatch. The API releases the project lock before GitHub verification. It repeats the checks under the lock before insertion.

The runtime can select and insert records. It can update only removal and clearing fields. The backup role has SELECT access. The receiver and worker have no access. The attachment constraint still excludes underscores in owner names. The server checks the owner before insertion. See [GitHub attachments](github-attachments.md) for retry, upgrade and rollback rules.

## GitHub project connections (Implemented, G1)

`ProjectGitHubRepository` keeps one slot per workspace and project. The unique key on workspace and repository permits the same repository in different workspaces. Both the project and connector foreign keys include the workspace ID. GitHub IDs are positive decimal strings in the JavaScript safe integer range.

| Slot         | Stored data                                                                                                                                                                                                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Disconnected | Workspace ID, project ID and revision. The access loss flag is false.                                                                                                                                                                                                                   |
| Pilot        | The existing SHA-256 binding fingerprint, repository ID, name, URL, verification time and access loss flag. Access loss clears the URL.                                                                                                                                                 |
| Saved App    | The binding marker `app`, the common repository fields, App ID, installation ID, account ID and type, visibility, connector ID, GitHub user ID and login, and repository role. `verifiedAt` records the last successful access check. Access loss requires a reason and clears the URL. |

The GitHub user ID identifies the GitHub user. The login is for display only. It can contain 1 to 39 ASCII letters, digits, hyphens or underscores. A recheck can update the login, repository details, role, verification time and access status. Disconnect first to change the connector, GitHub user ID, App ID, installation ID, account ID or repository ID.

A saved Team connection requires the connector's confirmation, time and text version. A Personal connection has no sharing confirmation. A disconnect clears all connection fields. Deletion of the connector's membership also disconnects the slot. This includes membership deletion when the account is deleted. PostgreSQL sets only `connectedBy` to null in the composite foreign key. The trigger clears the other fields and advances the revision up to its maximum. Project or workspace deletion removes the slot.

The first migration adds nullable columns, constraints and a trigger. The next migration validates the constraints after the first transaction releases its locks. Both transactions use a two-second lock timeout. The last migration builds the connector index concurrently. If a migration fails, follow the [GitHub connection recovery procedure](deployment.md#github-connection-migration-recovery-implemented-g1). Keep all three migrations on application rollback. The previous app can operate the pilot and disconnect either connection type. The trigger clears the extra fields when the previous app clears the binding.

In G1, the runtime role can read the pilot fields, App ID and personal export fields. It can insert the original columns and update the pilot state and revision. It cannot write the new fields. The webhook roles have no new grants.

### Runtime role upgrade (Implemented, G1)

The migration changes grants only for `devws_app_runtime`. The Compose `migrate` service runs `apps/web/scripts/self-host-runtime-role.ts`. The production workflow runs `apps/web/scripts/grant-production-roles.ts`. Both scripts apply and check grants for this fixed role.

If the application uses another role, a table grant on `ProjectGitHubRepository` also applies to the new columns. For example, table-level `UPDATE` gives the role write access to `installationId`. The trigger still checks each change. Old column grants alone prevent reads of `appId` and the personal export fields. Repository reads and personal exports can then fail.

1. Before migration, replace broad grants on this table with the pilot column grants for the running build. Check grants through other roles and `PUBLIC`.
2. After migration, apply the `SELECT`, `INSERT` and `UPDATE` column lists for `ProjectGitHubRepository` from `runtimeGrants` in [app-db-role.ts](../apps/web/scripts/app-db-role.ts).
3. Before you switch builds, check effective access with `checkTableGrants(db, role, runtimeGrants)` from the same file. Use the actual role name. This function checks all application tables. Stop if it reports missing or additional access.

## GitHub connection flows (Implemented, G2)

Migration `20261223110000_github_connection_flow` adds `GitHubConnectionFlow` and grants in one transaction. The lock timeout is two seconds. Each user has at most one flow per workspace and project. The row contains a random ID, the session and App IDs, slot revision, expiry, a unique state hash and a bounded result. A null hash indicates consumption. Only the choice result includes a GitHub identity and candidate repositories.

A flow expires ten minutes after start. The database clock determines the expiry time and all expiry checks. GET returns only current flows. Writes lock the workspace, membership, session and project in that order. Callback and choice then lock the matching flow. They check the session and flow after the lock. A final check rolls back a write if authorization expired during a wait. A start replaces the user's previous flow for that project. Completion and disconnect delete project flows. Project, membership and session deletion cascade to flows. Workspace and account deletion remove flows through these foreign keys.

After a successful start or a callback that saves its result, the server tries to delete up to 500 expired rows across all workspaces. This separate transaction has a 200 ms statement timeout. A failure logs `github.flow_purge_failed` and leaves the response unchanged. Refused requests and requests with the App disabled do no cleanup. The [hourly worker](v0.5-outbox.md#worker-workflow-implemented-v05) runs the same cleanup without a user session or App settings. Each batch uses the expiry index and skips locked rows. With hourly cleanup on time, no locks and at most one batch due, retention is at most 70 minutes from start. Add the delay to the next successful batch. Each additional batch can take another hour. There is no finite maximum if the schedule stops, locks persist or the backlog continues to grow. Backups have separate retention.

The runtime role can select, insert and delete flows. It can update only `stateHash` and `result`. It can read and write the Personal connection columns. G5 adds write access to the Team confirmation fields. Apply both grant lists from `runtimeGrants` for custom roles. The receiver and worker have no table access. The migration grants the existing worker only execution of `purge_github_connection_flows()`. This function accepts no arguments and returns no row data. See [rollback and recovery](deployment.md#github-flow-recovery-implemented-g2).

## GitHub list permissions (Implemented, G3 part 1)

Migration `20261223120000_github_list_permissions` adds three nullable columns to `ProjectGitHubRepository` and creates `GitHubPause`. Each lock wait has a two-second timeout.

The migration assigns a random UUID to each existing App connection. The trigger assigns a new `connectionId` for each new App connection, including one that G2 saves. The ID stays the same during checks and access loss. A disconnect clears it. A new connection gets a different ID even if the repository, connector and revision are the same.

The bits in `listPermissions` record Pull requests (1), Contents (2) and Issues (4) read access. The trigger runs after the G1 trigger. It rejects masks outside the [permitted range](#github-ci-permissions-implemented-g6d). It clears the mask and `permissionsRevision` on loss or disconnect.

A successful G3 check saves the mask and the resulting revision in `permissionsRevision`. An automatic success keeps the revision. A manual success increases it. A G2 check increases the revision without updating the snapshot. A missing mask or a revision mismatch requires a new check. The server uses the start time in `verifiedAt` only for age and check order.

The key `github|list|<userId>` in `RateLimit` counts list requests. The key `github|ci|<userId>` counts CI status requests. The key `github|graphql|<appId>|<installationId>` in the same table holds the reset time of the GitHub GraphQL limit in `lastRequest`. This time can be up to one hour in the future and stops only GraphQL queries for that installation. Better Auth cleanup cannot delete rows from `GitHubPause`. Each pause key contains only positive GitHub IDs. The pair `<appId>|<installationId>` applies to installation tokens and App JWT calls for that installation. A single `<githubUserId>` applies to discovery after GitHub confirms the user ID. Before that confirmation, discovery uses neither key. Account and workspace exports omit the pause table and all three new connection fields.

The server uses a valid `Retry-After` value. It uses `X-RateLimit-Reset` only when `X-RateLimit-Remaining` is zero. The later deadline applies. Concurrent writes also keep the later deadline. The maximum delay is one hour. This covers an hourly reset and limits the effect of an incorrect date. A new response can extend the pause.

Without a usable deadline, the first pause lasts one minute. Other limit responses during the pause do not increase the count. The first limit after the pause ends doubles the delay, up to one hour, if it arrives within one hour of the deadline. The database restricts `count` to 0 through 7. A usable deadline resets the count. The server ignores the count more than one hour after the last deadline. Each pause write removes up to 100 other rows past that point, oldest first. It skips locked rows. The [hourly cleanup](#github-access-events-implemented-g4-part-1) also runs when pause writes stop.

The runtime role can read the three connection columns. It can write only the mask and its revision. It can read, insert and delete pauses. It can update only `deadline` and `count`. The trigger function has no public or runtime execution grant. The receiver and worker get no new grants. For a custom role, apply the connection and pause grants in `runtimeGrants`. On rollback, keep the migration and grants. G2 ignores the new fields and table. Check the migration ledger and checksum before recovery. If the migration failed, get owner approval before changing the ledger.

## GitHub CI permissions (Implemented, G6d)

Migration `20261224200000_github_ci_permissions` replaces the body of the trigger function `guard_github_list_permissions`. The permitted range of `listPermissions` changes from 0 through 7 to 0 through 31. The new bits record Checks (8) and Commit statuses (16) read access. The mask can be null as before. No other rule changes.

`CREATE OR REPLACE FUNCTION` keeps the owner, the grants and the existing trigger. The migration states the same search path `pg_catalog, pg_temp` again. The function still runs with the rights of the caller. The migration takes no lock on `ProjectGitHubRepository` and changes no row. Apply it before the new application starts. The previous application writes 0 through 7 and tests single bits, so it can also read the larger values.

An existing row keeps its old mask until the next access check. The mask then looks like two missing permissions. The [`ci` capability](api.md#saved-repository-lists-implemented-g3-part-1) stops this claim when the last check expires after ten minutes. On application rollback, keep the migration. The CI status itself is never stored.

## GitHub session link origin (Implemented, G3 part 2)

Migration `20261223130000_github_session_link_origin` adds two nullable columns to `CompletedTimerSessionPullRequest`. It sets a two-second lock timeout. It changes no existing row. A null `connectionId` identifies the pilot. A saved App link keeps the UUID of its connection after removal or disconnect. A foreign key to the current slot would lose this history. New links store the GitHub owner account ID for checks after reconnection. Older pilot links have a null `accountId`.

The runtime table grants cover both columns. The webhook installer grants the function owner read access to `connectionId` only in addition to its existing grants. The receiver and worker get no new grants. The exports omit both fields. They identify internal access and merge checks. The workspace export keeps the repository, PR number and original revision.

Apply the migration before the new server. If the database has an installed receiver, use this order.

1. Disable webhook delivery.
2. Stop the receiver.
3. Disable receiver execution of the ingest function.
4. Apply the migration.
5. Install the updated [ingest function and column grant](github-merge-webhook.md#operator-procedure-implemented-v03).
6. Verify the function, grants and disabled receiver execution.
7. Start the new server only after these checks pass.
8. Enable receiver execution when approved.
9. Verify the enabled state.
10. Start the receiver.
11. Resume delivery.

The migration alone does not replace the function. If the pilot returns, the old function can accept a merge for a saved App link. The new function does not undo a merge that the old function accepted. Keep the migration, grant and updated function on application rollback.

The G2 and G3 part 1 readers ignore both columns. With a saved App connection, they show the session link as text. With a matching pilot connection, they can open it as a pilot link. Both builds can show a pilot merge status and time for a saved App link with the same project, repository and PR number. This display does not change the merge record.

## GitHub access events (Implemented, G4 part 1)

Migration `20261223140000_github_access_events` adds nullable `ProjectGitHubRepository.recheckAt` with millisecond precision. The lock timeout is two seconds. Existing rows start with null. The runtime needs only `SELECT` on the new column. Exports omit it. The [operator](github-merge-webhook.md#development-activation-planned-owner) installs the function separately.

`devws_webhook.github_webhook_access` uses the existing function owner and the fixed search path `pg_catalog, pg_temp`. It uses the connection columns for identification. It locks matching Personal and Team connections in workspace and project order. It takes no workspace or project row lock. It sets only `recheckAt` from the database clock. Archived projects still permit verified opens. A lost connection also gets the time. The event cannot change the revision or restore access. The connection constraint clears the App ID on disconnect. The timestamp can remain in the slot. A successful check that started later makes it obsolete.

The hourly worker keeps its existing execution grant on `purge_github_connection_flows()`. The function now also deletes up to 100 pauses more than one hour past the deadline. It uses the deadline index and skips locked rows. With an hourly run and no backlog or locks, removal occurs within two hours of the deadline. A delayed schedule, lock or backlog can extend retention. No worker table grant is necessary.

## GitHub App merges (Implemented, G4 part 2)

Migration `20261223150000_github_app_merges` adds `GitHubAppPullRequestMerge` with a two-second lock timeout. The primary key contains the workspace ID, repository ID and PR number. The record also contains the project ID, account ID, merge time and receipt time. The project foreign key includes the workspace ID. Deleting the project deletes its facts. The migration changes no pilot record, key or trigger.

The runtime and backup roles have only SELECT access to this table. The account and workspace exports omit both types of merge fact. The [operator](github-merge-webhook.md#development-activation-planned-owner) installs both App functions together. The receiver gets only EXECUTE. The function owner needs SELECT on `accessLost` for the merge check and column grants for the locks and insert. The worker needs no grant.

`github_webhook_merge` uses the same owner and fixed search path as `github_webhook_access`. Each call requires READ COMMITTED. It locks one workspace, its Owner membership and the project in that order. It reads the conditions again before insertion. The lock timeout is 750 ms. The caller keeps the last workspace ID only in memory. Keep the table and grants on rollback. G4 part 1 reads only pilot facts.

## Team GitHub connections (Implemented, G5 part 1)

Migration `20261223160000_github_team_grants` adds column grants only. The runtime can insert and update `sharingConfirmedBy`, `sharingConfirmedAt` and `sharingTextVersion`. It can update `Workspace.updatedAt`. Custom runtime roles need the same grants. Keep the grants on rollback. The previous application refuses Team connections.

A Team choice saves the Owner ID, database time and text version in the existing slot. Checks preserve these fields. Disconnect and connector membership deletion clear them. Transfer sets `Workspace.updatedAt` from the database clock. It changes no connection. A Team check must start after both this timestamp and the last access event. The server ignores a workspace timestamp later than the database statement time.

An automatic check save locks the workspace, caller and connector memberships in user ID order, caller session and project. The server reads access again after the locks. A changed membership version or connection invalidates the result. The shared counter uses `github|automatic|<connectionId>` in `RateLimit`. The counter row stays after disconnect.

## Team GitHub items (Implemented, G5 part 2)

No migration or new grant is necessary. `CompletedTimerSession.startRequestKey` identifies the start request in the same workspace. `ProjectTimerRequest.timerUserId` identifies the starter. A null value gives access only to the Owner. The session page and cursor use the same filter in one snapshot. Merge facts use the existing App function.

Item writes lock the workspace, caller and connector memberships in user ID order, caller session and project. The server reads the parent again after the wait. The workspace lock prevents assignment changes during the save. An exact creation retry requires current write permission on the parent. The key applies to the parent across callers.

The personal ZIP includes the caller's completed sessions and their own connection details. It omits PR links, attachments and merge facts. The workspace ZIP includes task and session PR records, including removal records. Only the Personal Owner's workspace ZIP includes active attachments. Neither workspace type exports merge facts.

## GitHub list lookups (Implemented, G7)

Each migration builds one index with `CREATE INDEX CONCURRENTLY` outside a transaction. Reads and writes can continue during the build.

- `20261226210000_task_pr_lookup` indexes the workspace, project, canonical task PR URL and link ID.
- `20261226211000_attachment_lookup` indexes the workspace, project, repository, owner account, attachment kind, target digest and link ID. The query also checks the original target.
- `20261226230000_session_pr_lookup` builds `CompletedTimerSessionPullRequest_lookup` for active session links. It indexes the workspace, project, repository, PR number and link ID. The query checks the owner account ID. The link ID lets PostgreSQL read the newest links first.

Keep `CompletedTimerSessionPullRequest_active_repository_number_idx` for the webhook queries. Keep all indexes on application rollback.

If the concurrent build stops, follow the [index recovery procedure](deployment.md#github-connection-migration-recovery-implemented-g1). Use the failed migration name and its index name in that procedure. Check the migration checksum, the index definition and `indisvalid`. Stop for review if the index is valid or the definition differs. With approval, remove only the matching invalid index with `DROP INDEX CONCURRENTLY` outside a transaction. If the index is absent, skip removal. Resolve the failed migration as rolled back. Apply the migration again. Verify the migration record and index validity.

### Session PR query plans (Implemented, G7)

These local PostgreSQL 17.11 measurements use `EXPLAIN (ANALYZE, BUFFERS)` after `ANALYZE`. Each data set has one Team project. The small case has five active links for each of the 20 PRs on the page. The large case has 3,000 active links for each of 20 other PRs. The Member started two of every three sessions. The Owner started the others.

The table gives the median execution time of nine runs after one warm-up run. Buffer hits are for the complete final access check. The scan column shows the session link scan for each of the 20 PRs.

|  Links | Role   | Scan before → after                    | Time before → after (ms) | Shared buffer hits before → after |
| -----: | ------ | -------------------------------------- | -----------------------: | --------------------------------: |
|    100 | Owner  | Sequential → sequential                |            1.263 → 1.249 |                         306 → 306 |
|    100 | Member | Sequential → sequential                |            1.156 → 1.168 |                         306 → 306 |
| 60,000 | Owner  | Primary key backward → lookup backward |          293.644 → 0.190 |                       34,226 → 66 |
| 60,000 | Member | Primary key backward → lookup backward |          294.356 → 0.200 |                       34,226 → 66 |

With 60,000 links, both roles gave these plan results. The old scan rejected 60,000 rows for each PR. The new scan found no matching index entries.

```text
Index Scan Backward using "CompletedTimerSessionPullRequest_pkey" ... rows=0 loops=20
  Rows Removed by Filter: 60000
  Buffers: shared hit=34220

Index Scan Backward using "CompletedTimerSessionPullRequest_lookup" ... rows=0 loops=20
  Buffers: shared hit=60
```

The other queries kept their plans and buffer counts. The table gives medians of 31 runs after one warm-up run with 60,000 links. The session list measurement covers the link query for 21 sessions. The export query reads the first 50 links. It has no filter on `removedAt`, so it cannot use either partial index.

| Query                   | Index                        | Time before → after (ms) | Shared buffer hits before → after |
| ----------------------- | ---------------------------- | -----------------------: | --------------------------------: |
| Session list, Owner     | Active session key           |            0.025 → 0.024 |                             4 → 4 |
| Session list, Member    | Active session key           |            0.027 → 0.025 |                             4 → 4 |
| One-link limit          | Active session key           |            0.009 → 0.009 |                             4 → 4 |
| Workspace export        | Primary key                  |            0.025 → 0.023 |                             4 → 4 |
| App webhook, match      | Active repository and number |            0.267 → 0.248 |                             9 → 9 |
| App webhook, no match   | Active repository and number |            0.043 → 0.040 |                             5 → 5 |
| Pilot webhook, match    | Active repository and number |            0.993 → 0.870 |                     1,254 → 1,254 |
| Pilot webhook, no match | Active repository and number |            0.009 → 0.008 |                             2 → 2 |

With 100 links, all eight queries kept their sequential scans on the link table. Buffer counts did not change. The largest change in median execution time was 0.003 ms.

A separate test removed the old index in a transaction. The App webhook query with a match then took 0.308 ms and used 62 shared buffer hits. The pilot query with a match used 1,308 hits. The test rolled back the transaction.
