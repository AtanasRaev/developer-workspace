# GitHub attachments for tasks and completed timer sessions

## Slice 1 — Storage and export (Implemented in the repository)

The storage service accepts facts that the server has already verified. It makes no GitHub requests. The first release requires a verified GitHub connection in the configured Personal workspace. It excludes manual issue, branch and commit links.

A parent is one task or one `CompletedTimerSession`. An active timer, a manual entry and a timer interval cannot be parents. Each parent can have 20 active attachments across the three kinds. One session can have several commits. [Task PR links](manual-links-slice.md) and [session PR links](completed-timer-session-pr-links.md) keep their own tables, limits and retry rules. A branch at timer start remains a separate snapshot.

| Kind   | Target in the verified repository                      | Additional saved data    |
| ------ | ------------------------------------------------------ | ------------------------ |
| Issue  | Positive safe integer number                           | Opaque GitHub node ID    |
| Branch | Exact branch name, including case, slashes and Unicode | Initial verified tip SHA |
| Commit | Full SHA                                               | None                     |

The service accepts the branch name `@`. It rejects names that contain `@{`. It checks Git branch syntax and limits the name to 1,024 UTF-16 code units. It rejects control characters, unpaired surrogates and bidirectional formatting characters. Both SHA fields use `GitHubCommitSha` with 40 lowercase hexadecimal digits.

