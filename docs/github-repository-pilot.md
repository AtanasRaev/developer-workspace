# GitHub repository pilot

## Scope and operation (Implemented, v0.3)

The owner of the configured Personal workspace can connect one verified GitHub repository to one active project. Open the project. Select **GitHub**. Select **Review repository**. Confirm the repository name before you select **Connect repository**. **Check access** verifies the connection again. The GitHub page shows the last verification time. The project summary uses local data. Manual repository and pull-request links stay separate.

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

## Open pull requests (Implemented, v0.3)

Select **GitHub** on an active project with a verified connection. The default view shows up to 20 open pull requests per page. The app does not load the list when you open the project. The list does not save pull requests or change manual task links. Use **Check access** to update the saved verification state.

The original pilot build accepts only **Metadata: read**. The first build with the pull-request list accepts **Metadata: read** alone or with **Pull requests: read**. Deploy a build that supports the list before you add Pull requests read. Repository verification tokens continue to use only Metadata read. List tokens add Pull requests read and use the same single repository.

After separate approval for the permission change, grant **Pull requests: Read-only** on the existing private App. Approve the new permission on the existing installation. Keep its repository selection and webhook settings. Confirm repository verification still works, then load the pull requests. [GitHub permission approval](https://docs.github.com/en/apps/using-github-apps/approving-updated-permissions-for-a-github-app)

Before a separately approved rollback to the Metadata-only pilot build, restore the installation to **Metadata: read** only. The list then becomes unavailable. The rollback does not require a database change.

## Link a pull request to a task (Implemented, v0.3)

Open **GitHub** on the active project. Select **Link work** or **Manage links** on an open pull request. Select **Link task** beside the task. The picker opens on request and does not save PR metadata. The server verifies that the selected PR is open in the connected repository and saves its canonical URL in the existing task-link list.

A saved link uses the same limit, duplicate checks, edit and remove actions as a manual link. It stays in the task when the PR closes or the owner disconnects the repository. Archived project links are read-only. The previous build can display, edit and remove these links. This slice needs no migration or additional permission.

## Repository branches (Implemented, v0.3)

On the GitHub page of an active connected project, select **Branches**. The app reads up to 20 names per page and shows them as text. Use **Previous** and **Next** to change pages. If the list has more results after page 50, the app shows the limit. The app reads the current page on each request. Changes on GitHub can move a branch between pages.

Only the signed-in Personal workspace owner can load a page. The server verifies the installation and repository ID. After GitHub replies, the server checks the owner, active project, connection revision, and binding again. The app does not save branches or change timer branch snapshots. There is no database migration.

The signed-in relay validated lazy loading and keyboard pagination on development build `d06ff2d50405be15b7d7ec05f00aa78fe5c936c1`. All 30 displayed names matched GitHub in order across two pages. Synthetic tests cover the 50-page limit. The live check did not reach that limit.

### Permission rollout and rollback (Implemented, v0.3)

Deploy compatible code before you approve Contents access. This build accepts three installation permission sets: **Metadata: read** only, **Metadata: read** with **Pull requests: read**, or those two permissions with **Contents: read**. It rejects other permissions and write access. Repository verification keeps Metadata-only tokens. Pull-request operations keep their current token permissions. Branch requests use only Metadata and Contents read on the configured repository.

**Contents: Read-only** grants access to repository contents beyond branch names. Obtain separate approval before you add it to the private App and approve it on the existing installation. Keep the sole selected repository. This procedure preceded the separately approved development webhook activation. Check the repository connection and pull-request list before you load branches. [GitHub branch API](https://docs.github.com/en/rest/branches/branches#list-branches)

Before an approved rollback to build `b044d636daeedb694b943f7c7c0166bd8c02a7b4`, restore the App and installation to **Metadata: read** plus **Pull requests: read**. Verify that set on the installation before the rollback. The older build rejects the Contents grant. Keep the database and saved links.

## Default branch commits (Implemented, v0.3)

On the GitHub page of an active connected project, select **Commits**. Each row shows a short commit SHA, the first line of the commit message, the time the commit was made (UTC), and a link to the commit on GitHub. The server uses the commit's committer timestamp. It sends a maximum of 256 characters from the subject. It replaces control and bidirectional formatting characters with the replacement character.

If you omit the branch, the server sends no `sha` filter. GitHub then uses the current default branch. To change the branch, enter its name and select **Show commits**. Each request reads one page with up to 20 commits. Select **Previous** or **Next** to change pages. The list shows a message if more results exist after page 50. This is a live view. A change to the default branch or its history can move results between requests. [GitHub List commits API](https://docs.github.com/en/rest/commits/commits#list-commits)

The session, repository, and Contents permission checks follow the branch list procedure. Only the owner can load the list. The server derives the links from the verified repository name and full commit SHAs. A confirmed empty repository gives an empty list. Other conflicts from the history endpoint leave the saved connection intact and give a temporary error.

There are no saved commits or associations. This slice needs no migration or permission change. A rollback to `d06ff2d` can keep the three approved read permissions. For earlier builds that reject Contents read, use the permission rollback procedure above.

## Repository issues (Implemented, v0.3)

On the GitHub page of an active connected project, select **Issues**. The project does not load issues when it opens. The list shows the number, title, and state of open and closed issues. The page also shows [labels and assignees](api.md#github-issue-labels-and-assignees-implemented-g6c). The server derives each GitHub link from the verified repository name and issue number. The app does not save issues. It uses the same owner, project, connection revision, and binding checks as the branch list.

The server requests one GitHub page of up to 20 results, in order from newest to oldest creation time. The GitHub endpoint includes pull requests. The server removes them from the page. A page can show fewer than 20 issues or no issues. If GitHub indicates that another page exists, use **Next** to read it, even if the current page shows no issues. **Previous** and **Next** refer to GitHub pages. The app stops at page 50 and shows a message if more results exist. Changes on GitHub can move results between pages. [GitHub List repository issues API](https://docs.github.com/en/rest/issues/issues#list-repository-issues)

### Issues permission rollout and rollback (Implemented, v0.3)

Deploy code that supports Issues read before you approve the permission. With separate approval, add only **Issues: Read-only** on the private App and approve it on the existing installation. Keep the sole selected repository. This procedure preceded the separately approved development webhook activation.

The first build with the issues list accepts the three earlier sets and one new exact set: **Metadata: read**, **Pull requests: read**, **Contents: read**, and **Issues: read**. It rejects other combinations and write access. Issue tokens request only Metadata and Issues read for the configured repository. The other operations keep their current token permissions.

Before an approved rollback to build `3ea985193dd9e18cb4b80d6d9843f6865117e116`, remove Issues read from the App. Confirm the installation has exactly Metadata, Pull requests, and Contents read. For older builds that reject Contents read, follow the branch permission rollback procedure. This slice needs no database migration. A rollback keeps the repository connection and existing links.

## Verification diagnostics (Implemented, v0.3)

After an approved deployment, open **Logs** for **Nasko → devws-development** in the signed-in Vercel dashboard. Filter for the deployment and the time of the failed request. Search for `github.pilot_verification_failure` in the runtime log. Use `correlationId` to group the failure records from one verification attempt. The server generates this ID for the attempt. Read the `stage`, `outcome`, and `httpStatus` fields. The HTTP status is present only when the server received a valid status. [Vercel runtime logs](https://vercel.com/docs/logs/runtime)

The stage shows where the failure occurred. It can identify PEM parsing or signing, installation lookup or validation, token issuance, repository lookup or validation, or token cleanup. Cleanup failures do not change the verification result. The browser continues to show the existing error.

At `pem_signing`, `missing_input` means the authorized verification request found no key for its configured workspace. `pem_parse_error` means the runtime could not parse the key. `unsupported_key_type` means the parsed key is not RSA. `signing_error` means token signing or preparation failed after parsing. These outcomes occur before any request to GitHub.

The Vercel connector currently returns HTTP 403 for these logs. If it does, ask an operator with access to use the signed-in dashboard. Share only the diagnostic fields listed above. Keep provider responses, request data, and credentials out of the report.

## Limits (Planned)

The [development merge webhook](github-merge-webhook.md#first-live-merge-result-implemented) marked PR #1 as **Merged** on its linked 13-second timer session. The delivery status and latency for PR #1 remain unverified. The later [development receiver record](github-merge-webhook.md#receiver-and-outbox-check-on-2026-12-16-implemented-in-development) includes these checks for other deliveries. General repository sync, activity collection, automatic linking, and onboarding for multiple workspaces are later work. Before onboarding other workspaces, verify the GitHub user's authority to grant access and store each verified grant in its workspace.

## v0.3 owner acceptance checklist (Implemented)

Use the connected project during normal work. Record checks that need real repository activity as pending until that activity occurs.

1. Select **Check access** and confirm that the connected repository is the one you expect.
2. When real open pull requests exist, select **GitHub** on the project. Open a listed pull request and confirm that GitHub shows the same repository and pull-request number.
3. Use the picker to link a real pull request to a relevant task or completed timer session. Reload the page and confirm that the link still opens the correct pull request.
4. Open the completed 13-second session linked to PR #1 and confirm that it shows **Merged**. Optionally, check PR #1 in GitHub App **Recent Deliveries** and record the status and response time if visible.
5. During normal work, use the repository panels to find a branch, a default-branch commit, or an issue you need. Confirm that the panel shows the expected result.
6. Confirm whether you no longer copy most GitHub links manually. Note which links you still copy and whether that prevents you from accepting v0.3.

## v0.3 acceptance evidence (Implemented)

The signed-in relay ran the checklist in the development app on behalf of the owner on 2026-12-12 from about 17:08 to 17:15 UTC. The owner delegated the final acceptance decision to the relay.

1. **Pass.** **Check access** showed `AtanasRaev/developer-workspace` with **Last verified** at 17:08 UTC.
2. **Pass.** **Load pull requests** listed **#2 Record v0.3 acceptance evidence**. It matched the open [GitHub PR #2](https://github.com/AtanasRaev/developer-workspace/pull/2) on `v03-acceptance-evidence`.
3. **Pass.** The relay created the task **Record v0.3 acceptance evidence** (Feature, In progress) and selected **Link an open pull request**, then **Link PR #2**. After reload, the task showed the saved link `https://github.com/atanasraev/developer-workspace/pull/2`. The stored URL uses a lowercase owner name and points to the same pull request.
4. **Pass.** The 13-second non-billable session stopped at 07:28:20 UTC on 2026-12-09 showed saved PR #1 and **Merged 2026-12-09 07:29:04 UTC**. The optional GitHub App **Recent Deliveries** check required owner two-factor authentication. Its status and response time remain unverified.
5. **Pass.** The first branch page showed 20 branches with **Next** available. The first default-branch commits matched `git log` (`46635bb`, `60a598b`, `9a074b7`). The Issues panel showed **No issues.**, which matched the repository.
6. **Accepted by the relay on the owner's behalf.** In normal work, developers mainly copied pull-request links for tasks and sessions. They can now select those links in the app, and the webhook shows the merge state automatically. The repository panels show branches, default-branch commits, and issues with GitHub links. Tasks and sessions can attach only pull requests. Attachments for issues, branches, and commits are follow-up work. File, line, and comment links are out of scope. These gaps do not block v0.3 acceptance.

## Attachment verification (Implemented in the repository)

The [attachment API](github-attachments.md) uses the current installation and one selected repository. Branch and commit checks require Metadata, Pull requests and Contents read on the installation. Issue checks also require Issues read. The token for each lookup requests Metadata read and only the applicable Contents or Issues read permission. Attachment lookups do not change the connection. The [GitHub page](frontend.md#project-github-page-implemented-u2) includes the attachment controls.

## Server configuration for saved connections (Implemented, G1)

`GITHUB_APP_ID` is optional. Use a positive decimal integer without leading zeros, at most `9007199254740991`. The server compares this ID with the App ID in the project slot. An unset, empty or invalid value disables saved connections. G1 always refuses provider access for a saved connection. The pilot still uses only `GITHUB_PILOT_BINDING` and `GITHUB_PILOT_PRIVATE_KEY`. Keep all three variables out of production.

## Additional server settings (Implemented, G2)

For the Personal connection API, use the [separate development App](github-app-development.md). Keep the pilot settings unchanged. For access events, use a separate `GITHUB_APP_WEBHOOK_SECRET`. The pilot uses `GITHUB_WEBHOOK_SECRET`.

## Saved repository lists (Implemented, G3 part 1)

The [saved list API](api.md#saved-repository-lists-implemented-g3-part-1) uses the development App. It supports installations with all or selected repositories. Each list uses a token for one repository. A missing Issues permission does not block branches or commits. The pilot keeps its existing permission combinations and limits. Keep the pilot settings unchanged. The project header links to the GitHub page. The pilot has no [CI status](api.md#github-ci-status-implemented-g6d). The request gives `unavailable` without a GitHub request.

## Saved links and attachments (Implemented, G3 part 2)

The [item API](api.md#saved-links-and-attachments-implemented-g3-part-2) uses the same App access checks. The pilot still uses its original permission combinations. Its session redirects still verify the repository with Metadata read. Keep the updated [ingest function](database.md#github-session-link-origin-implemented-g3-part-2) on rollback.
