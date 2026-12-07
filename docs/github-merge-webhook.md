# GitHub merge webhook

## Behavior (Implemented locally)

The development receiver accepts the GitHub App `pull_request` event when the action is `closed` and the pull request is merged. A signed `ping` does not write data. Other events do not change the app.

On the project Time page, the owner can see **Merged** and the merge time for an explicitly linked pull request. The app matches the saved project, repository ID, and pull request number. Use the same authorization and link-opening checks as for an existing association. Do not fetch GitHub on page load. Do not create links, change tasks, or change time entries.

An accepted merge fact stays in the project after archive, disconnect, or confirmed loss of access. The marker stays on the saved association. The existing link checks determine if the destination is available. If the owner removes the association, its marker is no longer visible. Reconnecting does not rewrite a merge fact or move it to a different project. A merge accepted for one project never appears in another project. A new merge requires an active connection and a matching active session association. An ignored delivery does not store a receipt or a merge fact. There is no automatic backfill.

## Intake and local setup (Implemented locally)

The receiver is a separate process with one POST route. Verify the SHA-256 HMAC on the raw request body before JSON parsing. Limit the body to 1 MiB. Bound request, database connection, and statement times. Use fixed responses. Keep payloads, headers, keys, connection strings, and raw errors out of diagnostics.

Use a webhook signing secret distinct from the GitHub App private key. Give the receiver only a dedicated database credential. The ingest operation checks the signed installation ID, repository ID and owner ID against the operator binding. It checks the current Personal workspace owner and verified, active project connection under the project lock. The signature authenticates the body only. Do not use the delivery ID or event header as proof of identity.

Store the first accepted delivery receipt and the merge fact in one transaction. The first accepted fact fixes the merge timestamp. An exact accepted delivery retry succeeds without an additional write, even if the project later disconnects. A reused accepted delivery ID with a different body digest conflicts. A new delivery ID for the same merge returns a duplicate outcome without writing a receipt or a fact. Return success for a write after the database commits. After a temporary failure, inspect the fixed outcome and use GitHub's manual redelivery control. GitHub does not automatically redeliver failed deliveries.

## Database roles (Implemented locally)

Use an isolated PostgreSQL 17 or later database for tests. The ordinary migration adds empty tables and an index. It does not create roles, create the ingest function, or grant access. The index build can briefly block writes to the association table. The previous application can use the expanded schema.

Use three separate login identities. Keep the existing database owner for migrations. Use `devws_app_runtime` to run the application. Use `devws_webhook_receiver` in the receiver only. The `devws_webhook_owner` role has `NOLOGIN`. It owns only the ingest function in schema `devws_webhook`. The app and receiver cannot assume this role. The operator permits the migration identity to assume this role to install the function and manage its grants.

The installer grants the app the table operations it needs. It grants the app read access to merge facts. It gives the app no access to the binding or delivery receipts. The function owner receives column privileges for its queries and inserts. PostgreSQL also requires an update privilege on at least one column of each table it locks. The installer removes the owner’s temporary schema create privilege after it installs the function.

The installer removes ambient `PUBLIC` access to the application schema and schema creation and temporary table privileges in the target database. Check for other database clients before running the installer. Give approved clients their required access explicitly. Use a database dedicated to this app. The preflight stops if the dedicated roles have another role membership or effective schema creation privileges.

## Operator procedure (Implemented locally)

1. Verify the isolated database and its migration ledger. Use an operator login that owns the database and application objects. The login needs `CREATEROLE` when it first creates the dedicated roles, or admin access to the pre-provisioned roles. PostgreSQL superuser access is unnecessary. Use a direct connection.
2. Apply the migration with the guarded migration command. Verify that the application schema is `public`.
3. Supply the operator connection through `TEST_DATABASE_URL` using the process environment. The script does not read `.env`. Run the following commands from the repository root.

   ```sh
   pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts provision --test
   ```

   `provision` creates missing roles without passwords. It checks the attributes of existing roles and grants the required app table access. It does not install the function.

4. In a private `psql` session, use `\password devws_app_runtime` and `\password devws_webhook_receiver`. Use a different secret for each login. Do not put passwords in a command, SQL file, repository file, or diagnostic log.
5. Start the app with the new runtime login. Verify health, readiness, sign-in, and representative app operations. Set the verified runtime connection in `DEVWS_TEST_RUNTIME_DATABASE_URL`. Install the function and run the read-only preflight.

   ```sh
   pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts install --test
   pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts check --test
   ```

   The installer and preflight connect as the configured runtime on the same endpoint. The installer creates or updates the function with receiver execution disabled. It removes existing non-owner function grants, including grants from PostgreSQL default privileges. Stop the receiver and disable delivery before you run `install` again. The preflight checks schema and function ownership, the fixed search path, and effective role and table privileges. Check that receiver execution is disabled.

