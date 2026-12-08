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

Provisioning preserves existing `PUBLIC` grants in the application database, including `USAGE` on schema `public` and database `TEMPORARY`. It does not change `neon_service` or any other existing client role. Schema usage permits name lookup. Access to an application table or routine also requires a grant on that object. The receiver has no application table grants. The runtime has only the required application grants. The preflight rejects unexpected table access, callable application routines, role membership, database or schema `CREATE` privileges, and unexpected permanent object ownership.

The login roles can create objects in their own temporary schemas when the database grants `TEMPORARY`. Those objects can use storage during the session. Catalog visibility and normal PostgreSQL built-in routines, including the large-object API, also remain available. These capabilities do not grant access to application tables. Provisioning sets the search path of the four existing timer and billing routines to `pg_catalog, public, pg_temp` to prevent temporary tables from shadowing application tables. It checks the exact routine signatures, owner, invoker mode, and fixed path. The existing timer overlap routine still requires the caller's own table access. The ingest function uses only `pg_catalog, pg_temp` and qualified application tables.

## Operator procedure (Implemented locally)

1. Verify the isolated database and its migration ledger. Use an operator login that owns the database and application objects. The login needs `CREATEROLE` when it first creates the dedicated roles, or admin access to the pre-provisioned roles. PostgreSQL superuser access is unnecessary. Use a direct connection.
2. Apply the migration with the guarded migration command. Verify that the application schema is `public`.
3. Supply the operator connection through `TEST_DATABASE_URL` using the process environment. The script does not read `.env`. Run the following commands from the repository root.

   ```sh
   pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts provision --test
   ```

   `provision` creates missing roles without passwords. It checks the attributes of existing roles, sets the four application routine paths, and grants the required app table access. These changes occur in one transaction. If a check fails, the transaction rolls back. The command stops if the ingest schema already exists. It does not install the function.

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

Apply the data-only migration before you run `provision`. Before hosted provisioning, record the application database and schema grants, the four current routine paths, and the role inventory. Confirm the operator owns the database and application routines. Confirm the scope of the dedicated roles and verify that no existing client loses access. After provisioning, compare the grants and confirm the ingest schema is absent. If the command fails, check that the transaction left the recorded grants and paths unchanged before requesting any corrective action. After a successful commit, restoring prior routine paths requires separate approval. Keep the fixed paths while the limited roles can use temporary objects and have app access.

Move the application to the new runtime login first. Verify the active runtime identity and app operations. Stop or retire any app instance that still uses the migration login and remove its access to that credential. Then install the function and run the read-only preflight. Keep receiver execution disabled until these checks pass. If required privileges are unavailable, stop before activation.

## Hosted ingress and recovery (Planned)

Get the owner's approval before each hosted change. The owner enters passwords in private. Use an isolated HTTPS receiver that cannot access the app's general database interface. Keep the GitHub webhook URL free of Vercel automation bypass credentials. Keep browser Deployment Protection in place.

Request the first approval for the browser app deployment and the additive `20261211120000_github_merge_webhook` migration only. Leave the existing runtime credential in place. If the migration succeeds and the deployment fails, inspect the serving build, ledger, and schema. Keep the expanded schema and the existing data. The previous browser build is compatible with the expanded schema at this stage. Stop and report the state before any retry or recovery change.

If migration succeeds and deployment fails, check the serving build, migration ledger, checksum, and database objects before retrying. Keep the expanded schema and saved facts. Before an application rollback, disable webhook delivery and stop the receiver. Run the operator disable command and verify receiver execution is denied. Keep the separate runtime login, the expanded schema, the receipts, and the merge facts. Use a verified compatible build that passes checks with the limited runtime login. If the role transition fails before function installation, keep delivery disabled. Restore the last verified app configuration. After function installation, keep migration credentials out of the app. If a rollback build cannot use the limited runtime login, stop for operator recovery. Do not reverse the migration. Queues, an outbox, scheduled retries, and synchronization are deferred.

### Receiver database isolation (Planned)

The approved boundary for application data limits the receiver to the reviewed ingest operation in `devws_dev`. The owner accepts residual access to Neon-owned sibling databases on the development compute. This decision used guidance from Neon's docs-based AI. Neon Support has not confirmed that guidance. The decision applies only to development and authorizes no hosted change.