The pilot requires a Personal Owner session. If the login expires during the GitHub request, the pilot returns `401 UNAUTHENTICATED` for creation or opening of an attachment or pull request link. For Team access, see [Team items](api.md#team-github-items-implemented-g5-part-2). The service lists active rows first by creation time and then by ID, both in descending order. Saved text stays available after GitHub access ends. The [workspace ZIP](data-export.md) includes active rows for that owner.

### Writes and retries (Implemented in the repository)

1. Check access to the parent. Lock the workspace, memberships and session. Lock the project with `FOR NO KEY UPDATE`. Check access again.
2. Check the creation key for this parent. Compare the fingerprint of the kind, target and connection revision. An exact retry returns the saved ID and revision. Reject a different request or a removed receipt.
3. For a new attachment, check the project, connection revision, binding, repository ID and owner account ID. Check the active target and count under the same lock. Insert one record.
4. Remove by exact ID. Clear the repository and target fields. Keep the receipt and actor history until parent deletion. A repeated removal returns the same ID. Use a new creation key to attach the target again.

Project archive permits reads and confirmed retries. It blocks new attachments and new removals. Task archive alone does not block writes. Removal on an active project works after disconnect. No attachment produces an audit event, outbox event or merge marker.

### Upgrade and rollback (Planned for hosted environments)

Apply the [database expansion and grants](database.md#github-attachments-implemented-in-the-repository) before the new build. The foreign keys can briefly block writes to the parents. Check long transactions if the lock timeout expires. No backfill is necessary.

For rollback, restore the previous compatible application build. Keep the migration and records. The earlier build can still save timers and PR links. Its pages and exports omit the new attachments.

## Slice 2 — Verification and API (Implemented in the repository)

The [API](api.md#github-attachments-implemented-in-the-repository) supports list, create, open and remove operations on both parents. Each operation requires an authorized browser session. A mutation requires the exact application Origin. The routes read the session without a refresh or membership repair.

- A new attachment requires a verified connection. The server checks the receipt, active target and capacity under the project lock. It releases the lock before it contacts GitHub. It repeats the checks before insertion. If a concurrent request saved the same receipt, the server returns that receipt.
- A user can start **20 verifications per UTC minute** across both parents, all three kinds, creation and opening. Failed attempts count. Lists, removals and confirmed retries use no quota.
- The pilot checks the installation, selected repository, owner account ID and type, binding and revision. It uses a six-second deadline and bounded responses. It rejects GitHub API redirects. It keeps tokens in memory and attempts to revoke the installation token after each lookup.
- The server accepts open and closed issues. It rejects any `pull_request` field. It checks the repository and issue number. On open it also checks the saved node ID. It does not search for transferred issues.
- The server checks the exact `refs/heads/<name>` ref and requires a commit object. Branch attachments follow the name. The list shows the initial tip. Opening a branch goes to the current tip commit. For a commit attachment, the full SHA must match.
- On open, the server checks the current connection against the saved repository and account IDs. It repeats the authorized read after verification. A removed attachment or changed connection prevents the redirect. The server builds the destination from the current verified repository name. Project archive permits verified opens.
- The pilot keeps its binding after provider errors. It does not retry automatically. Each process observes GitHub backoff for its configured binding. For the shared pause and retry rules, see [saved Personal App connections](#saved-personal-app-connections-implemented-g3-part-2). A repository transfer requires approved rebinding and reconnection. Remove the old attachment and create a new one to use the new owner.

## Slice 3 — Web controls (Implemented, U2)

Open the [project GitHub page](frontend.md#project-github-page-implemented-u2). Select **Link work** or **Manage links** on an issue, branch or commit. Select a task or a completed session. The dialog reads one page at a time. It uses the project task and completed session routes. A retry uses the original creation key.

Task details and the project Time page show the saved attachments. The Time page reads the attachments for all visible sessions in one query. This query uses the same transaction as the session list. Each session has a separate limit of 20 active attachments. Each branch attachment shows the commit SHA at creation. If someone deletes the branch and creates it again with the same name, the link can point to other work. The server verifies the current tip when you open the link.

The pages use the local list and do not prefetch destinations. The list supplies `canOpen` for each item. The Team list also supplies `rights`. A disconnect keeps the saved text. On an active project, a user with removal rights can still remove the attachment. Confirm removal when the page cannot offer the same link again.

Keep file, line and comment links, automatic linking, synchronization and repository writes out of scope. The CLI, MCP, Herdr and existing merge processing stay unchanged.

## Permissions and approval (Planned for hosted use)

For the pilot, use the [GitHub App](github-repository-pilot.md) with one selected repository. The current grant order is Metadata, Pull requests, Contents and Issues, all read-only. Branches and commits require the first three grants. Issues require all four under the current installation check. Contents access can expose source code. Issues access can expose private discussions.

- Development App `6077506` has the four documented grants on `AtanasRaev/developer-workspace` only. Confirm the repository and binding before a live test.
- The production release record does not confirm an installation or binding. Keep production verification disabled until the owner approves an App installation and the production binding. Never copy development credentials.
- Self-hosted operators authorize the installation and configure `GITHUB_PILOT_BINDING` and `GITHUB_PILOT_PRIVATE_KEY`. No receiver is necessary.

Get separate owner approval for each hosted action in each environment. This includes App creation, installation, grant changes and acceptance, repository selection, keys, secrets, binding and connection changes, migrations, database grants, deployment, rollback and live test writes. Changes to webhooks, workers, hosted CLI access, token scope, Team access or existing security limits also require separate approval.

## Saved Personal App connections (Implemented, G3 part 2)

Use the [same attachment requests](api.md#saved-links-and-attachments-implemented-g3-part-2) on tasks and completed sessions. The server checks the receipt, active target and capacity before it charges the user. It repeats these checks under the project lock before insertion. After a failed lookup, it checks only the authorized parent and the receipt. The installation pause applies across servers. If access expires during verification or the save, the server can check and repeat the lookup once. A second expiry gives 503.

The list uses only local records. A missing permission in the snapshot sets `canOpen` to false. A create or open checks the grant again, including an open on an archived project. The server compares the repository and owner account IDs on open. A different connection to the same repository and account can open an old attachment. A change of connection during an open prevents the redirect. Loss and disconnect preserve the records. The owner name restriction and attachment constraints stay in effect.

## Team items (Implemented, G5 part 2)

All current Members can read and open task attachments. The Owner and the assigned Member can add and remove them. Removal, departure or account deletion of the person who added an attachment preserves the task attachment. The Owner can use all completed sessions in the project. Each other Member can use only sessions that they started.

The [list rights](api.md#team-github-items-implemented-g5-part-2) apply even to an empty list. A transfer stops verification. A new Owner can disconnect and reconnect the same repository and account. The Team workspace ZIP omits attachments. See [storage and export](database.md#team-github-items-implemented-g5-part-2).