6. As the operator, add a synthetic `GitHubWebhookBinding` row for a Personal workspace, owner, verified project repository, and explicit session association. Set `installationId`, `repositoryId`, and `accountId` to the synthetic IDs. Set `binding` to the fingerprint of the same synthetic server binding used by the verified repository.
7. Run `enable --test` with the same operator and runtime configuration. This command checks the disabled state and grants only ingest execution to the receiver. Run `check --test` again to verify the enabled state. Run `disable --test` to remove receiver execution. The disable command does not need runtime credentials.
8. Set `GITHUB_WEBHOOK_DATABASE_URL` to the receiver login URL on literal loopback. The database name must end in `_test`. Set `GITHUB_WEBHOOK_SECRET` to a synthetic high-entropy secret of 43 to 128 base64url characters. The function schema is `devws_webhook`. Run `pnpm --filter @devws/github-webhook start`. Send a synthetic signed request to `http://127.0.0.1:3097/github/webhook`. The process binds only to loopback.

Integration role tests require a disposable loopback cluster and an operator that can create roles. The tests assign synthetic passwords and use separate connections for the app and receiver. Never use a shared or hosted database for these role tests. For browser tests, `DEVWS_TEST_RUNTIME_DATABASE_URL` runs the web server as the test app login. The fixture connection still uses `TEST_DATABASE_URL`.

## Existing installation transition (Planned)

Hosted provisioning needs approval. First verify the database endpoint and inventory its roles and clients. Verify that the existing migration login has the required operator privileges. Use `DIRECT_URL` and `--development` for the reviewed development target. Use `DATABASE_URL` for the candidate app runtime connection during `check` and `enable`. Keep the direct migration connection separate. On a managed service, create limited roles with SQL. A dashboard-created administrator role has too many privileges for runtime or receiver use.

Apply the data-only migration and run `provision`. Move the application to the new runtime login first. Verify the active runtime identity and app operations. Stop or retire any app instance that still uses the migration login and remove its access to that credential. Then install the function and run the read-only preflight. Keep receiver execution disabled until these checks pass. If required privileges are unavailable, stop before activation.

## Hosted ingress and recovery (Planned)

Hosted ingress, credentials, and GitHub event subscription require separate approval. Use an isolated HTTPS receiver that cannot access the app's general database interface. Keep the GitHub webhook URL free of Vercel automation bypass credentials. Keep browser Deployment Protection in place.

If migration succeeds and deployment fails, check the serving build, migration ledger, checksum, and database objects before retrying. Keep the expanded schema and saved facts. Before an application rollback, disable webhook delivery and stop the receiver. Run the operator disable command and verify receiver execution is denied. Keep the separate runtime login, the expanded schema, the receipts, and the merge facts. Use a verified compatible build that passes checks with the limited runtime login. If the role transition fails before function installation, keep delivery disabled. Restore the last verified app configuration. After function installation, keep migration credentials out of the app. If a rollback build cannot use the limited runtime login, stop for operator recovery. Do not reverse the migration. Queues, an outbox, scheduled retries, and synchronization are deferred.

### Receiver database isolation (Planned)

The approved security boundary limits a compromised receiver credential to the reviewed ingest operation. The selected control permits `CONNECT` only to `devws_dev`. Keep that rollout gate in place unless a concrete alternative passes review and receives approval.

Before you enable the receiver login or issue its password, inventory all databases on the verified development compute that accept connections. Check the effective `CONNECT` privilege of `devws_webhook_receiver` for each database with `has_database_privilege`. The receiver must have `CONNECT` only on `devws_dev`. Check role memberships and explicit grants as well as `PUBLIC`. Repeat the check when the database inventory changes.

PostgreSQL grants `CONNECT` to `PUBLIC` by default. A revoke from one login cannot cancel that grant. The read-only development inventory found `PUBLIC CONNECT` on `postgres`, `neondb`, and `template1`. The `template0` database does not accept connections. The adapter's URL check protects the service from configuration errors. It cannot restrict another client that has the receiver password.

The catalog showed `PUBLIC` schema usage on all three siblings and temporary table privileges on `postgres` and `neondb`. On `postgres`, `PUBLIC` can read two `pg_stat_statements` views and execute four non-system routines. The catalog showed no grants to `PUBLIC` on non-system relations or routines on `neondb` or `template1`. These checks inspected grants. They did not use a receiver login or call the routines.

