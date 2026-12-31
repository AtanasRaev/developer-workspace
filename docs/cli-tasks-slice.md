# CLI task reads (Implemented, v0.2)

<a name="commands-implemented"></a>

## Commands (Implemented, v0.2)

Use an explicitly mapped Git worktree. Run `workspace setup --server <origin> --workspace <id> --project <id>` if the worktree has no mapping. Setup still requires a timer token because it checks the target through the timer API.

- Run `workspace tasks` to list up to 20 tasks. The list includes each task's ID, title, type, priority, and status.
- Run `workspace tasks --cursor <cursor>` with the cursor from the list to read the next page.
- Run `workspace tasks show <task-id>` to read one task, including its description.

Before each request, check the displayed server, workspace, and project. Enter a task read token at the hidden prompt. The CLI keeps the token in memory for the request. Both commands use the saved mapping and leave pending timer requests unchanged. The CLI uses bounded responses and escapes terminal control characters in task text. It shows fixed errors instead of printing server error text.

## Permissions (Implemented, v0.2)

Issue a task read token in **Terminal tokens** under project **Settings**. Copy it when it first appears. The server stores its digest and sets expiry to 30 days. Revoke the token in the same section.

The token permits the two task GET routes for its project. The server checks current Personal workspace ownership and membership and the token's workspace and project before it reads a task or resolves a cursor. An existing task read token can read an archived project. Token issuance requires an active project. Task writes and timer actions require their existing credentials.

## Migration and rollback (Implemented, v0.2)

Migration `20261208120000_terminal_task_read` adds a purpose with the default `TIMER` to existing token records. It prohibits timer control for task read records. The migration does not add a data update or remove data.

Task read secrets use the `dwsq_` prefix. The previous build accepts only `dwst_` for timer tokens. Existing timer tokens continue to work after the migration, including when the previous build is in use. The previous build can list task read records as timer tokens and count them toward its existing limits, but it cannot accept the task read secret for a timer route.

Keep the expanded schema and token records during an application rollback. Task reads with bearer credentials are unavailable while the previous build serves requests. Restore the current application to resume use of unexpired, unrevoked task read tokens.

## Outside this slice (Planned)

Task writes remain outside this slice. For the approved development origin, see [Hosted development access](terminal-start-slice.md#hosted-development-access-implemented).
