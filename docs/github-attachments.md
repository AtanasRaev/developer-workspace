# GitHub attachments for tasks and completed timer sessions

## Slice 1 — Storage and export (Implemented in the repository)

The service accepts facts that the server has already verified. It makes no GitHub requests. This slice has no attachment routes or controls. The first release requires a verified GitHub connection in the configured Personal workspace. It excludes manual issue, branch and commit links.

A parent is one task or one `CompletedTimerSession`. An active timer, a manual entry and a timer interval cannot be parents. Each parent can have 20 active attachments across the three kinds. One session can have several commits. [Task PR links](manual-links-slice.md) and [session PR links](completed-timer-session-pr-links.md) keep their own tables, limits and retry rules. A branch at timer start remains a separate snapshot.

| Kind   | Target in the verified repository                      | Additional saved data    |
| ------ | ------------------------------------------------------ | ------------------------ |
| Issue  | Positive safe integer number                           | Opaque GitHub node ID    |
| Branch | Exact branch name, including case, slashes and Unicode | Initial verified tip SHA |
| Commit | Full SHA                                               | None                     |

The service checks Git branch syntax and limits the name to 1,024 UTF-16 code units. It rejects control characters, unpaired surrogates and bidirectional formatting characters. Both SHA fields use `GitHubCommitSha` with 40 lowercase hexadecimal digits.

Only the Personal owner can use the service with a session. The service lists active rows first by creation time and then by ID, both in descending order. Saved text stays available after GitHub access ends. The [workspace ZIP](data-export.md) includes active rows for that owner.

### Writes and retries (Implemented in the repository)

1. Check ownership. Lock the project with `FOR NO KEY UPDATE`. Check the owner and the parent again in the authorized workspace.
2. Check the creation key for this parent. Compare the fingerprint of the kind, target and connection revision. An exact retry returns the saved ID and revision. Reject a different request or a removed receipt.
3. For a new attachment, check the project, connection revision, binding, repository ID and owner account ID. Check the active target and count under the same lock. Insert one record.
4. Remove by exact ID. Clear the repository and target fields. Keep the receipt and actor history until parent deletion. A repeated removal returns the same ID. Use a new creation key to attach the target again.

Project archive permits reads and confirmed retries. It blocks new attachments and new removals. Task archive alone does not block writes. Removal on an active project works after disconnect. No attachment produces an audit event, outbox event or merge marker.

### Upgrade and rollback (Planned for hosted environments)

Apply the [database expansion and grants](database.md#github-attachments-implemented-in-the-repository) before the new build. The foreign keys can briefly block writes to the parents. Check long transactions if the lock timeout expires. No backfill is necessary.

For rollback, restore the previous compatible application build. Keep the migration and records. The earlier build can still save timers and PR links. Its pages and exports omit the new attachments.

## Slice 2 — Verification and API (Planned)

Add list, create, open and remove operations under `github-attachments` on tasks and completed timer sessions. Use the existing API v1 project paths. Require a Personal owner session and check the exact Origin for mutations. Add strict contracts, OpenAPI entries and authorization tests. Keep existing clients and routes unchanged.

- Check the receipt and capacity before a new verification. Limit new create and open verification attempts to **20 per user per UTC minute** across both parents and all three kinds. Exclude local reads, removals and confirmed retries. Slice 1 does not apply this limit.
- Verify outside the database transaction. Check the installation, selected repository, owner account ID and type, binding and revision. Repeat the local checks before insert or redirect. Reject redirects from the GitHub API.
- Accept open and closed issues. Reject PRs. Check the issue number and saved node ID on open. Reject transferred issues and reused repository paths.
- Match the exact branch ref under `refs/heads/` and require a commit object. Branch attachments follow the name. **Open current tip** opens the newly verified commit. For a commit attachment, require an exact full SHA match.
- Build the GitHub destination from the current verified repository name. Use HTTP 303 with `Referrer-Policy: no-referrer`. Permit verified opens after project archive. If access ends, keep the text. After an ownership transfer, require approved rebinding and reconnection. Remove the old attachment and create a new one.

## Slice 3 — Web controls (Planned)

Add sections to task details and completed sessions on the Time page. Show the initial verified tip SHA. Warn that a deleted and recreated branch name can point to unrelated work. Load pickers on request. Do not prefetch links. Test reload, keyboard use, narrow screens, removal after disconnect and Team denial.

Keep file, line and comment links, automatic linking, synchronization and repository writes out of scope. The CLI, MCP, Herdr and existing merge processing stay unchanged.

## Permissions and approval (Planned for hosted use)

Use the [GitHub App](github-repository-pilot.md) with one selected repository. The current grant order is Metadata, Pull requests, Contents and Issues, all read-only. Branches and commits require the first three grants. Issues require all four under the current installation check. Contents access can expose source code. Issues access can expose private discussions.

- Development App `6077506` has the four documented grants on `AtanasRaev/developer-workspace` only. Confirm the repository and binding before a live test.
- The production release record does not confirm an installation or binding. Keep verification disabled until the owner confirms the setup and approves any required changes. Never copy development credentials.
- Self-hosted operators authorize the installation and configure `GITHUB_PILOT_BINDING` and `GITHUB_PILOT_PRIVATE_KEY`. No receiver is necessary.

Get separate owner approval for each hosted action in each environment. This includes App creation, installation, grant changes and acceptance, repository selection, keys, secrets, binding and connection changes, migrations, database grants, deployment, rollback and live test writes. Changes to webhooks, workers, hosted CLI access, token scope, Team access or existing security limits also require separate approval.