For each database with excess access, ask its owner to inventory the database's approved clients and migration and maintenance roles. With the owner's approval, make the change on that database only, in one transaction. Grant `CONNECT` to the approved roles explicitly, revoke the grant to `PUBLIC`, and remove any direct grant to the receiver. Confirm approved clients still connect. Check the effective database privileges again. Do not change `TEMPORARY`, schema, or object privileges in those other databases.

**Stop before handing out a receiver credential** if an owner cannot approve or make the targeted change, if the full client inventory is unavailable, or if any other database still permits the receiver. The development operator owns `neondb`. Neon owns `postgres` and `template1` through `cloud_admin`. The operator cannot change grants on those two databases. The approved client and maintenance role lists are incomplete. Keep GitHub delivery off. Keep the provisioned receiver login without a password until the privilege check passes. Then set the password privately. Use that same valid credential to verify that the receiver can connect to `devws_dev` and that each other database denies access. Check both direct and pooled endpoints where available. Give the credential to Vercel only after those checks pass.

The owner has yet to decide whether to submit the drafted Neon support request. The request asks Neon for a supported database-specific restriction and the maintenance roles that must keep access. It also asks how to terminate and verify the removal of existing direct and pooled sessions after a reset. Keep activation on hold while those answers are open.

### Retire older browser credentials (Planned)

Vercel environment variable changes apply to new deployments. Removing a URL from project settings, moving the stable alias, or stopping delivery does not invalidate a database password held by an older deployment.

1. Inventory owner-credential consumers and existing deployments on the development target. Identify any other client that needs the owner credential during the cutover.
2. With the approved deployment procedure, deploy the browser app with the pooled `devws_app_runtime` login. Verify its live role and representative app operations. Verify the app has no migration credential. The GitHub workflow uses `NEON_DEVELOPMENT_DIRECT_URL` for migrations. Keep that reference separate from the Vercel runtime settings. Record the verified limited-runtime build for rollback.
3. After the cutover, pause manual development workflow dispatches. Confirm no migration run is in progress. In the approved maintenance window, rotate the existing database owner's password through the direct operator path. Replace only the GitHub secret `NEON_DEVELOPMENT_DIRECT_URL` with the new direct credential. Update any separately approved operator reference. Do not give the new password to any browser deployment. A brief pause in migration dispatch is necessary between rotation and verification.
4. Retire older owner-backed deployments and end all sessions that authenticated as that owner before the rotation, including pooled sessions. Use supported database and pool controls. Verify the old credential fails authentication through the direct and pooled paths. Verify no pre-rotation owner sessions remain. Check the new direct credential and run the read-only migration compatibility check with it. Confirm the new GitHub secret was saved. Then permit workflow dispatch again.
5. Stop before ingest installation if the operator cannot invalidate old pooled sessions, verify rejection of the old credential, or update the GitHub migration secret in the same window. No such hosted capability has been exercised in this slice. Keep delivery off and the limited browser runtime active. For rollback, use a verified build with the limited runtime and current settings. Do not promote an older artifact that holds the owner credential.

Neon's [password reset procedure](https://neon.com/docs/reference/api/branches/reset-project-branch-role-password) says the reset drops compute endpoint connections and the old password remains valid until the operation completes. It does not say whether idle, previously authenticated PgBouncer client connections are closed. A new login failure or an empty PostgreSQL session list cannot establish that those clients lost access. Get the supported invalidation and verification procedure from Neon before the cutover.

### Vercel adapter (Implemented locally)

Use a separate receiver-only Vercel project. Set its root directory to `apps/github-webhook`. Use the default Node.js function builder and Node.js 24 as specified in `package.json`. Enable system environment variables for the receiver project. The entry point is `POST /api/github/webhook`. The receiver project can accept public HTTPS requests. Keep Deployment Protection on the existing browser project.

Set `GITHUB_WEBHOOK_DATABASE_HOST` to the independently verified direct Neon endpoint hostname. Use the receiver login for `GITHUB_WEBHOOK_DATABASE_URL`. Its target must match that hostname on port 5432, use database `devws_dev`, and specify only `sslmode=verify-full`. The adapter verifies the database certificate and hostname. It rejects a pooler hostname, an alternate role, and URL parameters that change the connection. Set `GITHUB_WEBHOOK_SECRET` as a separate sensitive secret. Set these values only in the receiver project's Production environment. The adapter does not use a browser credential, an App private key, or a Vercel automation bypass credential. The loopback receiver still accepts only its guarded test database configuration.

The function streams and verifies the raw body before JSON parsing. Its body deadline is 2.5 seconds and its function limit is 8 seconds. The direct database pool is small and uses fixed connection, lock, statement, and query timeouts. Confirm hosted runtime support, endpoint reachability, certificate verification, and the cold and warm response times before you activate GitHub delivery. Hosted latency is unverified.
