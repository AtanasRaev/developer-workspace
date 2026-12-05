---
name: workspace-timer
description: Guide a user through Developer Workspace timer status, start, pause, resume, stop, and exact retries with the local workspace CLI in an explicitly mapped Git worktree.
---

# Local Workspace timer

## Terminal handoff (Implemented)

Ask the user to run each command in their own local terminal, outside Codex and its tools. Have them open the Git worktree they intend to use. Give one command at a time. Ask them to use only one terminal for `workspace` commands in this worktree until the action or retry is complete. The CLI shows the server, workspace, and project before the hidden `Project token:` prompt. Ask the user to check all three against their intended local target before entering the token. If anything differs, ask them to press Ctrl+C.

The user enters the token only at that prompt. Never use a Codex terminal, tool input, chat, clipboard tool, command argument, environment variable, or file to receive or pass the token. Ask for the result in words, such as “the target matches and the mapped timer is running.” Do not ask for a transcript, screenshot, or credential. If the user cancels or cannot use their own terminal, stop the workflow. Hosted CLI access is deferred.

## Check the target and act (Implemented)

1. Start with `workspace status`. Wait for the user to confirm the target, timer state, and whether a saved request is pending. A status request alone needs no further command.
2. If the worktree has no mapping, stop. If the user wants setup, ask them to choose an existing workspace and project, and confirm the local HTTPS origin. Show the template `workspace setup --server <origin> --workspace <id> --project <id>`. The user fills in the origin and both UUIDs in their terminal. Never pick or create a target. After setup succeeds, start again with status.
3. If status shows a pending request, follow **Resolve a saved request** before any new mutation. Otherwise, give only the requested command when the state permits it.

| Command            | Required state                                  |
| ------------------ | ----------------------------------------------- |
| `workspace start`  | No unfinished timer                             |
| `workspace pause`  | The mapped project's timer is running           |
| `workspace resume` | The mapped project's timer is paused            |
| `workspace stop`   | The mapped project's timer is running or paused |

If another project has an unfinished timer, or the CLI cannot confirm the timer's project, stop before a new mutation. Do not select another project or stop its timer. Pause, resume, and stop require a timer control token for the mapped project. Before giving `workspace stop`, tell the user that it saves worked time as non-billable. Before entering the token for a new mutation, the user must check the displayed target again. If the CLI shows that it is retrying a saved request, ask the user to cancel and check status.

## Resolve a saved request (Implemented)

- After an uncertain response, use status to confirm the target and pending action. If status fails, leave the request pending. If the user wants to resolve it, give the same command in the same worktree only after status confirms that it is still pending. If the requested action differs, stop and ask whether to resolve the pending action first. Repeat the non-billable disclosure for a pending stop.
- Before entering the token for a retry, the user must see `Retrying the saved <action> request.` for the expected action. If this message is absent, ask them to cancel and check status. The message identifies the action only. If another terminal might have replaced the saved request, stop and do not retry an uncertain request. For the original saved request, the CLI uses its revision, request key, and payload even if the timer state changed. Keep the saved request and mapping intact. If the token expired or was revoked, the user can retry the same saved request with a valid token for the same project and action.
- If the CLI confirms a replay, report that it confirmed the original action and did not apply it again. A replay does not describe the current timer state.
- If the CLI reports a conflict and status no longer shows a pending request, report that the request was rejected. Check current status before considering any new action. Ask for a new user decision before issuing a mutation after a conflict.
