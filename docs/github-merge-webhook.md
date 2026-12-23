# GitHub merge webhook

## Personal App access events (Implemented in the repository, G4 part 1)

Use `POST /api/github/app-webhook` on the separate development receiver. For loopback tests use `POST /github/app-webhook`. The path selects the signing secret. The App route requires a valid `GITHUB_APP_ID`, a separate `GITHUB_APP_WEBHOOK_SECRET` and the receiver database configuration. On the hosted route, incomplete settings or a shared secret give the unknown path response. The pilot keeps its own route, secret, function and delivery ledger.

Both routes check [GitHub's SHA-256 signature](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) on the original bytes before JSON parsing. The signature covers the body. The event header selects the parser. The delivery header supplies no authority. The [intake limits](v0.5-outbox.md#intake-implemented-v05) apply to both routes.

GitHub sends [installation](https://docs.github.com/en/webhooks/webhook-events-and-payloads#installation) and [installation_repositories](https://docs.github.com/en/webhooks/webhook-events-and-payloads#installation_repositories) automatically to Apps. Neither event has a subscription switch. Subscribe to [repository](https://docs.github.com/en/webhooks/webhook-events-and-payloads#repository) with Metadata read access. See the [official action and field definitions](https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json) under `x-webhooks` and `components.schemas`.

| Event                       | Actions that cause a check                                                     | Scope                                                                                                                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `installation`              | `created`, `deleted`, `suspend`, `unsuspend`, `new_permissions_accepted`       | The installation                                                                                                                                                                                     |
| `installation_repositories` | `added`, `removed`                                                             | IDs in `repositories_added` or `repositories_removed` for the action. An empty array selects the installation. GitHub can send an empty removal array on a change from all to selected repositories. |
| `repository`                | `archived`, `unarchived`, `renamed`, `transferred`, `privatized`, `publicized` | Only `repository.id` in the installation                                                                                                                                                             |

Access events apply to Personal and Team connections. Match the configured App and `installation.id`. If present, `installation.app_id` must match. A full installation can include `account.id`. A repository event can have only the short installation object. In that case the receiver uses `repository.owner.id` for the account check. The receiver accepts only positive safe integer IDs.

**Delivery limits.** In the [GitHub event definitions](https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json), see `repository-deleted` and `repository-transferred`. GitHub does not send repository deletion to Apps. A transfer goes only to the new account with the App installed and the Repository subscription. Do not expect a transfer event on the old installation. A missing event leaves the ten-minute limit in effect. The same limit applies if an event arrives during the first repository choice before the server saves the connection. A lost connection still gets the event time. An event during recovery requires another check on the next request.

A valid access event gives HTTP 200 with outcome `recheck` after the database call, even without a match. A signed [ping](https://docs.github.com/en/webhooks/webhook-events-and-payloads#ping) gives `ping`. For `pull_request`, see [App merges](#personal-app-merges-implemented-g4-part-2). Other events give `ignored`. No response indicates a workspace, row count or access state. Database failure gives 503. The receiver saves no payload, digest or delivery ID for these requests.

[GitHub limits payloads to 25 MB](https://docs.github.com/en/webhooks/webhook-events-and-payloads#payload-cap) and omits larger deliveries. The receiver rejects bodies above 1 MiB. [GitHub expects a 2xx response within ten seconds](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks). [Delivery order can change](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/troubleshooting-webhooks#webhooks-deliveries-are-out-of-order). GitHub does not retry failures automatically. After repair, [redeliver manually within three days](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks#redelivering-github-app-webhooks). [Redelivery keeps the delivery ID](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks#use-the-x-github-delivery-header). For an oversized or missing delivery, use a manual access check.

After bulk changes, check GitHub for failed deliveries. A hosted process returns 503 when both database connections are busy. Without redelivery or a manual check, users can lose the immediate access check. The app can use the previous access decision for up to ten minutes.

### Personal App merges (Implemented, G4 part 2)

Subscribe to [Pull requests](https://docs.github.com/en/webhooks/webhook-events-and-payloads#pull_request). The GitHub App needs at least read access to Pull requests. The receiver accepts `pull_request` with action `closed` and `pull_request.merged` set to `true`. It checks the number, state, UTC merge time, repository and base repository as for the pilot. The signed installation must match. If present, the signed App and installation account IDs must match the configured App and repository owner.

The receiver checks Personal and Team workspaces in workspace ID order. Team session links use the same function. The [session list](api.md#team-github-items-implemented-g5-part-2) limits marker visibility. The current Owner must have the Owner membership and be the connector. The active project must have a saved connection for this App, installation, repository and account with no recorded loss. At least one active completed session link in that project must have a connection ID and match the account, repository and number. A new connection to the same repository and account can qualify an old link.

The receiver holds one pool connection. Each function call commits at most one workspace. A local error or lock timeout rolls back that call. PostgreSQL logs a fixed message and the SQLSTATE for a caught failure. The receiver continues and returns 503 at the end. Deadline expiry or loss of the database connection also gives 503. After repair, redeliver the event manually. The receiver skips recorded workspaces. The first merge time stays fixed. Success gives HTTP 200 with `{"outcome":"processed"}` for new facts, repeats and no matches. Neither logs nor responses include the position or count.

The [session list](api.md#session-merge-status-implemented-g4-part-2) shows the merge immediately after commit. No outbox event is necessary. A merge changes no connection, check time, task, time entry or link. There is no backfill. Creating a link does not create a fact. A later link can show an existing fact. Redelivery checks the links then present. If the repository moves to another project, the fact stays in the original project, even after redelivery.

### Development activation (Planned, owner)

Get separate approval for each hosted change. Keep production and user App delivery off. Verify the development target and migration ledger. Keep the pilot binding and signing secret.

**Before step 1**, run the state query below. If either App function is present, stop App delivery. Run `pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts disable --development --app`. Verify that each installed App function is disabled. A G4 part 1 installation has only the access function. Apply the migrations through [Team grants](database.md#team-github-connections-implemented-g5-part-1). In this state run step 3 to install the pair before any pilot preflight. Use the same catalog evidence procedure if necessary. A partial pair fails preflight.

Update any pilot function from before G3 part 2. If you are not sure, do the update. It is safe to repeat. Follow all eleven steps in [GitHub session link origin](database.md#github-session-link-origin-implemented-g3-part-2). This causes a short pilot pause. Stop pilot delivery and the receiver. Run `disable --development` without `--app`. Apply all pending migrations through `20261223160000_github_team_grants`. Run `install --development` and `check --development` without `--app`. Verify disabled execution and the new `connectionId` grant before you deploy the new web app. Never deploy it with the old pilot function. Verify readiness. Enable pilot execution and verify it. Start the receiver and resume pilot delivery. In steps 1 and 2, verify the migration and deployment if already complete.

If only the hosting service has the runtime credential, use [catalog evidence](#development-catalog-evidence-for-install-and-check-implemented-v03) for each install and disabled check, including the pilot update. Use the [guarded SQL](#development-execution-without-the-runtime-credential-planned) for activation and state checks. The evidence check requires disabled execution. The `enable` command rejects evidence.

1. Keep delivery off for the user App. Apply any pending [access](database.md#github-access-events-implemented-g4-part-1), [App merge](database.md#github-app-merges-implemented-g4-part-2) and `20261223160000_github_team_grants` migrations. Check the runtime column grant and the hourly worker.
2. Deploy the web version that reads `recheckAt` and App merge facts. Verify readiness and the limited runtime login. Retire older readers before activation.
3. Use the [operator procedure](#operator-procedure-implemented-v03) with the direct operator connection in `DIRECT_URL`. If available, supply the direct runtime connection in `DATABASE_URL`. Otherwise append `--catalog-evidence PID UTC_QUERY_START` after `--app` with a fresh observation for each command. Provision roles only on a new installation. Record the pilot execution state if installed. Run the following commands from the repository root.

   ```sh
   pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts install --development --app
   pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts check --development --app
   ```

4. Verify that both App functions exist and execution is disabled for both. If the pilot is installed, verify its original state with the SQL state query or a direct runtime check without `--app`. The preflight checks the combined grants and all installed functions. The App commands operate on the access and merge functions together. Use the same flag with `--test` on loopback.
5. Set the user App ID and a new random signing secret of 43 to 128 base64url characters in the development receiver. Use the existing restricted receiver login. Keep App tokens, private keys and browser credentials out of the receiver. Deploy the receiver. Check the App route with a signed ping. If the pilot is configured, check its own signed ping. Verify that each route rejects the other key.
6. With the runtime credential, run `pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts enable --development --app`. Repeat the direct App check. Otherwise use the guarded App SQL block and the state query. Verify enabled execution for both App functions and the original pilot state.
7. Set the HTTPS App URL and the matching secret in the development GitHub App. Select Repository and Pull requests events. Verify read access to Pull requests. Activate delivery last. Verify a signed delivery on a test connection. Check that the next read verifies access. Merge a linked test PR with approval. Verify the immediate marker and the pilot behavior. Keep payloads and credentials out of the report.
8. For rollback, stop user App delivery first. Run `pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts disable --development --app`. Verify disabled execution for both App functions. Restore the receiver or web version as necessary. Keep the migration and grants. G4 part 1 ignores App merge facts. Earlier readers also ignore the check timestamp. Repeat the checks before activation.

### Development execution without the runtime credential (Planned)

Use this state query on the approved direct development database before and after each change. An absent function gives no row.

```sql
SELECT oid::regprocedure, has_function_privilege('devws_webhook_receiver', oid, 'EXECUTE') AS enabled
FROM pg_catalog.pg_proc WHERE oid IN (
  to_regprocedure('devws_webhook.github_webhook_ingest(uuid,text,text,text,text,bigint,timestamptz)'),
  to_regprocedure('devws_webhook.github_webhook_access(text,text,text,text[])'),
  to_regprocedure('devws_webhook.github_webhook_merge(text,text,text,text,bigint,timestamptz,uuid)'));
```

Keep delivery off for the selected route. Run its disabled `check` with fresh catalog evidence immediately before activation. Stop on failure. SQL cannot authenticate a separate runtime connection.

Use the same direct operator environment as for catalog evidence. In Bash at the repository root, define this function. It runs the SQL between the same two database checks as `enable` in one transaction. Each check includes all installed functions, all table and column grants, role boundaries and callable routines. Run the SQL only through this function. A failed check prevents commit.

```sh
devws_grant_webhook_execution() {
  pnpm --filter @devws/web exec node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { Client } from "pg";
    import { assertCatalogTarget, assertOperator, checkWebhook } from "./scripts/webhook-db-roles.ts";
    const kind = process.argv[1];
    let db;
    try {
      if (process.env.PGOPTIONS || !["pilot", "app"].includes(kind)) throw new Error();
      const url = assertCatalogTarget(process.env.DIRECT_URL, process.env.WEBHOOK_DEVELOPMENT_DB_HOST);
      const sql = readFileSync(0, "utf8");
      db = new Client({
        host: url.hostname, port: 5432, user: "neondb_owner", database: "devws_dev",
        password: decodeURIComponent(url.password), ssl: { rejectUnauthorized: true },
        options: "-c timezone=UTC", connectionTimeoutMillis: 5000, statement_timeout: 10000
      });
      await db.connect();
      await db.query("BEGIN");
      await db.query("SET LOCAL search_path = pg_catalog, pg_temp");
      await db.query("SET LOCAL lock_timeout = 3000");
      await assertOperator(db, "devws_dev");
      await checkWebhook(db, kind, false);
      await db.query(sql);
      await checkWebhook(db, kind, true);
      await db.query("COMMIT");
    } catch {
      console.error("webhook_activation_failed");
      process.exitCode = 1;
    } finally {
      await db?.end();
    }
  ' "$1"
}
```

For the pilot update, run this guarded SQL block.

```sh
devws_grant_webhook_execution pilot <<'SQL'
SET LOCAL ROLE devws_webhook_owner;
GRANT EXECUTE ON FUNCTION devws_webhook.github_webhook_ingest(uuid,text,text,text,text,bigint,timestamptz) TO devws_webhook_receiver;
RESET ROLE;
SQL
```

For App activation, run this guarded SQL block.

```sh
devws_grant_webhook_execution app <<'SQL'
SET LOCAL ROLE devws_webhook_owner;
GRANT EXECUTE ON FUNCTION devws_webhook.github_webhook_access(text,text,text,text[]) TO devws_webhook_receiver;
GRANT EXECUTE ON FUNCTION devws_webhook.github_webhook_merge(text,text,text,text,bigint,timestamptz,uuid) TO devws_webhook_receiver;
RESET ROLE;
SQL
```

Repeat the state query. Verify that only the selected route changed. Both App rows must have the same state. On error or uncertain commit, keep delivery off and inspect the state before recovery.

## Behavior (Implemented, v0.3)

The development pilot route accepts the GitHub App `pull_request` event when the action is `closed` and the pull request is merged. A signed `ping` does not write data. Other events do not change the app.

On the project Time page, the owner can see **Merged** and the merge time for an explicitly linked pull request. The app matches the saved project, repository ID, and pull request number. Use the same authorization and link-opening checks as for an existing association. Do not fetch GitHub on page load. Do not create links, change tasks, or change time entries.

An accepted merge fact stays in the project after archive, disconnect, or confirmed loss of access. The marker stays on the saved association. The existing link checks determine if the destination is available. If the owner removes the association, its marker is no longer visible. Reconnecting does not rewrite a merge fact or move it to a different project. A merge accepted for one project never appears in another project. A new merge requires an active connection and a matching active session association. An ignored delivery does not store a receipt or a merge fact. There is no automatic backfill.

## Intake and local setup (Implemented, v0.3)

The local receiver stops with `invalid_configuration` if either App setting is present and the App configuration is invalid. If the pilot secret is missing or empty, a valid App configuration starts the local receiver with the pilot route disabled (404). Without either route the receiver stops.

The pilot uses a dedicated POST route on the separate receiver. Verify the SHA-256 HMAC on the raw request body before JSON parsing. Limit the body to 1 MiB. Bound request, database connection, and statement times. Use fixed responses. Keep payloads, headers, keys, connection strings, and raw errors out of diagnostics.

Use a webhook signing secret distinct from the GitHub App private key. Give the receiver only a dedicated database credential. The ingest operation checks the signed installation ID, repository ID and owner ID against the operator binding. It checks the current Personal workspace owner and verified, active project connection under the project lock. The signature authenticates the body only. Do not use the delivery ID or event header as proof of identity.

Store the first accepted delivery receipt and the merge fact in one transaction. The first accepted fact fixes the merge timestamp. An exact accepted delivery retry succeeds without an additional write, even if the project later disconnects. A reused accepted delivery ID with a different body digest conflicts. A new delivery ID for the same merge returns a duplicate outcome without writing a receipt or a fact. Return success for a write after the database commits. After a temporary failure, inspect the fixed outcome and use GitHub's manual redelivery control. GitHub does not automatically redeliver failed deliveries.

<a name="database-roles-implemented-locally"></a>

## Database roles (Implemented, v0.3)

Use an isolated PostgreSQL 17 or later database for tests. The ordinary migration adds empty tables and an index. It does not create roles, create the ingest function, or grant access. The index build can briefly block writes to the association table. The previous application can use the expanded schema.

Use three separate login identities. Keep the existing database owner for migrations. Use `devws_app_runtime` to run the application. Use `devws_webhook_receiver` in the receiver only. The `devws_webhook_owner` role has `NOLOGIN`. It owns only the installed receiver functions in schema `devws_webhook`. The app and receiver cannot assume this role. The operator permits the migration identity to assume this role to install the function and manage its grants.

The installer grants the app the table operations it needs. It grants the app read access to merge facts. It gives the app no access to the binding or delivery receipts. The function owner receives column privileges for its queries and inserts. PostgreSQL also requires an update privilege on at least one column of each table it locks. The installer removes the owner’s temporary schema create privilege after it installs the function.

Provisioning preserves existing `PUBLIC` grants in the application database, including `USAGE` on schema `public` and database `TEMPORARY`. It does not change `neon_service` or any other existing client role. Schema usage permits name lookup. Access to an application table or routine also requires a grant on that object. The receiver has no application table grants. The runtime has only the required application grants. The preflight rejects unexpected table access, callable application routines, role membership, database or schema `CREATE` privileges, and unexpected permanent object ownership.

The login roles can create objects in their own temporary schemas when the database grants `TEMPORARY`. Those objects can use storage during the session. Catalog visibility and normal PostgreSQL built-in routines, including the large-object API, also remain available. These capabilities do not grant access to application tables. Provisioning sets the search path of the four existing timer and billing routines to `pg_catalog, public, pg_temp` to prevent temporary tables from shadowing application tables. It checks the exact routine signatures, owner, invoker mode, and fixed path. The existing timer overlap routine still requires the caller's own table access. The ingest function uses only `pg_catalog, pg_temp` and qualified application tables.

## Operator procedure (Implemented, v0.3)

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

Set `GITHUB_WEBHOOK_TRUSTED_PROXY=1` on a production-mode local receiver only if all traffic comes from a trusted reverse proxy. Configure the proxy to replace `X-Forwarded-Proto` with the public request scheme. The receiver uses that header to send HSTS for HTTPS.

Integration role tests require a disposable loopback cluster and an operator that can create roles. The tests assign synthetic passwords and use separate connections for the app and receiver. Never use a shared or hosted database for these role tests. For browser tests, `DEVWS_TEST_RUNTIME_DATABASE_URL` runs the web server as the test app login. The fixture connection still uses `TEST_DATABASE_URL`.

## Existing installation transition (Implemented, v0.3, development)

The development transition is recorded in the handoffs below. For a new installation, hosted provisioning needs approval. First verify the database endpoint and inventory its roles and clients. Verify that the existing migration login has the required operator privileges. Use `DIRECT_URL` and `--development` for the reviewed development target. Use `DATABASE_URL` for the candidate app runtime connection during `check` and `enable`. Keep the direct migration connection separate. On a managed service, create limited roles with SQL. A dashboard-created administrator role has too many privileges for runtime or receiver use.

Apply the data-only migration before you run `provision`. Before hosted provisioning, record the application database and schema grants, the four current routine paths, and the role inventory. Confirm the operator owns the database and application routines. Confirm the scope of the dedicated roles and verify that no existing client loses access. After provisioning, compare the grants and confirm the ingest schema is absent. If the command fails, check that the transaction left the recorded grants and paths unchanged before requesting any corrective action. After a successful commit, restoring prior routine paths requires separate approval. Keep the fixed paths while the limited roles can use temporary objects and have app access.

Move the application to the new runtime login first. Verify the active runtime identity and app operations. Stop or retire any app instance that still uses the migration login and remove its access to that credential. Then install the function and run the read-only preflight. Keep receiver execution disabled until these checks pass. If required privileges are unavailable, stop before activation.

<a name="hosted-ingress-and-recovery-planned"></a>

## Hosted ingress and recovery (Implemented, v0.3, development)

Development ingress is active in the recorded deployment. Get the owner's approval before each hosted change. The owner enters passwords in private. Use an isolated HTTPS receiver that cannot access the app's general database interface. Keep the GitHub webhook URL free of Vercel automation bypass credentials. Keep browser Deployment Protection in place.

Request the first approval for the browser app deployment and the additive `20261211120000_github_merge_webhook` migration only. Leave the existing runtime credential in place. If the migration succeeds and the deployment fails, inspect the serving build, ledger, and schema. Keep the expanded schema and the existing data. The previous browser build is compatible with the expanded schema at this stage. Stop and report the state before any retry or recovery change.

If migration succeeds and deployment fails, check the serving build, migration ledger, checksum, and database objects before retrying. Keep the expanded schema and saved facts. Before an application rollback, disable webhook delivery and stop the receiver. Run the operator disable command and verify receiver execution is denied. Keep the separate runtime login, the expanded schema, the receipts, and the merge facts. Use a verified compatible build that passes checks with the limited runtime login. If the role transition fails before function installation, keep delivery disabled. Restore the last verified app configuration. After function installation, keep migration credentials out of the app. If a rollback build cannot use the limited runtime login, stop for operator recovery. Do not reverse the migration. At v0.3, queues and synchronization were deferred. The v0.5 [outbox](v0.5-outbox.md) implements background delivery and retries.

### Receiver database isolation (Implemented, v0.3, development)

The approved boundary for application data limits the receiver to the reviewed ingest operation in `devws_dev`. The owner accepts residual access to Neon-owned sibling databases on the development compute. This decision used guidance from Neon's docs-based AI. Neon Support has not confirmed that guidance. The decision applies only to development and authorizes no hosted change.

Before you enable the receiver login or issue its password, inventory all databases on the verified development compute that accept connections. Check the effective `CONNECT` privilege of `devws_webhook_receiver` for each database with `has_database_privilege`. Check role memberships, explicit grants, and `PUBLIC`. Stop on unexpected databases or privileges. Repeat the check when the database inventory changes.

PostgreSQL grants `CONNECT` to `PUBLIC` by default. A revoke from one login cannot cancel that grant. The read-only development inventory found `PUBLIC CONNECT` on `postgres`, `neondb`, and `template1`. The `template0` database does not accept connections. The adapter's URL check protects the service from configuration errors. It cannot restrict another client that has the receiver password.

The catalog showed `PUBLIC` schema usage on all three siblings and temporary table privileges on `postgres` and `neondb`. On `postgres`, `PUBLIC` can read two `pg_stat_statements` views and execute four non-system routines. The catalog showed no grants to `PUBLIC` on non-system relations or routines on `neondb` or `template1`. These checks inspected grants. They did not use a receiver login or call the routines. The owner accepts the residual exposure on `postgres` and `template1`, including catalog access and the observed temporary-object, view, and routine grants on `postgres`.

The development operator owns `neondb`. Confirm its approved clients and the exact `CONNECT` grants their roles need, including approved migration and maintenance access. Stop if the list is incomplete. With separate approval, grant `CONNECT` explicitly to those roles, revoke it from `PUBLIC`, and remove any direct grant to the receiver. Make these changes in one transaction on `neondb` only. Confirm approved clients can still connect and check the effective privileges again. Leave Neon-owned `postgres`, `template1`, and Neon internal roles untouched. Leave temporary table, schema, and object privileges unchanged on sibling databases.

**Stop before handing out a receiver credential** if the `neondb` change cannot be made safely or the receiver still has effective `CONNECT` there. Keep the provisioned receiver login without a password until the privilege check passes. After separate approval, the owner sets the password privately. Use the same valid credential to verify connection to `devws_dev` and denial on `neondb` through the direct and pooled endpoints where available. Verify execute-only access to the application ingest function before giving the credential to Vercel. Keep GitHub delivery off until all remaining rollout checks pass and the owner approves activation.

### Prepare the limited runtime credential (Implemented, v0.3)

The operator can prepare the existing development login `devws_app_runtime` and update the existing Production Secret named `DATABASE_URL` on `nasko5/devws-development`. Get explicit owner approval for one run and its temporary-password exposure before use. The tool does not deploy. The serving build still uses its existing credential. Keep the GitHub migration credential and receiver login as they are.

[Neon's role documentation](https://neon.com/docs/manage/roles#set-a-first-password-on-a-role-created-with-sql) requires a plaintext first password for an existing SQL-created passwordless role. It rejects prehashed passwords. Set a random temporary password over certificate-verified TLS. After a confirmed database commit, request one [Neon API password reset](https://neon.com/docs/reference/api/branches/reset-project-branch-role-password) for the same role. The API generates a replacement without changing role attributes, memberships, or grants. Wait for the reset operations to finish. Verify fresh direct and pooled logins with the replacement. Verify that both endpoints reject the temporary password with a password authentication error. Send only the replacement in the pooled URL to the existing Vercel Secret.

**Development risk.** The temporary password can appear in Neon query statistics or other provider telemetry. It can remain usable if reset fails or its result is uncertain. The tool checks the PostgreSQL logging settings it can inspect. Those checks cannot exclude provider telemetry. Leave DDL forwarding, provider logging, and shared query statistics as they are. Neon documents that reset drops compute connections. Use an approved maintenance window for development clients. Confirm that the owner is available for immediate recovery. The previous COMMIT failures left the role passwordless in subsequent checks. Their exact cause is unknown.

Before the run, confirm the prior operator backend and lock are gone and that the runtime login is passwordless. Hold deployments and concurrent database credential and Vercel setting changes. Confirm that the owner can restore the working legacy pooled URL through a private channel. Never retrieve it from a deployment bundle or retrieve the current Secret value. The tool pins the development branch, compute, database, role, Vercel team, project, and stable alias. It reads Vercel setting metadata without decrypting the value. Read access alone does not establish write authority.

Use the owner's private Linux terminal and the reviewed main commit in the repository root. Set `WEBHOOK_DEVELOPMENT_DB_HOST` from the approved direct endpoint in the private development configuration. Set `DEVELOPMENT_POOLER_DB_HOST` from the corresponding pooled endpoint for the later login check. Turn off core dumps. Use a terminal without recording, shell tracing, a debugger, or a relay.

Set `WEBHOOK_VERCEL_TEAM_ID`, `WEBHOOK_APP_VERCEL_PROJECT_ID`, and `WEBHOOK_APP_VERCEL_HOST` to the approved values from private configuration. Set `WEBHOOK_NEON_PROJECT_ID` and `WEBHOOK_NEON_BRANCH_ID` as shown in the [legacy owner retirement procedure](#legacy-owner-retirement-procedure-planned).

```sh
ulimit -c 0
env -i PATH="$PATH" \
  WEBHOOK_DEVELOPMENT_DB_HOST="$WEBHOOK_DEVELOPMENT_DB_HOST" \
  WEBHOOK_NEON_PROJECT_ID="$WEBHOOK_NEON_PROJECT_ID" \
  WEBHOOK_NEON_BRANCH_ID="$WEBHOOK_NEON_BRANCH_ID" \
  WEBHOOK_VERCEL_TEAM_ID="$WEBHOOK_VERCEL_TEAM_ID" \
  WEBHOOK_APP_VERCEL_PROJECT_ID="$WEBHOOK_APP_VERCEL_PROJECT_ID" \
  WEBHOOK_APP_VERCEL_HOST="$WEBHOOK_APP_VERCEL_HOST" \
  node --disable-sigusr1 apps/web/scripts/runtime-credential-operator.ts
```

Enter the existing direct owner database URL, the Neon API key, then the authorized Vercel REST API token at the three hidden prompts. Use a [project-scoped Neon organization API key](https://neon.com/docs/manage/api-keys#create-project-scoped-organization-api-keys) for the configured Neon project. It grants Editor access to that project, including branches outside this run's scope. Neon does not document branch-only scope or expiry for these keys. Use a key for this run and revoke it when the run and any approved recovery finish. The Vercel identity needs read access to project, alias, and setting metadata and write access to this existing Secret. Enter both API credentials at the hidden prompts. After the read-only checks, type `accept temporary password exposure on devws_dev` at the confirmation prompt only if the owner approved the run.

#### Partial completion (Planned, owner)

The database write, reset, and Vercel update are separate operations. After a confirmed first commit, the tool proceeds with the reset even if cancellation arrives. Cancellation still blocks the Vercel update if it has not started. The tool never automatically repeats a write. Only `both_confirmed` permits preparation for a separate deployment approval.

| Result                                                                                                    | Operator action                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preflight failure, cancellation before the write, or `postgres_update_not_committed`                      | Check the reported boundary. No Vercel update was sent. After an interruption, check the role state before another decision.                                                                                                                                                                                                                  |
| `postgres_commit_unconfirmed`                                                                             | Start immediate recovery. Check that the operator backend and lock are gone. Check only whether the role has a password. Do not read the verifier. The temporary password may have taken effect. No reset or Vercel update was sent.                                                                                                          |
| `neon_reset_unconfirmed_immediate_recovery` or `neon_reset_authentication_unconfirmed_immediate_recovery` | Start immediate recovery. Treat the temporary password as exposed and possibly usable. No Vercel update was sent.                                                                                                                                                                                                                             |
| `neon_reset_verified_vercel_not_sent`                                                                     | The replacement worked on both endpoints and the temporary password was rejected. No Vercel update was sent. The tool cannot recover the replacement.                                                                                                                                                                                         |
| `vercel_update_unconfirmed` or abrupt exit                                                                | Hold deployment. Check which boundary was reached. Treat a sent Secret update as possibly applied. Check authorized provider operation and setting metadata. An unchanged timestamp cannot rule out a pending update. If the reset and authentication checks were not confirmed, treat the temporary password as exposed and possibly usable. |

Keep the serving deployment in place. For recovery, first confirm the state of any pending database, Neon API, and Vercel operations. Confirm that no deployment uses the limited login. Obtain separate approval to invalidate any potentially exposed runtime password immediately. If an initial commit is uncertain, check the PostgreSQL backend and the Neon control plane before any recovery write. Neon can forward role changes during pre-commit. A locally aborted commit does not establish the control-plane state. If the reset outcome or deployment consumers are unknown, stop and escalate for owner recovery. When returning to the initial state, restore the verified legacy pooled URL privately if the Vercel setting changed. Return only the limited login to passwordless under a separate approved recovery action. Do not change the migration login.

#### Local verification (Implemented, v0.3)

Use a fresh disposable PostgreSQL cluster on literal loopback with SCRAM for TCP connections. Use a private socket directory named `/tmp/devws-runtime-credential.XXXXXX` and an unused unprivileged port. The test creates a dedicated synthetic database and roles. It never uses the application's environment file. Set only the socket path and port for the test process and run:

```sh
pnpm --filter @devws/web exec node --test scripts/runtime-credential-operator.test.ts
```

Use `DEVWS_CREDENTIAL_TEST_SOCKET` and `DEVWS_CREDENTIAL_TEST_PORT` for the socket path and port. Start PostgreSQL with `lc_messages=C` and `log_min_error_statement=error`. Send its output to `server.log` in the private socket directory. Fake Neon and Vercel responses, and use real PostgreSQL authentication with synthetic passwords. Check fixed diagnostics and local error context. Use the same loopback server for both authentication paths. Stop and discard the temporary cluster after the run. The real Neon direct and pooled authentication paths, hosted logging, and Vercel write remain unverified.

### Retire older browser credentials (Implemented, v0.3, development)

Vercel environment variable changes apply to new deployments. Removing a URL from project settings, moving the stable alias, or stopping delivery does not invalidate a database password held by an older deployment.

1. Inventory owner-credential consumers and existing deployments on the development target. Identify any other client that needs the owner credential during the cutover.
2. With the approved deployment procedure, deploy the browser app with the pooled `devws_app_runtime` login. Verify its live role and representative app operations. Verify the app has no migration credential. The GitHub workflow uses `NEON_DEVELOPMENT_DIRECT_URL` for migrations. Keep that reference separate from the Vercel runtime settings. Record the verified limited-runtime build for rollback.
3. After the cutover, pause manual development workflow dispatches. Confirm no migration run is in progress. Follow the [legacy owner retirement procedure](#legacy-owner-retirement-procedure-planned). Check the migration ledger against the reviewed revision before the reset and again before replacing the GitHub secret. Update any separately approved operator reference. Keep the new credential out of browser deployments.
4. Retire older owner-backed deployments. Use `pg_stat_activity` and the client inventory to identify eligible pre-rotation client backends for `neondb_owner` on the development target. Terminate only confirmed legacy backends that the operator is authorized to terminate. Exclude the current operator session, unrelated clients, and Neon maintenance sessions. Stop if an eligible backend cannot be safely identified or terminated. Check that the identified backends are gone.
5. From private clients, verify that new connections with the old credential fail authentication through both the direct and pooled endpoints. If pre-rotation test connections were available, check them with reconnect disabled and record the result. Verify the new direct credential with the read-only migration compatibility check and confirm the GitHub migration reference was updated. Resume workflow dispatch only after these checks pass. Keep delivery off if an observed legacy session still works, an eligible backend remains, or any required check fails.

Neon's [password reset procedure](https://neon.com/docs/reference/api/branches/reset-project-branch-role-password) says the reset drops compute endpoint connections and the old password remains valid until the operation completes. Schedule a short interruption for all clients on this development compute, including the limited runtime. `pg_stat_activity` shows PostgreSQL backends. It cannot prove that the pooler invalidated every idle client socket. Rejection of the old password for new connections also cannot prove that. The owner accepts this uncertainty for development after the checks above pass.

#### Development runtime cutover handoff (Implemented, v0.3)

On 2026-12-08, the owner reported `both_confirmed` for the runtime credential operator at `08d40c1b0b21188744f69e1aa6e9355401df6ed4` and began revoking the temporary API credentials. Deploy development run `<github-actions-run-id>` built a fresh artifact at that commit. The signed-in relay confirmed READY deployment `<vercel-deployment-id>` on `<vercel-app-hostname>` and `<vercel-app-deployment-hostname>`. Both URLs passed the protection and health checks. Readiness and the sign-in page passed on the stable URL. PostgreSQL recorded the readiness query under `devws_app_runtime` during the workflow smoke check.

The signed-in relay checked the Personal workspace overview and Projects page. The relay created and archived only the temporary project `relay-smoke-08d40c1` (`01a2568d-90fd-76cb-ad3e-6291d652eac0`). The database comparison confirmed that this archived project was the only change across the 22 tables in the preservation baseline. All 14 migration checksums matched, and no migration was pending. The private baseline was removed after the comparison.

At the time of this handoff, this was the verified limited-runtime build. The next step was to review the inventory of legacy credential consumers before asking for separate approval to rotate the development migration credential and verify its replacement. Ingest is absent. Keep receiver execution and webhook delivery disabled.

#### Development legacy owner reset handoff (Implemented, v0.3)

On 2026-12-08, the owner completed the `neondb_owner` password reset in the Neon Console on the development branch. The owner reported that GitHub CLI set `NEON_DEVELOPMENT_DIRECT_URL`. A separate GitHub metadata check confirmed that its update timestamp advanced from `2026-12-02T07:50:24Z` to `2026-12-08T17:31:36Z`. The owner authenticated with the new direct credential and confirmed all 14 migration checksums. Fresh direct and pooled connections with the old credential both returned PostgreSQL authentication error `28P01`.

Before the reset, the signed-in relay confirmed that deployment `<vercel-deployment-id>` at `08d40c1b0b21188744f69e1aa6e9355401df6ed4` served the stable URL and that no deployment was building or queued. After the reset, anonymous health and readiness requests redirected to Vercel Authentication. The signed-in relay confirmed HTTP 200 on `/api/v1/health` with status `ok` and on `/api/v1/ready` with status `ready`.

The relay ran the read-only backend query in the Neon SQL Editor on development `devws_dev`. It found zero other `neondb_owner` client backends, including zero that started before the GitHub secret update. No session was terminated. PostgreSQL activity cannot prove that every idle pooler client socket was invalidated. This uncertainty remains accepted for development. The legacy credential retirement checks are complete. Deployment and webhook activation still require separate approval.

<a name="legacy-owner-retirement-procedure-planned"></a>

#### Legacy owner retirement procedure (Implemented, v0.3, development)

The read-only inventory found no active GitHub **Deploy development** run and no other `neondb_owner` client backend on the development compute. This is a point-in-time check. Known consumers are the GitHub repository secret `NEON_DEVELOPMENT_DIRECT_URL`, owner-backed Vercel deployments before the runtime cutover, and the direct and pooled URLs in the operator checkout's `apps/web/.env`. The current deployment uses `devws_app_runtime`. The test URL targets a different database. The owner previously confirmed private access to the working pooled owner URL in Neon. Confirm access to the exact development branch in the signed-in Neon Console and CLI before reset. Confirm other operator machines, scheduled jobs, and sibling database clients with the owner. Stop if a consumer is unknown or cannot tolerate the interruption. Hold manual deployments, migrations, and concurrent credential changes throughout the maintenance window.

Before reset, record the existing GitHub secret metadata with `gh api repos/AtanasRaev/developer-workspace/actions/secrets/NEON_DEVELOPMENT_DIRECT_URL --jq .updated_at`. Use an authenticated GitHub CLI identity with repository secret write access. Check `neon roles reset-password --help` for `--project-id`, `--branch`, and the default wait behavior. Check `neon connection-string --help` for `--endpoint-type` and `--ssl`. Stop if the installed CLI lacks either command or the required options. Confirm that Node.js 24 and the repository dependencies are available. Keep the old credential available only in the existing private operator configuration for the rejection tests.

Turn off shell tracing with `set +x`. Replace the placeholders below with the approved development values from private configuration. Export the values only in the private terminal.

```bash
export WEBHOOK_NEON_PROJECT_ID='<neon-project-id>'
export WEBHOOK_NEON_BRANCH_ID='<neon-branch-id>'
```

Verify Neon CLI access with `neon roles list --project-id "${WEBHOOK_NEON_PROJECT_ID:?}" --branch "${WEBHOOK_NEON_BRANCH_ID:?}"`. Confirm that the CLI lists `neondb_owner`.

Before the reset, open the development branch in the Neon Console. Verify the approved primary compute and the `neondb_owner` role. From private configuration, export `WEBHOOK_DEVELOPMENT_DB_HOST` with the approved direct hostname. Export `WEBHOOK_REVIEWED_REVISION` with the full commit SHA of the reviewed revision that matches the target database. Use a clean, detached worktree at that revision. Run all commands below from its root, in the same private terminal. Keep the revision and the database schema fixed throughout the procedure.

Define the function below. It checks the checkout and all migration checksums against the live ledger. In transfer mode it repeats the same checks before it invokes GitHub CLI. It passes the URL through standard input. GitHub CLI encrypts the value before upload. Use a private terminal without recording or a debugger. Do not run `neon connection-string` on its own. [Neon CLI connection strings](https://neon.com/docs/cli/connection-string), [GitHub CLI secret input](https://cli.github.com/manual/gh_secret_set).

```bash
set +x
ulimit -c 0
unset NODE_OPTIONS GH_DEBUG DEBUG
reviewed_ledger() {
  node --disable-sigusr1 --input-type=module -e '
    import { spawnSync } from "node:child_process";
    import { compareWithApplied, readAppliedMigrations, readMigrations }
      from "./apps/web/scripts/check-migrations.ts";
    let stage = "reviewed revision check";
    const run = (command, args) => spawnSync(command, args, {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30000
    });
    try {
      const mode = process.argv[1];
      if (mode !== "check" && mode !== "transfer") throw new Error();
      const revision = process.env.WEBHOOK_REVIEWED_REVISION;
      const head = run("git", ["rev-parse", "HEAD"]);
      const status = run("git", ["status", "--porcelain", "--untracked-files=all"]);
      const extra = run("git", ["ls-files", "--others", "--", "apps/web/prisma/migrations"]);
      if (!/^[0-9a-f]{40}$/.test(revision ?? "") || head.status !== 0 ||
          head.stdout.trim() !== revision || status.status !== 0 || status.stdout ||
          extra.status !== 0 || extra.stdout) throw new Error();
      stage = "target or migration ledger check";
      const projectId = process.env.WEBHOOK_NEON_PROJECT_ID;
      const branchId = process.env.WEBHOOK_NEON_BRANCH_ID;
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(projectId ?? "") ||
          !/^br-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(branchId ?? "")) throw new Error();
      const read = run("neon", ["connection-string", branchId,
        "--project-id", projectId, "--role-name", "neondb_owner",
        "--database-name", "devws_dev", "--endpoint-type", "read_write", "--ssl", "verify-full"]);
      if (read.status !== 0) throw new Error();
      const url = new URL(read.stdout.trim());
      if (url.protocol !== "postgresql:" || url.username !== "neondb_owner" || !url.password ||
          url.hostname !== process.env.WEBHOOK_DEVELOPMENT_DB_HOST ||
          (url.port && url.port !== "5432") || url.pathname !== "/devws_dev" || url.hash ||
          url.searchParams.getAll("sslmode").length !== 1 ||
          url.searchParams.get("sslmode") !== "verify-full" ||
          [...url.searchParams].some(([name, value]) => name !== "sslmode" &&
            (name !== "channel_binding" || value !== "require"))) throw new Error();
      const migrations = readMigrations("apps/web/prisma/migrations");
      const applied = await readAppliedMigrations(url.href);
      const result = compareWithApplied(migrations, applied);
      if (migrations.size === 0 || applied.length !== migrations.size ||
          applied.some(row => !row.finished || row.rolledBack) ||
          result.newMigrations.length || result.problems.length) throw new Error();
      console.log("The migration ledger matches the reviewed revision.");
      if (mode === "transfer") {
        stage = "GitHub secret update unconfirmed";
        const write = spawnSync("gh", ["secret", "set", "NEON_DEVELOPMENT_DIRECT_URL",
          "--app", "actions", "--repo", "github.com/AtanasRaev/developer-workspace"],
          { input: url.href, stdio: ["pipe", "ignore", "ignore"], timeout: 30000 });
        if (write.status !== 0) throw new Error();
        console.log("GitHub secret update confirmed by the CLI.");
      }
    } catch {
      console.error(`Stop: ${stage}.`);
      process.exitCode = 1;
    }
  ' "$1"
}
```

After explicit approval, run the pre-reset check and reset together. The reset runs only if the ledger check succeeds. On reset failure or an uncertain result, inspect the Neon branch operations. Do not retry the reset.

```bash
reset_reviewed_owner() {
  reviewed_ledger check || return 1
  if ! neon roles reset-password neondb_owner --project-id "$WEBHOOK_NEON_PROJECT_ID" \
    --branch "$WEBHOOK_NEON_BRANCH_ID" >/dev/null 2>&1; then
    printf '%s\n' 'Neon reset unconfirmed. Stop and inspect branch operations.' >&2
    return 1
  fi
  printf '%s\n' 'Neon reset completed.'
}
reset_reviewed_owner
```

After confirmed reset success, verify the ledger with the new direct credential and transfer the URL in the same command.

```bash
reviewed_ledger transfer
```

Check that the secret metadata timestamp advanced. If the reset succeeded and the transfer failed, keep the limited-runtime deployment in place and keep deployment dispatch on hold. Use the same signed-in development Neon project as the source for recovery of the new URL. Check Neon operations and GitHub secret metadata before any separately approved transfer. A changed timestamp alone does not verify the value if the CLI result was uncertain. Do not reset the role again, restore the old password, or put the new owner URL in Vercel. Leave stale local references unused until an approved private update or removal.

Retain the before-reset list of any positively identified legacy clients. Use `pg_stat_activity` to recheck the PID, backend start, role, database, and client identity immediately before attempting termination. PostgreSQL permits same-role termination of ordinary client backends. Read-only inspection found `neondb_owner` has `rolsuper = false` and is a member of `neon_superuser`. Membership in `pg_signal_backend` alone does not prove that the managed service permits terminating a particular backend. If the reset clears the list, no manual termination is necessary. For an identified survivor, close the known owning client first. If that is unavailable, attempt `pg_terminate_backend(pid, 5000)` from the new direct same-role session only for the confirmed legacy backend. Exclude the current session, unrelated clients, and maintenance. Stop on a denial or if an identified session survives. [PostgreSQL server signaling functions](https://www.postgresql.org/docs/17/functions-admin.html#FUNCTIONS-ADMIN-SIGNAL).

In the private terminal, use `psql -X -W` to try the old password with both endpoints. Start a fresh process for each probe. Enter the old password only at the hidden prompt. Expect an explicit password authentication failure on each endpoint. A network or TLS error does not pass. If a deliberately held pre-reset direct or pooler connection remains, check it without reconnecting. Stop if it can still run a query.

```bash
psql -X -W "host=$WEBHOOK_DEVELOPMENT_DB_HOST dbname=devws_dev user=neondb_owner sslmode=verify-full connect_timeout=10" -c 'SELECT 1'
psql -X -W "host=$DEVELOPMENT_POOLER_DB_HOST dbname=devws_dev user=neondb_owner sslmode=verify-full connect_timeout=10" -c 'SELECT 1'
```

Recheck the stable deployment's health as `devws_app_runtime`. Resume manual deploy eligibility only after the secret replacement and the session checks pass. Keep ingest and the receiver disabled.

#### Development database maintenance preflight (Implemented, v0.3, development)

The `neondb` restriction and the ingest installation have separate prerequisites. Keep the receiver without a password and keep delivery disabled. Hold deployments, migrations, and other role changes during maintenance.

- **Sibling database.** The prior inventory records `neondb_owner` as owner of development `neondb` and records PUBLIC CONNECT. Get the current CONNECT grants and the owner's complete client list before you prepare the exact grant list. Include scheduled and maintenance clients. A session snapshot cannot establish this list. The runtime uses `devws_dev`. The receiver is intended for `devws_dev`. Neither role has an approved use for `neondb`. If the list is incomplete, leave the grants unchanged. After approval, verify the development connection and effective ownership of `neondb` by `neondb_owner`. Start a transaction and run `SET LOCAL lock_timeout = '3s'`. Grant CONNECT only to the verified roles that need a new explicit grant. Then run `REVOKE CONNECT ON DATABASE neondb FROM PUBLIC RESTRICT` in the same transaction. Before commit, verify effective CONNECT for each approved login and verify that the receiver does not have CONNECT. Roll back on any difference. Verify new connections for the approved clients after commit. If recovery is necessary, ask for approval to restore `GRANT CONNECT ON DATABASE neondb TO PUBLIC` and remove only the explicit grants that this step added. Preserve existing grant options and leave Neon-owned databases, Neon roles, and other privileges unchanged.
- **Ingest installation.** Confirm the direct `neondb_owner` connection, all 14 migration checksums, current role grants, and the absence of the ingest schema and binding row. Confirm the operator can assume `devws_webhook_owner` and the runtime and receiver cannot. Keep the receiver passwordless. By default the installer opens a fresh `devws_app_runtime` connection and checks its access to the merge table. The checkout still has the retired owner URLs. Keep the Vercel Secret in place.

Run these read-only queries in the SQL Editor for the development branch and `devws_dev`. Review all Neon login roles in the result. A grant through an inherited role counts. A role that can only assume a granted role after connecting does not pass. Use the approved maintenance client inventory to identify which roles must retain access.

```sql
WITH target AS (
  SELECT oid, datdba, datacl FROM pg_database WHERE datname = 'neondb'
), grants AS (
  SELECT g.grantee, g.is_grantable
  FROM target d
  CROSS JOIN LATERAL aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) g
  WHERE g.privilege_type = 'CONNECT'
)
SELECT pg_get_userbyid(d.datdba) AS database_owner, r.rolname, r.rolsuper,
  has_database_privilege(r.oid, d.oid, 'CONNECT') AS current_connect,
  r.rolsuper OR EXISTS (
    SELECT 1 FROM grants g
    WHERE CASE WHEN g.grantee = 0 THEN false
      ELSE pg_has_role(r.oid, g.grantee, 'USAGE') END
  ) AS connect_without_public,
  ARRAY(SELECT pg_get_userbyid(g.grantee) FROM grants g
    WHERE CASE WHEN g.grantee = 0 THEN false
      ELSE pg_has_role(r.oid, g.grantee, 'USAGE') END
    ORDER BY 1) AS direct_or_inherited_grantees
FROM target d CROSS JOIN pg_roles r
WHERE r.rolcanlogin
ORDER BY r.rolname;
```

Verify that each migration is complete and has its expected checksum. Compare the digest of the 14 committed migrations with the ledger digest. At this revision the expected digest is `cd480f56b0a8ca0f5c5eb168c86373f6842caa40ea1116c9bb0e0a6b726dcd74`. Require 14 records and zero incomplete records.

```sql
SELECT migration_name, checksum, finished_at IS NOT NULL AND rolled_back_at IS NULL AS complete
FROM public._prisma_migrations
ORDER BY migration_name COLLATE "C";

SELECT count(*) AS records,
  count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL) AS incomplete,
  encode(sha256(convert_to(string_agg(migration_name || ':' || checksum, chr(10)
    ORDER BY migration_name COLLATE "C"), 'UTF8')), 'hex') AS ledger_digest
FROM public._prisma_migrations;
```

Run the reviewed commands from the repository root only after installation approval. Supply the direct operator URL in `DIRECT_URL` and the direct limited runtime URL in `DATABASE_URL` for these processes only. Use the approved direct development host and the `devws_dev` database with `sslmode=verify-full` for both. Do not source the old checkout configuration.

```sh
pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts install --development
pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts check --development
```

Run the second command only if the first succeeds. Require the exact result `webhook_db_roles: check complete (receiver execution disabled)`. The function must be owned by `devws_webhook_owner` with `search_path=pg_catalog, pg_temp`. PUBLIC, the runtime, and the receiver must have no EXECUTE privilege. If installation fails or its commit is uncertain, check the schema, grants, and binding before seeking approval for recovery. Do not run `enable`. Keep delivery disabled and preserve the migration and all application data.

##### Development catalog evidence for install and check (Implemented, v0.3)

Use this mode if the runtime credential exists only in Vercel. Set `DIRECT_URL` to the private direct operator URL. Set `WEBHOOK_DEVELOPMENT_DB_HOST` to the approved direct hostname from private configuration. The command checks the URL against that hostname, port 5432, database `devws_dev`, role `neondb_owner`, and `sslmode=verify-full`. Keep the hostname and the operator credential in private configuration.

Before each command, confirm the expected READY deployment on `<vercel-app-hostname>`. Make one signed-in GET request to `/api/v1/ready`. Require HTTP 200 and record the request time in UTC. In the SQL Editor for the development branch and `devws_dev`, read the matching backend PID and query start time. Replace the example timestamp with the lower bound of the confirmed request window. Use evidence only when one row matches that request window. Repeat the read-only readiness check if the row is gone or the match is ambiguous.

```sql
SELECT pid, to_char(query_start AT TIME ZONE 'UTC',
  'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS query_started_at_utc
FROM pg_stat_activity
WHERE datname = 'devws_dev' AND usename = 'devws_app_runtime'
  AND backend_type = 'client backend' AND state = 'idle'
  AND query = $$SELECT current_setting('TimeZone') = 'UTC' AS utc$$
  AND query_start BETWEEN TIMESTAMPTZ '2026-12-08T17:31:36Z' AND statement_timestamp()
  AND query_start >= statement_timestamp() - interval '2 minutes'
ORDER BY query_start DESC;
```

Run each command with the PID and UTC timestamp from its own observation. The installer checks the exact row on its verified connection. It refuses to continue if the observation is older than two minutes or the backend has run another query. The PID and timestamp tie the operator's readiness observation to the database session. They are not independent proof of the HTTP request's origin. The transactional catalog checks verify effective table and routine privileges, role attributes, role membership, object ownership, and disabled execution for the selected function. If the schema exists, the operator must own it. The selected function must be absent or have no receiver execution grant. The installer refuses an enabled function with `receiver_execution_enabled`. It keeps the other function and its execution state. Use the separate binding step below only for a new pilot.

```sh
pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts install --development --catalog-evidence "$install_pid" "$install_query_started_at_utc"
pnpm --filter @devws/web exec node scripts/webhook-db-roles.ts check --development --catalog-evidence "$check_pid" "$check_query_started_at_utc"
```

The `enable` command still requires direct runtime authentication. This mode is for disabled installation and inspection only.

GitHub read-only metadata confirms that `AtanasRaev/developer-workspace` is repository `1480392378` and its owner is account `174639792` of type `User`. The approved pilot uses App `6077506`, installation `189499271`, and Personal workspace `01a23641-7be8-770a-91e4-0366d2f6e0ee`. Confirm that all six fields still match the active server binding privately before inserting a row. Do not retrieve the signing key. The server canonicalizes those fields in this order: `workspaceId`, `appId`, `installationId`, `accountId`, `accountType`, `repositoryId`. It hashes the resulting JSON with SHA-256. The expected fingerprint for these inputs is `4038843dfebff56d03ff150056e476bb90e686f9cf29c7c9d066d96d4820f785`.

After the install and privilege check pass, use the exact SQL below only under binding approval. Use the same verified direct owner connection on `devws_dev`. Confirm the owner and member relationship for the approved Personal workspace. An existing row, a different server fingerprint, or a zero-row insert is a stop condition. This operation must not create project connections, merge facts, or delivery receipts.

```sql
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL lock_timeout = '3s';
DO $binding$
BEGIN
  IF current_database() <> 'devws_dev' OR session_user <> 'neondb_owner'
     OR current_user <> session_user THEN
    RAISE EXCEPTION 'Unexpected binding operator or database';
  END IF;
  PERFORM 1 FROM public."Workspace" w
  JOIN public."WorkspaceMember" m
    ON m."workspaceId" = w.id AND m."userId" = w."ownerId"
  WHERE w.id = '01a23641-7be8-770a-91e4-0366d2f6e0ee'
    AND w.type = 'PERSONAL' AND m.role = 'OWNER'
  FOR SHARE OF w, m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Approved Personal workspace unavailable'; END IF;
  INSERT INTO public."GitHubWebhookBinding"
    ("singleton", "workspaceId", "installationId", "repositoryId", "accountId", "binding")
  VALUES (true, '01a23641-7be8-770a-91e4-0366d2f6e0ee',
    '189499271', '1480392378', '174639792',
    '4038843dfebff56d03ff150056e476bb90e686f9cf29c7c9d066d96d4820f785');
END;
$binding$;
COMMIT;
```

Read back the singleton row and compare all stored fields with the approved values. Check that the migration ledger is unchanged and that receiver execution is still disabled. Stop on any difference. If the binding commit is uncertain, inspect the row without writing. Leave the installed function disabled and retain saved data during recovery.

##### Development maintenance record (Implemented, v0.3)

On 2026-12-08 the relay reported that the approved `neondb` transaction removed PUBLIC CONNECT with no new grants. Its checks preserved CONNECT for `neondb_owner`, `neon_service`, and `cloud_admin` and denied it for the runtime and receiver roles. The owner reported successful catalog-mode ingest installation at `8376fbd954d0039ad07fc8f88bb53ffe7cb4fce0`. The relay reported a successful insert of the approved singleton binding. The owner then reported `webhook_db_roles: check complete (receiver execution disabled)`. The signed-in readiness request returned HTTP 200 before each evidence read.

The relay confirmed the final read-back in the Neon SQL Editor on development `devws_dev` as `neondb_owner`. The `neondb` CONNECT ACL contained only `neondb_owner` and `neon_superuser`. Effective CONNECT remained available to `neondb_owner`, `neon_service`, and `cloud_admin`. The runtime and receiver roles could not connect to `neondb`. The ingest function was owned by `devws_webhook_owner` and had SECURITY DEFINER, `search_path=pg_catalog, pg_temp`, and `lock_timeout=2s`. PUBLIC, the runtime, and the receiver could not execute it. The exact singleton row matched the approved binding above. The ledger had 14 records and zero incomplete migrations. Its digest matched `cd480f56b0a8ca0f5c5eb168c86373f6842caa40ea1116c9bb0e0a6b726dcd74`. The receiver login remained passwordless. This record attributes the checks to the owner and relay.

### Vercel adapter (Implemented, v0.3)

Use a separate receiver-only Vercel project. Set its root directory to `apps/github-webhook`. Use the default Node.js function builder and Node.js 24 as specified in `package.json`. Enable system environment variables for the receiver project. The entry point is `POST /api/github/webhook`. The receiver project can accept public HTTPS requests. Keep Deployment Protection on the existing browser project.

Set `GITHUB_WEBHOOK_DATABASE_HOST` to the independently verified direct Neon endpoint hostname. Use the receiver login for `GITHUB_WEBHOOK_DATABASE_URL`. Its target must match that hostname on port 5432, use database `devws_dev`, and specify only `sslmode=verify-full`. The adapter verifies the database certificate and hostname. It rejects a pooler hostname, an alternate role, and URL parameters that change the connection. Set `GITHUB_WEBHOOK_SECRET` as a separate sensitive secret. Set these values only in the receiver project's Production environment. The adapter does not use a browser credential, an App private key, or a Vercel automation bypass credential. The loopback receiver still accepts only its guarded test database configuration.

The function allows up to 2.5 seconds to read the body. It verifies the signature before it parses JSON or gets a database connection. The request deadline is 6.25 seconds from handler entry. This leaves 1.75 seconds under the 8-second Vercel function limit.

The hosted pool allows two database operations at a time in each receiver process. Each operation holds a slot until it releases the client or fails to get a connection. If all slots are busy, the receiver returns HTTP 503 immediately. It makes no checkout request while all slots are busy.

Before each checkout, the receiver checks that the full 3.25-second connection timeout and 2.5-second query timeout fit before the 6.25-second request deadline. If the time is insufficient, it returns HTTP 503 immediately. If startup fails, the receiver closes the socket. It can wait 100 ms and make one more attempt. The delay must also fit before the same deadline. The session defaults are 750 ms for a lock and 1.75 seconds for a statement.

The receiver starts to monitor client errors in the checkout callback. It sends the ingest statement at most once. It releases each client once and discards it after a client error, query failure, or timeout. When it discards a client, it closes the local socket immediately. If the receiver cannot complete ingest, it returns HTTP 503 with `{"outcome":"temporarily_unavailable"}`. Use manual redelivery after a temporary failure.

The hosted pool can reuse a client after a successful operation. It removes the client after 5 seconds of idle time. When the pool ends a client connection, the receiver gives the database up to 100 ms to close it. The receiver then closes the local socket if it is still open. Confirm cold and warm response times after an approved receiver deployment. The timeout budget has local tests. The 2026-12-16 receiver check below records two successful live deliveries after the revised adapter deployment.

##### Receiver project handoff (Implemented, v0.3, development)

The owner approved this exact request.

> Approve creating one free receiver-only Hobby project in `nasko5` and manually deploying exact SHA `8376fbd954d0039ad07fc8f88bb53ffe7cb4fce0` from root `apps/github-webhook`. Use Framework Other, the default pnpm workspace install and Node.js 24 function builder, system environment variables enabled, and the committed 8-second limit. Leave Git disconnected and deploy hooks absent. Verify READY and the fixed failure response to an unsigned `POST /api/github/webhook` on the assigned HTTPS domain. Stop if a paid feature is required. This approval excludes credential writes, receiver EXECUTE, GitHub webhook activation, and changes to browser protection.

The owner released the pause. The pinned CLI created `nasko5/devws-webhook-development` (`<vercel-project-id>`) on Hobby with Git disconnected and no deploy hooks. It deployed only files tracked at the approved SHA. Vercel reported READY for `<vercel-deployment-id>` and assigned `<vercel-receiver-hostname>`. The build used the workspace lockfile and pnpm 10.34.9. The unsigned POST returned HTTP 500 `FUNCTION_INVOCATION_FAILED` instead of the expected fixed HTTP 503. The runtime log reported `ERR_MODULE_NOT_FOUND` for `src/vercel.ts`. The build also logged TypeScript errors on the Fetch `Request` properties. The first verification stopped at this failure. Both secrets remain absent and receiver execution and GitHub delivery remain disabled.

##### Receiver package check (Implemented, v0.3)

The default Node.js function builder emitted JavaScript but kept the relative `.ts` imports. The package now tells TypeScript to rewrite those imports. Its TypeScript configuration includes the Fetch declarations. The receiver has an empty `public` directory so that the Other framework preset does not publish receiver source files as static assets.

Run the package check with Node.js 24 and `vercel@65.16.0`. Use a temporary checkout with no private files. From the repository root, create a local-only `.vercel/project.json` with dummy project and team IDs and these settings. Create an empty `.vercel/.env.production.local`. Do not use a linked project or pull its settings.

```json
{
  "projectId": "prj_local_webhook_package",
  "orgId": "team_local_webhook_package",
  "projectName": "webhook-package",
  "settings": {
    "framework": null,
    "nodeVersion": "24.x",
    "rootDirectory": "apps/github-webhook",
    "sourceFilesOutsideRootDirectory": true,
    "buildCommand": null,
    "installCommand": null,
    "outputDirectory": null,
    "devCommand": null
  }
}
```

```sh
pnpm --silent dlx vercel@65.16.0 build --prod --standalone
env -i PATH="$PATH" VERCEL=1 VERCEL_ENV=production \
  node apps/github-webhook/scripts/check-vercel-artifact.mjs .vercel/output
```

The standalone build includes the dependencies for local invocation. The check loads both function entry points. It sends each an unsigned POST without receiver configuration. The pilot returns HTTP 503 with `{"outcome":"temporarily_unavailable"}`. The App returns HTTP 404 with `{"outcome":"unknown_path"}`. Both responses include `Cache-Control: no-store`. The check also verifies that the output has no static source files.

The receiver credential operator uses the reviewed runtime bootstrap and reset procedure. It pins the Neon development project, branch, direct endpoint, database, and existing `devws_webhook_receiver` role. It pins team `nasko5`, project `<vercel-project-id>` (`devws-webhook-development`), its stable domain, and the Production target. It checks that Git is disconnected and that neither database setting exists. The database preflight requires the installed ingest function with receiver execution disabled and no application table grants.

Run the command below only after the owner approves the temporary-password risk and confirms an immediate recovery path. Hold concurrent deployments, credential writes, grant changes, and receiver setting edits. From `apps/web` in the exact reviewed checkout, run on Node.js 24:

Export `WEBHOOK_DEVELOPMENT_DB_HOST` with the approved direct database hostname. Export `WEBHOOK_NEON_PROJECT_ID` and `WEBHOOK_NEON_BRANCH_ID` as shown in the [legacy owner retirement procedure](#legacy-owner-retirement-procedure-planned). Export `WEBHOOK_VERCEL_TEAM_ID`, `WEBHOOK_RECEIVER_VERCEL_PROJECT_ID`, and `WEBHOOK_RECEIVER_VERCEL_HOST` with the approved receiver values from private configuration.

```sh
node --disable-sigusr1 scripts/runtime-credential-operator.ts --receiver
```

Enter the current direct development operator URL, a project-scoped Neon API key, and a Vercel API token for `nasko5`, in that order. Use the private hidden prompts. After the preflight, type `accept temporary receiver password exposure on devws_dev` at the confirmation prompt. Read-only preflight cannot establish write authority. Use a short-lived token with authority to create settings on the receiver project.

The operator sets the temporary password and requires a confirmed commit before it resets the same role once. It verifies a fresh certificate- and hostname-verified direct login with the replacement, checks denied table and function privileges from that session, and requires password authentication rejection of the temporary password. It sends two create-only requests to Vercel. It saves the verified direct hostname first as `GITHUB_WEBHOOK_DATABASE_HOST` and the verified connection second as `GITHUB_WEBHOOK_DATABASE_URL`. Both settings are Production Sensitive. It checks matching creation acknowledgments and non-decrypted metadata. It does not change the signing secret, database grants, GitHub configuration, or deployments.

The operations are not atomic. A failed or uncertain reset can leave the temporary password usable and exposed in provider telemetry. Stop before Vercel and obtain immediate owner-approved recovery. If a Vercel operation fails or is uncertain, the role can have a replacement password and either setting can already exist. Hold deployment and check the role's password status, provider operation state, and setting metadata without decrypting the value. Do not retry or remove a setting automatically. Recovery must address only this role and these two settings under separate approval. The credential operator tests use synthetic PostgreSQL roles and mocked APIs.

##### Receiver credential handoff (Implemented, v0.3)

The owner ran the operator once at `1993e5807a5828fcdec726585132fd48886cc3ea` and reported `receiver_credential: both_confirmed`. This outcome requires a fresh direct TLS login to development `devws_dev` as `devws_webhook_receiver`, rejection of the temporary password, and checks that the receiver has no application table access or ingest EXECUTE. These database results come from the owner run. The independent Neon catalog lookup could not access the project. Do not retrieve the saved URL or run the operator again to repeat these checks.

A separate read-only Vercel metadata check confirmed that `GITHUB_WEBHOOK_DATABASE_HOST` and `GITHUB_WEBHOOK_DATABASE_URL` are both Production Sensitive settings on `nasko5/devws-webhook-development`. `GITHUB_WEBHOOK_SECRET` was absent. The stable domain still served READY deployment `<vercel-deployment-id>`. An unsigned POST to `/api/github/webhook` returned HTTP 503 with `Cache-Control: no-store` and `{"outcome":"temporarily_unavailable"}`. Hosted receiver database connectivity and latency still require verification after a separate deployment approval.

##### Signing-secret staging (Implemented, v0.3)

The [GitHub App webhook API](https://docs.github.com/en/rest/apps/webhooks#update-a-webhook-configuration-for-an-app) accepts a URL and secret. It does not expose the active state or document that an update keeps an inactive webhook disabled. The staging tool uses Vercel only. The later [GitHub App settings procedure](https://docs.github.com/en/apps/maintaining-github-apps/modifying-a-github-app-registration#activating-or-deactivating-the-github-app-webhook) requires a separate activation approval. The owner enters the same secret and receiver URL at that time. Keep the App private key out of the receiver.

Run the tool only after separate owner approval. Hold deployments and concurrent receiver setting changes. Use Node.js 24 in a private owner terminal that supports `/dev/tty`. Do not use a recorded terminal, agent terminal, or screen share. From `apps/web` in the exact reviewed checkout, run:

Export the approved receiver settings `WEBHOOK_VERCEL_TEAM_ID`, `WEBHOOK_RECEIVER_VERCEL_PROJECT_ID`, and `WEBHOOK_RECEIVER_VERCEL_HOST` from private configuration.

```sh
node --disable-sigusr1 scripts/webhook-signing-secret-operator.ts
```

Enter an authorized `nasko5` Vercel API token at the hidden prompt. The tool pins the receiver project and checks that the key is absent in all scopes. Type `stage and display the receiver signing secret` when the confirmation prompt appears. The tool checks the target and the key again. It generates 32 random bytes in memory and makes one create-only request for Production Sensitive `GITHUB_WEBHOOK_SECRET`. It checks the creation acknowledgment and reads back the setting metadata without decrypting the value.

The tool intentionally displays the secret only on the private controlling terminal after both checks pass. Keep the value private for the later owner entry. Never paste it into chat. Do not write it into a file or shell command. Type `secret received privately` without the secret itself. The expected status is `staged_and_received`. A separate approval is necessary to deploy with the new setting, to grant receiver EXECUTE, or to activate GitHub delivery.

- `preflight_failed` or `cancelled`: This run did not send a write. Check the target and setting metadata before requesting another run. If a setting already exists, preserve it for review.
- `write_unconfirmed`: The write may have succeeded. The tool did not display the secret. Hold deployment and activation. Check only the setting metadata and wait for any pending operation. An existing setting does not recover the secret. If the setting exists, request separate approval to remove that exact unused setting before a new staging attempt. If the outcome is still uncertain, stop.
- `handoff_unconfirmed`: Vercel confirmed the setting, but the owner may not have received the secret. If the owner securely retained the complete value, confirm that privately without sending it. If the value was lost or exposed, hold deployment and activation and request separate recovery approval for that exact setting. The tool does not repeat the write, show the value again, or generate a replacement.
- If the terminal closes without a result, treat the write as uncertain until the metadata and the owner receipt are reconciled. Vercel Sensitive values cannot be read back. Do not attempt recovery from a deployment bundle.

##### Signing-secret staging handoff (Implemented, v0.3)

The owner ran the tool at `da22fad07e4e55e382b305f27294284daa41b31b` and reported `webhook_signing_secret: staged_and_received`. The owner holds the secret privately. Two earlier invocations used the host's default Node.js 26 and stopped with `operator_stopped_check_state` before the token prompt or a write. The successful invocation used `mise exec node@24 -- node`. Check the Node.js version before running either credential operator or the signing-secret staging tool. If the default is different, use the installed Node.js 24 toolchain explicitly.

A read-only metadata check confirmed exactly one `GITHUB_WEBHOOK_SECRET` setting on `nasko5/devws-webhook-development`. It is Production Sensitive. The unsigned POST on the stable receiver URL still returned HTTP 503 with `Cache-Control: no-store` and `{"outcome":"temporarily_unavailable"}`.

The owner approved one fresh receiver-only deployment with the staged settings. A clean checkout of `da22fad07e4e55e382b305f27294284daa41b31b` deployed from the receiver root with Node.js 24 and `vercel@65.16.0`. Vercel confirmed READY deployment `<vercel-deployment-id>` at that exact SHA. It assigned `<vercel-receiver-hostname>` and generated `<vercel-receiver-deployment-hostname>`. Git remains disconnected and there are no deploy hooks.

An unsigned JSON POST to the stable receiver URL returned HTTP 401 with `Cache-Control: no-store` and `{"outcome":"invalid_signature"}`. This check shows that the deployed receiver rejects unsigned input. Receiver EXECUTE and GitHub delivery were disabled at the time.

The owner sent a signed ping from a private terminal. An earlier attempt returned an invalid signature. After the owner re-entered the secret privately, the receiver returned HTTP 200 with `{"outcome":"ping"}`. This verifies that the owner and the deployed receiver use the same signing secret. The ping does not call ingest.

##### Receiver execution maintenance (Implemented, v0.3)

The relay granted EXECUTE in the Neon SQL Editor on the development branch, in `devws_dev` as `neondb_owner`. The first attempt omitted `SET ROLE`, failed with SQLSTATE `42501`, and rolled back.

The successful guarded DO block checked the exact `regprocedure`, its owner, SECURITY DEFINER, and zero non-owner grants. It used `SET LOCAL ROLE devws_webhook_owner`, granted EXECUTE on that function only to `devws_webhook_receiver`, then used `RESET ROLE`. It checked the result before commit. This sequence mirrors the grant in the reviewed `enable` command. The relay used the SQL Editor for this operation. The CLI's fresh direct runtime authentication was outside this procedure.

The relay ran the catalog query below after the grant and reported one row. `target_ok`, `function_ok`, `receiver_execute`, `binding_ok`, and `ledger_ok` were true. `public_execute` and `runtime_execute` were false. `nonowner_grants` and `exact_receiver_grants` were both one. The receiver has no grant option. The query checks the exact binding and all 14 migration checksums. Keep GitHub delivery disabled until activation approval.

```sql
WITH f AS (
  SELECT p.* FROM pg_catalog.pg_proc p
  WHERE p.oid = pg_catalog.to_regprocedure(
    'devws_webhook.github_webhook_ingest(uuid,text,text,text,text,bigint,timestamptz)')
), acl AS (
  SELECT a.grantee, a.privilege_type, a.is_grantable
  FROM f CROSS JOIN LATERAL
    pg_catalog.aclexplode(coalesce(f.proacl, pg_catalog.acldefault('f', f.proowner))) a
  WHERE a.grantee <> f.proowner
), ledger AS (
  SELECT count(*) = 14
    AND count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL) = 0
    AND encode(sha256(convert_to(string_agg(migration_name || ':' || checksum, chr(10)
      ORDER BY migration_name COLLATE "C"), 'UTF8')), 'hex') =
      'cd480f56b0a8ca0f5c5eb168c86373f6842caa40ea1116c9bb0e0a6b726dcd74' AS matches
  FROM public._prisma_migrations
)
SELECT current_database() = 'devws_dev' AND session_user = 'neondb_owner'
    AND current_user = session_user AS target_ok,
  pg_catalog.pg_get_userbyid(f.proowner) = 'devws_webhook_owner'
    AND f.prosecdef
    AND f.proconfig @> ARRAY['search_path=pg_catalog, pg_temp', 'lock_timeout=2s']
    AS function_ok,
  EXISTS (SELECT FROM acl WHERE grantee = 0 AND privilege_type = 'EXECUTE')
    AS public_execute,
  pg_catalog.has_function_privilege('devws_app_runtime', f.oid, 'EXECUTE')
    AS runtime_execute,
  pg_catalog.has_function_privilege('devws_webhook_receiver', f.oid, 'EXECUTE')
    AS receiver_execute,
  (SELECT count(*) FROM acl) AS nonowner_grants,
  (SELECT count(*) FROM acl
    WHERE grantee = ('devws_webhook_receiver'::regrole)::oid
      AND privilege_type = 'EXECUTE' AND NOT is_grantable) AS exact_receiver_grants,
  (SELECT count(*) = 1 AND count(*) FILTER (
    WHERE b."singleton" AND b."workspaceId" = '01a23641-7be8-770a-91e4-0366d2f6e0ee'
      AND b."installationId" = '189499271' AND b."repositoryId" = '1480392378'
      AND b."accountId" = '174639792' AND b."binding" =
        '4038843dfebff56d03ff150056e476bb90e686f9cf29c7c9d066d96d4820f785'
      AND EXISTS (
        SELECT FROM public."Workspace" w
        JOIN public."WorkspaceMember" m
          ON m."workspaceId" = w.id AND m."userId" = w."ownerId"
        WHERE w.id = b."workspaceId" AND w.type = 'PERSONAL' AND m.role = 'OWNER'
      )
  ) = 1 FROM public."GitHubWebhookBinding" b) AS binding_ok,
  ledger.matches AS ledger_ok
FROM f CROSS JOIN ledger;
```

##### GitHub delivery activation (Implemented, v0.3)

The owner confirmed webhook activation for GitHub App `6077506` on the development receiver at `https://<vercel-receiver-hostname>/api/github/webhook`. The owner also confirmed that the receiver accepted GitHub's signed ping. The ping does not call ingest or verify database connectivity.

A separate approval is necessary before an operator triggers or redelivers an eligible `pull_request` event for verification.

<a name="first-live-merge-result-implemented"></a>

##### First live merge result (Implemented, v0.3)

GitHub merged [PR #1](https://github.com/AtanasRaev/developer-workspace/pull/1) at commit `3550566f724a6dfec3db948b913554c2f4ead0fd`. The owner confirmed that the **Merged** marker appeared on the linked 13-second non-billable session in the `developer-workspace` project in the bound Personal workspace. This verifies GitHub delivery through the development receiver, Neon ingest, and app display for this merge.

The status in GitHub App **Recent Deliveries** and the delivery latency remain unverified.

<a name="receiver-and-outbox-check-on-2026-12-16-implemented-in-development"></a>

##### Receiver and outbox check on 2026-12-16 (Implemented in development, v0.5)

The owner approved a receiver-only deployment of `main` at `9ad837c63b5918f079b3233bd3bf866317c54435` to `nasko5/devws-webhook-development`. The deployment used a clean export of tracked files, Node 24, and `vercel@65.16.0`. Deployment `<vercel-deployment-id>` reached `READY` at the stable alias `<vercel-receiver-hostname>`.

- An unsigned JSON POST to `/api/github/webhook` returned HTTP 401 with `{"outcome":"invalid_signature"}`.
- GitHub manual redelivery `47dea3b4-f88b-11f1-86a1-958ee6b59fbe` (`pull_request.closed`, PR #30) completed at `2026-12-16T13:06:36Z` in 1.71 s. It returned HTTP 200 with `{"outcome":"accepted","marker":"pending"}`. The first delivery returned HTTP 503 on the previous build. The [manual outbox run](v0.5-outbox.md#live-merge-delivery-on-2026-12-16-implemented-in-development) delivered the event.
- GitHub manual redelivery `10930794-f942-11f1-98fa-62fdf333a315` (PR #37 merge) returned HTTP 200 with `{"outcome":"ignored"}` in 1.4 s. The first delivery returned HTTP 503 on the previous build. The result matched the expected result for a pull request with no linked session.

##### Live merge check procedure (Implemented, v0.3 to v0.5)

Before merging the test pull request, confirm that it is linked to a completed timer session on an active project in the bound Personal workspace. Confirm that the project has a verified connection that matches the current binding and still has access to the repository. The receiver can return HTTP 200 with `{"outcome":"ignored"}` when it finds no matching association. That response does not record a merge.

After the merge, check the exact delivery in GitHub App **Recent Deliveries**. The first accepted delivery returns HTTP 200 with `{"outcome":"accepted","marker":"pending"}`. Record its outcome and the response time if GitHub shows it.

Wait for the [Merge outbox worker](v0.5-outbox.md#worker-workflow-implemented-v05) to deliver the event. Check the worker run and its delivery result in the Actions log. The owner can approve a manual recovery run on `main`. After delivery, open the same completed session and confirm that it shows **Merged** with the correct merge time. The v0.3 first live merge result above is historical evidence from before the outbox.