Before you enable the receiver login or issue its password, inventory all databases on the verified development compute that accept connections. Check the effective `CONNECT` privilege of `devws_webhook_receiver` for each database with `has_database_privilege`. Check role memberships, explicit grants, and `PUBLIC`. Stop on unexpected databases or privileges. Repeat the check when the database inventory changes.

PostgreSQL grants `CONNECT` to `PUBLIC` by default. A revoke from one login cannot cancel that grant. The read-only development inventory found `PUBLIC CONNECT` on `postgres`, `neondb`, and `template1`. The `template0` database does not accept connections. The adapter's URL check protects the service from configuration errors. It cannot restrict another client that has the receiver password.

The catalog showed `PUBLIC` schema usage on all three siblings and temporary table privileges on `postgres` and `neondb`. On `postgres`, `PUBLIC` can read two `pg_stat_statements` views and execute four non-system routines. The catalog showed no grants to `PUBLIC` on non-system relations or routines on `neondb` or `template1`. These checks inspected grants. They did not use a receiver login or call the routines. The owner accepts the residual exposure on `postgres` and `template1`, including catalog access and the observed temporary-object, view, and routine grants on `postgres`.

The development operator owns `neondb`. Confirm its approved clients and the exact `CONNECT` grants their roles need, including approved migration and maintenance access. Stop if the list is incomplete. With separate approval, grant `CONNECT` explicitly to those roles, revoke it from `PUBLIC`, and remove any direct grant to the receiver. Make these changes in one transaction on `neondb` only. Confirm approved clients can still connect and check the effective privileges again. Leave Neon-owned `postgres`, `template1`, and Neon internal roles untouched. Leave temporary table, schema, and object privileges unchanged on sibling databases.

**Stop before handing out a receiver credential** if the `neondb` change cannot be made safely or the receiver still has effective `CONNECT` there. Keep the provisioned receiver login without a password until the privilege check passes. After separate approval, the owner sets the password privately. Use the same valid credential to verify connection to `devws_dev` and denial on `neondb` through the direct and pooled endpoints where available. Verify execute-only access to the application ingest function before giving the credential to Vercel. Keep GitHub delivery off until all remaining rollout checks pass and the owner approves activation.

### Prepare the limited runtime credential (Implemented locally)

The operator tool tests credential provisioning on disposable local PostgreSQL. Hosted provisioning is on hold. The hosted command now reports `neon_first_password_path_unavailable` before it prompts for credentials or connects to Neon or Vercel. This applies with DDL forwarding enabled, disabled, or unavailable to inspect. Do not disable DDL forwarding.

