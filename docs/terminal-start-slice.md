# Terminal timer start

## Scope (Implemented, v0.2 first slice)

Map one canonical Git worktree root to an explicit server origin, Personal workspace ID, and project ID. The CLI starts the same project timer as the web app. It does not choose a project or create one. Use the web app to pause, resume, or stop.

Issue a **Timer start** token in project **Settings** or in **Account settings** under **Integrations**. This token can read timer state and start a timer only for its project. Expire it after 30 days. Display the secret once and store only its digest. Require the current Personal workspace owner on each request. Preserve the cookie Origin checks. Reject mixed credentials. Use HTTPS with no redirects, with guarded loopback access for tests.

## Start snapshot contract (Implemented, v0.2 first slice)

The start payload can contain one strict `gitContext` object:

| State         | Fields                                |
| ------------- | ------------------------------------- |
| Named branch  | `{ state: "named", branch: string }`  |
| Detached HEAD | `{ state: "detached" }`               |
| Unborn branch | `{ state: "unborn", branch: string }` |

A branch name must contain 1 to 200 UTF-16 code units. Reject control characters, format characters, lone surrogates, line and paragraph separators, and names that are invalid Git branch refs. Preserve case and Unicode exactly. Reject unrecognized fields. Treat the name as untrusted text. Do not log it.

A terminal start requires this context. A web start omits it. Store the state and branch on the successful start receipt. An exact replay must match both fields. Stopping a timer keeps the receipt and its context. A checkout change cannot update a saved receipt. Time entries do not contain a copy.

Do not send local paths, remote URLs, repository data, or commit IDs. Git discovery uses only bounded local commands. Store the original request outside the repository before sending it. A retry uses the original revision, key, project, and context. A stale response does not cause a new start.

## Compatibility and acceptance (Implemented, v0.2 first slice)

Add nullable receipt fields and a token table. Check a fresh schema and an upgrade with existing timer data. Check that the previous application can use the expanded schema and does not change or remove saved context.

Test ownership, project scope, expiration, revocation, credential separation, request replay after response loss, parallel starts, and the snapshot after stop. Use temporary Git worktrees and synthetic credentials. Keep v0.1 daily-use acceptance open.

## Use and recovery (Implemented, v0.2 first slice)

1. Open an active Personal project in the browser. Select **Settings**.
2. Select **Create terminal token**.
3. In a terminal inside the Git worktree, run the setup command. Use the workspace and project IDs from the project page URL.
4. Paste the token into the hidden prompt. Keep the token visible in the browser until both commands finish.
5. Run the start command in that worktree. Enter the token at the prompt.

```sh
workspace setup --server <https-origin> --workspace <workspace-id> --project <project-id>
workspace start
```

For a local checkout, run `node` with the absolute path to `apps/cli/src/workspace.ts`
in place of `workspace`. Run the command from the worktree that you want to map or start.

A token is valid only for the selected project. Revoke a lost token in project **Settings**. Revocation prevents new requests. A request that already passed authentication can finish. You can list and revoke tokens on archived projects.

The CLI stores the mapping and an unresolved start request in the per-user configuration directory. It does not store the token. The next invocation can retry the same request after you enter a valid token for the same project. If the branch changes before the retry, the original branch stays in the request.

Turn off Node.js network and terminal diagnostics before you run the CLI. The CLI checks these settings before it asks for a token.

The migration can delay access to timer request receipts and writes to the referenced project and user tables while it holds locks. It does not backfill timer context. Old timer receipts remain valid with both fields empty.

If deployment fails after the migration, check which build the stable URL serves. Inspect the migration ledger and compare its checksum with the committed SQL. Keep the expanded schema, token records, and receipt context. Stop if the ledger or schema does not agree with the migration.

The previous application can use the expanded schema with its existing project and timer controls. It cannot issue or use terminal tokens. Active timers continue with their saved state. An application rollback keeps the token records and receipt context. Check the state and expiration of existing tokens before restoring a build that accepts them. Follow the [deployment procedure](deployment.md) to restore a verified build. Do not reverse the migration.

The [second slice](cli-timer-lifecycle-slice.md) adds terminal pause, resume, and stop. Later slices add [task reads](cli-tasks-slice.md), [Linux credential storage](cli-login-slice.md), and a [guided local Codex timer skill](../.agents/skills/workspace-timer/SKILL.md).

<a name="hosted-development-access-implemented"></a>

## Hosted development access (Implemented, v0.2)

Use `https://<vercel-app-hostname>` as the server origin. The owner approved [Vercel Standard Protection](https://vercel.com/docs/deployment-protection#standard-protection) for this development app. Vercel Authentication protects Preview deployments and generated deployment URLs. The app checks scoped bearer tokens on the stable URL. The CLI uses no Vercel credentials.

For the hosted check, open **Settings** in the active project you intend to map. Go to **Terminal tokens**. Select **Create terminal token** to issue a **Read and start** token. Run `workspace setup` with the stable origin and the workspace and project IDs from that page. Then run `workspace status` in the same worktree. Enter the token only at the hidden prompt in your own terminal. Verify the target before each entry. These commands do not change a timer. The local Linux acceptance already covered timer mutations.

The owner verified that hosted setup saved the expected project mapping and that status reported no unfinished timer. An unauthenticated workspace API request returned HTTP 401. The generated deployment URL showed Vercel Authentication. A separate Preview deployment check remains unverified.
