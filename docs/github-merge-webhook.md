# GitHub merge webhook

## Behavior (Implemented locally)

The development receiver accepts the GitHub App `pull_request` event when the action is `closed` and the pull request is merged. A signed `ping` does not write data. Other events do not change the app.

On the project Time page, the owner can see **Merged** and the merge time for an explicitly linked pull request. The app matches the saved project, repository ID, and pull request number. Use the same authorization and link-opening checks as for an existing association. Do not fetch GitHub on page load. Do not create links, change tasks, or change time entries.

An accepted merge fact stays in the project after archive, disconnect, or confirmed loss of access. The marker stays on the saved association. The existing link checks determine if the destination is available. If the owner removes the association, its marker is no longer visible. Reconnecting does not rewrite a merge fact or move it to a different project. A merge accepted for one project never appears in another project. A new merge requires an active connection and a matching active session association. An ignored delivery does not store a receipt or a merge fact. There is no automatic backfill.

## Intake and local setup (Implemented locally)

The receiver is a separate process with one POST route. Verify the SHA-256 HMAC on the raw request body before JSON parsing. Limit the body to 1 MiB. Bound request, database connection, and statement times. Use fixed responses. Keep payloads, headers, keys, connection strings, and raw errors out of diagnostics.

Use a webhook signing secret distinct from the GitHub App private key. Give the receiver only a dedicated database credential. The ingest operation checks the signed installation ID, repository ID and owner ID against the operator binding. It checks the current Personal workspace owner and verified, active project connection under the project lock. The signature authenticates the body only. Do not use the delivery ID or event header as proof of identity.

Store the first accepted delivery receipt and the merge fact in one transaction. The first accepted fact fixes the merge timestamp. An exact accepted delivery retry succeeds without an additional write, even if the project later disconnects. A reused accepted delivery ID with a different body digest conflicts. A new delivery ID for the same merge returns a duplicate outcome without writing a receipt or a fact. Return success for a write after the database commits. After a temporary failure, inspect the fixed outcome and use GitHub's manual redelivery control. GitHub does not automatically redeliver failed deliveries.

Use a throwaway PostgreSQL database on loopback. Apply the migrations with the repository's guarded test migration command. The new migration creates empty tables and an ingest function. It also adds a partial lookup index for active session associations. The index build can briefly block writes to that table. The previous application can use the expanded schema.

As the operator in the test database, create a synthetic Personal workspace, owner, project, verified repository slot, and explicit session association. Insert one `GitHubWebhookBinding` row for that workspace. Set `installationId`, `repositoryId`, and `accountId` to the synthetic installation, repository, and owner IDs. Set `binding` to the fingerprint of the same synthetic server binding used by the verified repository slot.

Create a dedicated login for the receiver in the throwaway cluster. Keep its password in the receiver's environment. Grant it only database connect, schema usage, and execute on the ingest function. Use the actual test schema in place of `public` when necessary.

```sql
GRANT USAGE ON SCHEMA public TO devws_webhook_receiver;
GRANT EXECUTE ON FUNCTION public.github_webhook_ingest(
  uuid, text, text, text, text, bigint, timestamptz
) TO devws_webhook_receiver;
```

Give the login no table grants, elevated role attributes, role memberships, or schema creation rights. The function uses fixed schema references and a restricted search path. The migration removes its default public execute privilege in the same transaction. The function accepts calls in `READ COMMITTED` mode.

Set `GITHUB_WEBHOOK_DATABASE_URL` to the dedicated test login URL on literal loopback. The database name must end in `_test`. Set `GITHUB_WEBHOOK_SECRET` to a synthetic high-entropy secret of 43 to 128 base64url characters. If necessary, set `GITHUB_WEBHOOK_DATABASE_SCHEMA` to the test schema. Run `pnpm --filter @devws/github-webhook start`. Send a synthetic signed request to `http://127.0.0.1:3097/github/webhook`. The process binds only to loopback.

## Hosted ingress and recovery (Planned)

Hosted ingress, credentials, and GitHub event subscription require separate approval. Use an isolated HTTPS receiver that cannot access the app's general database interface. Keep the GitHub webhook URL free of Vercel automation bypass credentials. Keep browser Deployment Protection in place.

If migration succeeds and deployment fails, check the serving build, migration ledger, checksum, and database objects before retrying. Keep the expanded schema and saved facts. Before an application rollback, disable webhook delivery and stop the receiver. Preserve the receipts. Use only a verified compatible build. Do not reverse the migration. Queues, an outbox, scheduled retries, and synchronization are deferred.