[Neon's role documentation](https://neon.com/docs/manage/roles#set-a-first-password-on-a-role-created-with-sql) requires a plaintext first password for an existing SQL-created passwordless role. It rejects prehashed passwords and specifies at least 60 bits of entropy. The Console, CLI, and API can reset the password only after the role has one. A reset preserves role attributes, memberships, and grants. [Neon's public compute code](https://github.com/neondatabase/neon/blob/fa504217c61bbcaf5c512d75830564541f917f8f/pgxn/neon/neon_ddl_handler.c#L248-L334) forwards role changes during pre-commit and can report the control-plane error body. The observed failed COMMIT is consistent with that sequence. The exact error from that attempt is unknown.

Neon documents that plaintext password SQL can appear in query statistics and SQL Editor history. Verified TLS protects the connection. It does not redact server-side records. A temporary plaintext first password followed by an API reset would preserve the role, but the temporary password could remain usable if the reset fails. Before implementing that path, obtain evidence that the first-password method does not record usable credentials on success or failure. Keep the existing limited role. Do not create a replacement API role.

The planned hosted operation sets a password only for `devws_app_runtime` in `devws_dev` and changes only the existing Production Secret named `DATABASE_URL` on `nasko5/devws-development`. It does not deploy. The serving deployment keeps the credential it received at deployment time. The owner login and the GitHub migration secret remain in service. Keep the receiver passwordless.

Before hosted use, verify the approved direct Neon hostname, Vercel team ID, project ID, and stable alias from independent development records. Confirm that there is no deployment in progress. Hold workflow dispatches and concurrent credential or Vercel setting edits. Verify authorization to edit the existing Secret. Confirm that the owner can restore the verified legacy pooled URL through a private channel if necessary. Do not recover it from a deployment bundle or retrieve the current Secret value. Stop if that recovery path is unavailable. The tool checks the PostgreSQL logging settings it can inspect. Use the provider control planes as trusted destinations for the verifier and the Secret. Stop if a known logging or tracing integration records either value.

This command is a reference for the hosted interface. Wait for a reviewed first-password implementation and separate approval before use. Use the owner's private Linux terminal. Do not use a recorded terminal, shell tracing, a debugger, or a terminal relay. Turn off core dumps. Replace the three placeholders with the independently verified hostname and IDs. They are target identifiers, not credentials.

```sh
ulimit -c 0
env -i PATH="$PATH" node --disable-sigusr1 apps/web/scripts/runtime-credential-operator.ts \
  <direct-neon-host> <vercel-team-id> <vercel-project-id>
```

The previous interface used hidden prompts for the existing direct operator URL and an authorized Vercel token. Do not enter these values through agent tools or chat. The local test path checks the passwordless login and the absence of ingest. It sends a SCRAM verifier to disposable PostgreSQL and a pooled URL to a fake Vercel API. It tests the confirmation, fresh password authentication, and updated setting metadata. The future hosted path must verify certificates for both destinations. Only `both_confirmed` permits preparation for a later deployment approval.

The Vercel credential must be an authorized Vercel REST API access token from the operator's private credential source. The tool uses that token as the bearer credential for `api.vercel.com`. Its identity needs read access to the project, stable domain, and environment-variable metadata, and edit access to the existing Production Secret. Use the same token for the read-only preflight and any later approved write. A successful read verifies only read access. A connector response or a dashboard Edit control cannot establish this token's edit authority. The tool does not read a dashboard session, CLI session, environment variable, or GitHub deployment secret for authentication.

#### Partial completion (Planned)

Keep the serving deployment in place. Do not dispatch a deployment after any result other than `both_confirmed`. The two writes do not form one transaction. An interruption after confirmation can leave either write unconfirmed.

| Result                                                                | Operator action                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A preflight failure, cancellation, or `postgres_update_not_committed` | Check the reported boundary. No Vercel change was sent. If the process was interrupted, first verify the role state with a read-only check.                                                                                                                                           |
| `postgres_commit_unconfirmed`                                         | Check only whether the runtime login has a verifier. No Vercel change was sent. Do not read the verifier.                                                                                                                                                                             |
| `postgres_committed_vercel_not_sent`                                  | The runtime login can have a verifier. The Vercel write did not start. Do not deploy or reuse the password.                                                                                                                                                                           |
| `vercel_update_unconfirmed` or abrupt exit                            | Treat the Secret as possibly replaced. Check the authorized Vercel operation and setting metadata. An unchanged timestamp alone does not prove that an outstanding request cannot still apply. Do not retry, clear the login, or dispatch a workflow while that result is unresolved. |

The operator requires a `COMMIT` command tag before it tries pooled authentication. A `ROLLBACK` tag confirms that the password update did not commit. The operator cannot confirm a commit after a timeout or loss of the connection before acknowledgment. Wait for the previous operator session to end before using the passwordless result to make a recovery decision. The database can still finish a commit after the client exits. Get new approval before another credential run. For database write failures, the operator reports only a fixed stage, an approved SQLSTATE or fixed outcome, and a fixed command-tag label.

The tool cannot retrieve the new or previous Secret or resume a write after exit. To return to the initial state, first establish that any pending Vercel request has settled. If necessary, obtain separate approval to restore the known legacy pooled URL privately and confirm Vercel accepted the change for the same setting. Then, only after confirming that no deployment uses the limited login, obtain separate approval to return that login to its passwordless state. Never change the migration login in this recovery. If request settlement or the known legacy URL is unavailable, stop and leave the serving deployment in place.

#### Local verification (Implemented)

Use a fresh disposable PostgreSQL cluster on literal loopback with SCRAM for TCP connections. Use a private socket directory named `/tmp/devws-runtime-credential.XXXXXX` and an unused unprivileged port. The test creates a dedicated synthetic database and roles. It never uses the application's environment file. Set only the socket path and port for the test process and run:

```sh
pnpm --filter @devws/web exec node --test scripts/runtime-credential-operator.test.ts
```

Use `DEVWS_CREDENTIAL_TEST_SOCKET` and `DEVWS_CREDENTIAL_TEST_PORT` for the socket path and port. Start PostgreSQL with `lc_messages=C` and `log_min_error_statement=error`. Send its output to `server.log` in the private socket directory. The test substitutes a fake Vercel API. It enables statement logging in the synthetic session after the quiet preflight. It forces a role permission failure and a statement timeout in the nested password update. It checks the server log, client error, and tool status for credential material. Stop and discard the temporary cluster after the run. The real Neon pooler, the specific hosted logging configuration, and Vercel write authorization remain unverified.

### Retire older browser credentials (Planned)

Vercel environment variable changes apply to new deployments. Removing a URL from project settings, moving the stable alias, or stopping delivery does not invalidate a database password held by an older deployment.

1. Inventory owner-credential consumers and existing deployments on the development target. Identify any other client that needs the owner credential during the cutover.
2. With the approved deployment procedure, deploy the browser app with the pooled `devws_app_runtime` login. Verify its live role and representative app operations. Verify the app has no migration credential. The GitHub workflow uses `NEON_DEVELOPMENT_DIRECT_URL` for migrations. Keep that reference separate from the Vercel runtime settings. Record the verified limited-runtime build for rollback.
3. After the cutover, pause manual development workflow dispatches. Confirm no migration run is in progress. In the approved maintenance window, the owner rotates the development `neondb_owner` password and enters credentials privately. Wait for the reset operation to complete. With approval, the owner replaces the GitHub secret `NEON_DEVELOPMENT_DIRECT_URL` with the new direct credential. Update any separately approved operator reference. Keep the new credential out of browser deployments.
4. Retire older owner-backed deployments. Use `pg_stat_activity` and the client inventory to identify eligible pre-rotation client backends for `neondb_owner` on the development target. Terminate only confirmed legacy backends that the operator is authorized to terminate. Exclude the current operator session, unrelated clients, and Neon maintenance sessions. Stop if an eligible backend cannot be safely identified or terminated. Check that the identified backends are gone.
5. From private clients, verify that new connections with the old credential fail authentication through both the direct and pooled endpoints. If pre-rotation test connections were available, check them with reconnect disabled and record the result. Verify the new direct credential with the read-only migration compatibility check and confirm the GitHub migration reference was updated. Resume workflow dispatch only after these checks pass. Keep delivery off if an observed legacy session still works, an eligible backend remains, or any required check fails.

Neon's [password reset procedure](https://neon.com/docs/reference/api/branches/reset-project-branch-role-password) says the reset drops compute endpoint connections and the old password remains valid until the operation completes. `pg_stat_activity` shows PostgreSQL backends. It cannot prove that the pooler invalidated every idle client socket. Rejection of the old password for new connections also cannot prove that. The owner accepts this uncertainty for development after the checks above pass.

### Vercel adapter (Implemented locally)

Use a separate receiver-only Vercel project. Set its root directory to `apps/github-webhook`. Use the default Node.js function builder and Node.js 24 as specified in `package.json`. Enable system environment variables for the receiver project. The entry point is `POST /api/github/webhook`. The receiver project can accept public HTTPS requests. Keep Deployment Protection on the existing browser project.

Set `GITHUB_WEBHOOK_DATABASE_HOST` to the independently verified direct Neon endpoint hostname. Use the receiver login for `GITHUB_WEBHOOK_DATABASE_URL`. Its target must match that hostname on port 5432, use database `devws_dev`, and specify only `sslmode=verify-full`. The adapter verifies the database certificate and hostname. It rejects a pooler hostname, an alternate role, and URL parameters that change the connection. Set `GITHUB_WEBHOOK_SECRET` as a separate sensitive secret. Set these values only in the receiver project's Production environment. The adapter does not use a browser credential, an App private key, or a Vercel automation bypass credential. The loopback receiver still accepts only its guarded test database configuration.

The function streams and verifies the raw body before JSON parsing. Its body deadline is 2.5 seconds and its function limit is 8 seconds. The direct database pool is small and uses fixed connection, lock, statement, and query timeouts. Confirm hosted runtime support, endpoint reachability, certificate verification, and the cold and warm response times before you activate GitHub delivery. Hosted latency is unverified.
