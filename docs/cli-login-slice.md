# CLI login and saved credentials

## Linux keyring (Implemented, v0.2)

Use the same [explicit worktree mapping](terminal-start-slice.md) as the other CLI commands. Setup still asks for a timer token at the hidden prompt. Login uses the existing mapping. It does not choose or change a project.

Saved credentials require the system `/usr/bin/secret-tool` command, a Linux Secret Service provider, and a local session bus. Use an unlocked keyring. For example, on Debian, `libsecret-tools` provides the command. The package does not start or configure a keyring for you. If the keyring is not available, use the existing hidden prompt without `--saved`.

You can also create a token in **Account settings**. Open **Integrations**. Select **Create token**. Select the mapped Personal project and the permission. Select **Create token** again. Copy the token before you close the dialog. Continue at step 3.

1. In the browser, open **Settings** for the mapped project. Go to **Terminal tokens**.
2. Select **Create terminal token**, **Create timer control token**, or **Create task read token**.
3. In your own terminal, run the matching command from the mapped worktree.

   | Token            | Command                                |
   | ---------------- | -------------------------------------- |
   | Timer read/start | `workspace login --kind timer`         |
   | Timer control    | `workspace login --kind timer-control` |
   | Task read        | `workspace login --kind tasks`         |

4. Check the server, workspace, project, and permission shown in the terminal.
5. Enter the token at the hidden prompt.

Login checks the token with the existing timer status or task list route before it saves it. It makes no timer or task change. Run the same command with a valid replacement token to update the saved credential. A rejected token or cancellation at the prompt leaves the old credential in place. If the CLI cannot confirm a keyring write, that write can still have taken effect. Check your keyring before you try again.

The CLI stores one timer credential and one task read credential for each server origin, workspace, and project. A read/start token and a control token use the same timer slot. Worktrees with the same target use the same keyring slots. A different target uses different slots.

## Use and removal (Implemented, v0.2)

Add `--saved` at the end of a timer or task command to read the matching credential. For example, run `workspace status --saved` or `workspace tasks show <task-id> --saved`. A saved timer token must have control permission for pause, resume, or stop. Stop still saves worked time as non-billable. Commands without `--saved` still ask for a token at the hidden prompt. If a saved credential is missing or rejected, the CLI stops.

Run `workspace logout --kind timer` or `workspace logout --kind tasks` to remove the selected item from the accessible keyring. This command does not contact the server. If logout cannot confirm removal, unlock the keyring and try again. Other devices, copies, and locked collections can retain the token.

Remove unused credentials before you change a worktree mapping. You can also remove them in your keyring manager.

Use **Terminal tokens** in the browser to revoke the token and prevent new requests on all devices. The server checks its 30-day expiry and revocation as before. Login does not extend expiry. Remove an expired credential or replace it with a new token for the same project and permission.

The CLI passes the token to the keyring tool through a private pipe. It does not put the token in command arguments, environment variables, logs, the worktree, or local CLI state files. The keyring controls access to the saved token.

## Pending requests (Implemented, v0.2)

Login and logout do not change a saved timer request. Retry the original command with `--saved` and a valid saved token, or without `--saved` and a valid token at the hidden prompt. The CLI uses the original target, request key, revision, payload, and branch snapshot. It does not send a new mutation to replace an unconfirmed request.

## Limits (Implemented, v0.2)

The Linux keyring adapter does not provide saved credentials on macOS or Windows. Use the existing hidden prompt on those platforms. For the approved hosted development origin and hidden-prompt check, see [Hosted development access](terminal-start-slice.md#hosted-development-access-implemented). This slice does not change the server API, database schema, or token issuance and revocation rules.
