# GitHub repository pilot

## Scope and operation (Implemented, v0.3)

The owner of the configured Personal workspace can connect one verified GitHub repository to one active project. Open the project page and select **Review repository**. Confirm the repository name before you select **Connect repository**. **Check access** verifies the connection again. The project page shows the last verification time. Page loads do not contact GitHub. Manual repository and pull-request links stay separate.

The pilot uses a private GitHub App on its owning account. The operator must select **Only select repositories** and grant access to one repository. Set the repository permission to **Metadata: read**. Leave other permissions and webhooks disabled. A repository-scoped token proves access to the selected repository. The operator must check the installation's repository list separately. The application cannot use the scoped token to check what other repositories the installation can access.

Supply both settings to the server at runtime. Leave both unset to disable verification. The existing app flows work without these settings.

- `GITHUB_PILOT_BINDING` contains a JSON object with `workspaceId`, `appId`, `installationId`, `accountId`, `accountType` and `repositoryId`. Use the Personal workspace UUID. Use positive integers for the GitHub IDs. The account type is `User` or `Organization`.
- `GITHUB_PILOT_PRIVATE_KEY` contains the GitHub App RSA private key in PEM format. Supply it with a runtime secret store. Keep it out of the database, client, build inputs, tests, and logs.

The server checks workspace ownership and scopes the project before it contacts GitHub. It uses an App JWT to verify the configured installation, owning account, selection mode, and permissions. It requests a token scoped to one repository ID and Metadata read permission and then checks the exact repository and account IDs. It verifies the returned HTTPS address against the repository name. It keeps both tokens in memory and attempts to revoke the installation token after each verification. GitHub expires that token after one hour.

## Connection changes (Implemented, v0.3)

A new connection needs the current slot revision and confirmation of the reviewed repository. The server verifies the repository again before it saves. A check updates the name and URL if the same repository and owner IDs still match. A known access loss removes the outbound link. A timeout, rate limit, or ambiguous provider error leaves the saved verification state unchanged. A provider validation error alone cannot show whether a repository was removed.

**Disconnect** works without a GitHub connection and on archived projects. It clears the saved repository data and advances the slot revision. This prevents a stale request from restoring the connection. Disconnect does not uninstall the GitHub App. Remove the installation in GitHub to withdraw access there. To reconnect after a transfer or reinstall, the operator must verify the new identifiers and approve the binding separately. The owner must disconnect the old connection, then review and connect again.

## Migration and recovery (Implemented, v0.3)

The migration adds a project connection table, a composite foreign key, a uniqueness constraint, and a slot state check. It makes no changes to existing rows. The new foreign key can briefly block project writes during migration. The old application can continue to read and write its existing data. It has no connection controls. An application rollback keeps the connection table and saved rows.

If deployment fails after migration, identify the build that serves requests. Check the migration ledger, checksum, and new database objects with read-only checks. Keep the expanded schema when the migration finished and the checks agree. Stop if the ledger or database objects disagree. Use the normal review, Verify and deployment procedure to restore a compatible application. Refer to [Deployment](deployment.md). Do not reverse the migration to roll back the app.

## Verification diagnostics (Implemented, v0.3)

Open **Logs** for **Nasko → devws-development** in the signed-in Vercel dashboard. Filter for the deployment and the time of the failed request. Search for `github.pilot_verification_failure` in the runtime log. Use `correlationId` to group the failure records from one verification attempt. The server generates this ID for the attempt. Read the `stage`, `outcome`, and `httpStatus` fields. The HTTP status is present only when the server received a valid status. [Vercel runtime logs](https://vercel.com/docs/logs/runtime)

The stage shows where the failure occurred. It can identify PEM parsing or signing, installation lookup or validation, token issuance, repository lookup or validation, or token cleanup. Cleanup failures do not change the verification result. The browser continues to show the existing error.

At `pem_signing`, `missing_input` means the authorized verification request found no key for its configured workspace. `pem_parse_error` means the runtime could not parse the key. `unsupported_key_type` means the parsed key is not RSA. `signing_error` means token signing or preparation failed after parsing. These outcomes occur before any request to GitHub.

The Vercel connector currently returns HTTP 403 for these logs. If it does, ask an operator with access to use the signed-in dashboard. Share only the diagnostic fields listed above. Keep provider responses, request data, and credentials out of the report.

## Live development pilot (Implemented, v0.3)

The live pilot passed in `devws-development` on commit `3cb8a938a40857b34fa7feea8964db58490fae80`. The workflow built a fresh deployment. The stable and generated URLs resolved to the same READY deployment. Both URLs passed the Vercel Authentication and authorized health checks. Readiness and sign-in passed on the stable URL. All 12 migration checksums matched, and there were no pending migrations. [Deploy development run 47582464680](https://github.com/AtanasRaev/developer-workspace/actions/runs/47582464680)

- The saved connection to `AtanasRaev/developer-workspace` survived a browser reload. The initial connection exceeded the Review-only authorization. The action that created it remains unconfirmed.
- **Check access** passed on one attempt. A read-only database check confirmed the updated verification time.
- **Disconnect** cleared the link after reload. A read-only database check confirmed that temporary project `01a2483e-d719-73bb-a7da-8c4b4b39fc0b` was disconnected and archived.
- Other records covered by the preservation check, including timers, matched the baseline. The GitHub App installation and runtime configuration stayed in place.

## Limits (Planned)

The full v0.3 milestone remains open. Webhooks, sync, activity collection, automatic linking, and onboarding for multiple workspaces are later work. Before onboarding other workspaces, verify the GitHub user's authority to grant access and store each verified grant in its workspace.
