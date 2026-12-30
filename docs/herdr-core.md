# herdr-core connector (Implemented, AI Agents stage C)

Use the CLI to monitor agents that report a state to herdr-core on this computer. The local check sends nothing. The upload command needs a separate login. The [Herdr 0.9.5 connector](v0.7-herdr.md) remains the default.

## Setup (Implemented)

Use Linux with Node 24, pnpm, Linux Secret Service, `secret-tool`, `flock` and access to `/proc`. Start herdr-core first. The examples use the CLI from the repository root.

1. Install the dependencies.

   ```sh
   pnpm install --frozen-lockfile
   ```

2. Check the local readings.

   ```sh
   node apps/cli/src/workspace.ts herdr check --provider herdr-core
   ```

3. In your Personal workspace, open **AI agents**. Select **Devices**. You can enter a device name. Read the consent statement. Select **Enroll device**. Copy the device ID and the credential.
4. Replace `<https-origin>` and `<id>` with your server origin and device ID. Check both values in the login prompt. For the first login, enter the credential at the hidden prompt. For a saved login, type `AGREE` to confirm legacy mode. See [durable mode](#durable-sessions-implemented-b2-part-2) to keep links across streams.

   ```sh
   node apps/cli/src/workspace.ts herdr login --provider herdr-core --server <https-origin> --device <id>
   ```

5. Start collection. Open **AI agents** > **Live** to see the readings.

   ```sh
   node apps/cli/src/workspace.ts herdr run --provider herdr-core --server <https-origin> --device <id> --state "$HOME/.devaxis-core"
   ```

The check and the run use the same default socket. To select a different socket, add `--endpoint <absolute-socket-path>` to both commands. The connector refuses `--scope` and `--hooks` for herdr-core. Only one connector can use an endpoint at a time. Use a separate private state directory and device enrollment for each active run. If another run replaces the approval in this directory, the first run reports the loss and exits with code 1. The CLI creates the state directory if necessary. Keep the directory outside the worktree. The first approval requires a file system that supports directory locks.

## Local project rules (Implemented, C)

Use [durable mode](#durable-sessions-implemented-b2-part-2) for herdr-core. Use the same private state directory for the commands below and for collection. The commands make no request to the Devaxis server. Existing enrollments stay valid. A rule needs its own approval. You do not need to log in again to add a rule to a durable enrollment.

1. List the rules and current tabs and agent folders. Add `--endpoint <absolute-socket-path>` for a different socket. If herdr-core does not answer, the command shows only the saved rules.

   ```sh
   node apps/cli/src/workspace.ts herdr map list --state "$HOME/.devaxis-core"
   ```

2. Find the UUID of an open project in your Personal workspace. Replace `<uuid>` with that ID. Select one command below. For a tab, use the exact space and tab names, including the spaces around `/`. For a folder, use an existing absolute path.

   ```sh
   node apps/cli/src/workspace.ts herdr map add --state "$HOME/.devaxis-core" --tab "example / tools" --project <uuid>
   node apps/cli/src/workspace.ts herdr map add --state "$HOME/.devaxis-core" --folder "$HOME/example" --project <uuid>
   ```

3. Check the rule and project ID. Type `yes` in the terminal to save the rule.
4. Run `map list` again. Check the rule numbers next to each tab and folder. Start a new agent run. Check **Herdr monitoring** for an **Automatic** link.
5. To remove a rule, use its current number. This example removes rule 1.

   ```sh
   node apps/cli/src/workspace.ts herdr map remove --state "$HOME/.devaxis-core" 1
   ```

The connector reads `project-map.json` in the private state directory with each supported durable inventory. The file can hold 128 rules. Each tab name or folder path can have up to 1,024 UTF-8 bytes. The command saves the real folder path. The local list shows escaped control characters. Keep this output private. If the file is missing, damaged or unsafe, the connector gives one local message. Monitoring continues without proposals.

A tab rule uses `labels.where`, including on a terminal that an agent starts. A folder rule includes all folders below it. The connector checks agent paths of up to 4,096 UTF-8 bytes. It uses `foreground.cwd` when available. Otherwise it uses the start folder `cwd`. It compares path components in memory. Different tabs can use the same folder. If no rule matches or the matching rules specify different projects, the connector omits the proposal.

Changes apply to new runs without a connector restart. They do not start a new stream or change existing links. Only the project ID from the rules can enter the first baseline for a new run. The server must [support proposals](api.md#agent-session-links-implemented-c-server). If the baseline exceeds 96 KiB, the connector removes all proposals before it saves the request. A retry uses the exact saved request, even after a rule change. To correct a link, use the [manual link controls](v0.7-herdr.md#agent-session-links-implemented-c-server).

## User service (Implemented, A3)

Use this option on Linux with a systemd user manager and `busctl`. Only herdr-core supports the service. Use the same user account for the manager, keyring and socket. Run the commands from the repository root. Do not use root or `sudo`.

### Install (Implemented)

1. Use a separate checkout or worktree at a fixed, reviewed commit. The service runs the code in that directory at each start.
2. Complete steps 1 to 4 of [Setup](#setup-implemented). Keep herdr-core open. Stop any terminal run on the same socket.
3. Choose a private state directory outside the checkout. Use this directory only for this service.
4. Run this command in a terminal. Add `--endpoint <absolute-socket-path>` to select another socket.

   ```sh
   node apps/cli/src/workspace.ts herdr service install --provider herdr-core --server <https-origin> --device <id> --state "$HOME/.devaxis-core-service"
   ```

5. Check the server and device. Read the consent statement. Type `yes` to install or replace the service. Replacement discards all edits to the managed file. Each installation requires consent. No option skips this step.
6. Check the status. A successful start only confirms that systemd started Node. Check **Herdr monitoring** for accepted readings.

The CLI writes `devws-herdr-core.service` in `$XDG_CONFIG_HOME/systemd/user`. The default directory is `~/.config/systemd/user`. The manager must use the same directory. Each link in the configuration path must belong to you or to root. Each link must point to an existing directory. The CLI checks all links and directories in the path. The unit file itself must be a regular file with one link and mode 0600. The CLI loads, enables and starts one service for one device. The unit refers to the current Node and CLI by absolute path. Spaces are permitted. For these two paths, avoid quotes, backslashes, dollar signs, percent signs and semicolons. Do not use line breaks in paths.

The CLI accepts global drop-ins in `service.d`. These files set policy for all services. Check this policy on your computer. The CLI refuses to install or start a service with drop-ins for its name or a prefix of its name. These files can change this connector alone.

The service starts at each login that starts your user manager. The CLI does not enable lingering. Other sessions, a logout delay or existing linger settings can keep the manager and the service running after logout. Use `stop` to stop collection immediately.

### Status, stop, start and remove (Implemented)

```sh
node apps/cli/src/workspace.ts herdr service status
node apps/cli/src/workspace.ts herdr service stop
node apps/cli/src/workspace.ts herdr service start
node apps/cli/src/workspace.ts herdr service remove
```

- `status` gives exit code 0 for a successful check, including a stopped or absent service. It gives 1 if it cannot complete the check. It shows the unit state even if the CLI cannot read the file. A recognized file also supplies the server and device. **Stopping** means that the process can still run. **Stopped** takes precedence over an old exit code. **Waiting** gives the reason and the time to the next attempt. **Ended** gives the reason for the failure.
- `stop` asks the manager to stop the fixed unit name, even if the file changed or is missing. During a run, SIGTERM cancels a keyring read or an upload. The connector clears its approval and queue as for Ctrl+C. It leaves the files of another run alone. A request can still reach the server. After a kill, the approval and queue can remain until the next start. During the wait for a restart, `stop` cancels the restart. No process runs to clear the files. An enabled service starts again at the next login that starts the manager.
- `start` starts the installed service now. The keyring must have the saved login.
- `remove` asks the manager to stop and disable the service before it checks the file. If the stop fails, the CLI checks the unit state. It can remove or replace a recognized file when the unit is inactive or failed. If the manager loaded a different file, the CLI shows both paths and keeps both files. Use the same `XDG_CONFIG_HOME` as the manager. The state directory, saved login and enrollment remain. Use [Stop and revoke](#stop-and-revoke-implemented) to remove the login and revoke the device.

If the CLI is unavailable, stop and disable the unit directly.

```sh
systemctl --user disable --now devws-herdr-core.service
```

To see the last 30 journal entries, run this command.

```sh
journalctl --user -u devws-herdr-core -n 30
```

### Recovery and limits (Implemented)

The [systemd restart rule](https://man7.org/linux/man-pages/man5/systemd.service.5.html) sets a one-minute wait after failures. The unit disables the [start limit](https://man7.org/linux/man-pages/man5/systemd.unit.5.html). A stop command or exit code 0 ends collection without a restart. Correct a permanent problem before you use `start` or install again.

| Service exit                 | Automatic retry | Reason and action                                                                                                                 |
| ---------------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 75                           | Yes             | Check the session bus, `busctl`, keyring and saved login. Unlock the keyring or use `herdr login` if necessary.                   |
| 76                           | Yes             | The socket is missing. Start herdr-core.                                                                                          |
| 77                           | Yes             | Another connector has the endpoint lock. A terminal run reports the conflict and exits with 1.                                    |
| 78                           | Yes             | Check free space, local files, permissions, locks and the journal connection. An unexpected error also gives 78.                  |
| 79                           | Yes             | The server or a protection before it refused the request (HTTP 403). Check server access if this continues.                       |
| Crash, kill or other failure | Yes             | Check the journal if the problem continues.                                                                                       |
| 64                           | No              | Check the service settings.                                                                                                       |
| 65                           | No              | Check the protocol generation, data and limit of 256 proven agents.                                                               |
| 66                           | No              | The server refused the credential (HTTP 401). Check enrollment and login.                                                         |
| 67                           | No              | The run lost its approval. Check for another run in the same state directory.                                                     |
| 68                           | No              | The saved credential is invalid. Log in again.                                                                                    |
| 69                           | No              | Session fault. Check the journal and `herdr status`. Check the limits. For a lost key or map, revoke the device and enroll again. |
| 1 or 203                     | No              | Node or the CLI could not start correctly. Check the files. Install again from the new location.                                  |

Before each unattended lookup, [`busctl`](https://man7.org/linux/man-pages/man1/busctl.1.html) checks the saved login with [`SearchItems`](https://specifications.freedesktop.org/secret-service/latest/org.freedesktop.Secret.Service.html). The bus can start Secret Service. If one or more matches are unlocked, the service uses `secret-tool lookup`. Other matches can stay locked. If all matches are locked, the service sends their object paths to `Unlock`. A keyring without a password can unlock at once. The service reads the login only if the reply confirms an unlocked match without a prompt. It never calls `Prompt`.

With KeePassXC, open the database first or turn off `UnlockBeforeSearch` to prevent a prompt at each search.

The search, unlock and lookup share one ten-second limit. Each list can contain up to eight paths. If a prompt is necessary, the login is missing or the reply is invalid, the service ends with code 75. At boot, the user manager can start before the graphical session. The service retries until the bus, keyring and login are available. A lock between the check and the lookup can still cause a prompt. The manager can record each restart in the journal.

A network failure does not end the service. The connector retries delivery with the existing delay and queue limits. A lost socket during collection uses the [connection retry limits](#limits-and-gaps-implemented). Neither failure needs a new login.

A new process starts with a fresh baseline after login or a computer restart. After suspend, a difference of more than one second between wall time and elapsed time interrupts delivery. The next complete list supplies a new baseline. A very short suspend can be indistinguishable from normal operation. A previous queue does not supply current states. The server cannot detect a local stop immediately. On refresh, **Online** and **Current stream** can remain for 90 seconds after the last accepted heartbeat. After expiry the monitor shows **Offline**, **Stale observations** and **Last observed**. A new baseline replaces the states. A new heartbeat confirms freshness.

The CLI writes and synchronizes a temporary file before it stops the previous service. If installation fails, check `status`. A write failure leaves the previous service unchanged. A later failure can leave a complete file with collection stopped. Repeat `install` or use `remove`. If the last reload fails after removal, run `systemctl --user daemon-reload`. Check the status again. If the CLI refuses deletion, inspect the file and its directory before you delete the file yourself.

### Update (Implemented)

To change the mode, follow the [update and rollback procedure](v0.7-herdr.md#update-the-connector-implemented). It includes the full Node path and the keyring confirmation. To keep the current mode, use these steps.

1. Stop the service.
2. Run `git fetch` in the service checkout.
3. Select the reviewed commit with `git switch --detach <commit>`.
4. Run `pnpm install --frozen-lockfile`.
5. Start herdr-core.
6. Run the install command again with the same device and state directory. Do this also if Node or the checkout moved. The CLI accepts the original unit format and format 1.
7. Check the service status and the first new baseline.

## Stop and revoke (Implemented)

For a terminal run, press Ctrl+C to stop the connector and clear the local queue. A normal stop gives exit code 0, even if the CLI cannot read the approval. If the output pipe closes, the next write stops collection and clears the queue. A request in progress can still reach the server. Select **Revoke device** and **Confirm revoke device** on **AI agents** > **Devices** to prevent new uploads. Remove the saved login with this command.

```sh
node apps/cli/src/workspace.ts herdr logout --provider herdr-core --server <https-origin> --device <id>
```

Logout removes only the keyring entry for this provider, origin and device. It does not stop a running connector. Revocation keeps the saved history. For a terminal run, HTTP 401 or 403 stops uploads. Local collection can continue. Check the enrollment and credential before the next run.

## Server intake (Implemented, A2 part 1)

The server accepts version 1 readings from `herdr` and `herdr-core` for enrolled Personal devices. The [intake contract](v0.7-herdr.md#outbound-fields-implemented-part-v07) uses a random agent session ID. The connector excludes the raw slot, terminal address, core ID, process ID and state change time. The observation time is the time of the reading.

The monitor returns the provider with each current reading and each observation in recent history. Both providers use the same coverage, attention, activity and link rules. The Personal export includes device records. The workspace export includes links. Neither export includes the readings.

## Connector uploads (Implemented, A2 part 2)

In legacy mode each reading contains `herdr-core`, a random session ID, a random observation ID, the agent type, the state, the observation time and the order. The submission adds the version, random submission and stream IDs, send time, sequence, kind and a gap flag for a baseline. The device credential goes in the authorization header. The connector drops titles, folders and names in memory. The socket path stays in the local approval.

The raw slot, session label, process proof, time of the last state change and counts of omitted terminals stay local. The connector sorts each set of readings by random session ID before it assigns the order. The connector assigns the observation time when it records a reading. The same [clock and ordering rules](v0.7-herdr.md#device-clock-discontinuities-during-continuous-coverage-implemented) apply to both providers.

## Check command (Implemented)

```sh
node apps/cli/src/workspace.ts herdr check --provider herdr-core [--endpoint <socket>] [--watch <seconds>] [--json]
```

- The default socket is `$XDG_RUNTIME_DIR/herdr-core/default.sock`. The CLI does not look in other places. It does not start herdr-core.
- Without `--watch`, the command prints one snapshot and ends.
- With `--watch`, the command prints a snapshot and then the changes. The value is a whole number of seconds, 600 or less. The command ends at this limit or after Ctrl+C. If the output is closed, it ends at the next change.
- `--json` prints one JSON object on each line. It has the same fields as the text.

The first line says that nothing is sent. Each reading line has a slot, a session, the agent type, the state and the time of the last state change:

```text
slot 1, session 1: claude, working, since 2026-01-02T03:04:05.678Z
slot 2, session not proven: unknown, idle, since 2026-01-02T03:04:05.678Z
Terminals left out: 3 never reported a status, 1 without a current status, 2 finished, 0 on other machines.
```

The slot and session numbers are labels for one run. A random key sets their order, so they do not show the terminal address.

## Read-only limit (Implemented)

herdr-core has no read-only access. Each program that can use its socket can also run commands and control terminals. **The read-only limit is in the CLI code, not in herdr-core.** One function makes all requests (`encodeCoreRequest` in `apps/cli/src/herdr-core-contract.ts`). It permits only these methods, always without parameters:

| Method             | Use                                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `hello`            | Read the protocol generation and the core ID                                                                         |
| `terminal.list`    | Read the list. herdr-core also asks connected machines and can remove finished terminals after their retention time. |
| `events.subscribe` | Learn that something changed (on its own connection, watch or run)                                                   |

The CLI itself changes no terminal. An event never supplies a state. A local exit ends continuity for that terminal. The connector reads the list for current states.

## Agents, fields and states (Implemented)

The check shows each live terminal on this machine with a root status. A legacy run also requires process proof. The CLI counts the other terminals. The address of a terminal on another machine contains `/`. The number of finished terminals comes from herdr-core and can include other machines.

| Data                                                                                                                                                      | Treatment                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `status.app`                                                                                                                                              | Shown as a type from a fixed list                                                                                            |
| `status.state`                                                                                                                                            | Shown as a state from a fixed list                                                                                           |
| `status_ms`                                                                                                                                               | Shown as a UTC time                                                                                                          |
| Core ID, address, process ID                                                                                                                              | Read for the local slot and session keys. Not shown                                                                          |
| `generation`, terminal `state`, `reported`, `hidden_finished`, event type                                                                                 | Checked or counted                                                                                                           |
| Foreground process name and arguments                                                                                                                     | Checked in memory. Only the proof level and an allowed program or client name enter the process hash with the other evidence |
| `labels.where`, `foreground.cwd`, `cwd`                                                                                                                   | Used locally for [project rules](#local-project-rules-implemented-c). Only `map list` shows the current values               |
| Titles, messages, other arguments, other names and labels, identity, records, `status.kind`, progress, turn, host name, core name, machines, all new data | Dropped directly after parsing. Not in the output, errors, logs or files                                                     |

A [local address](https://github.com/herdrdev/herdr-core/blob/v0.1.23/crates/herdr-core/src/terminals.rs#L170-L209) starts with `t` and a digit from 1 to 9. Each subsequent symbol is a digit or a lowercase consonant other than `l`. For example, `t1b` follows `t19`, and `t20` follows `t1z`. The maximum value of the 32-bit counter gives `t6kf3jk5`.

The agent types are `claude` (also `claude-code`), `codex`, `opencode` and `pi`. `status.app` is optional in the API. A status without a known app name gives `unknown`. The CLI does not use the process name instead.

| herdr-core state | Meaning in the API                           | Devaxis state |
| ---------------- | -------------------------------------------- | ------------- |
| `idle`           | The program reports that it is idle          | `idle`        |
| `working`        | The program reports that it works            | `working`     |
| `blocked`        | It waits for a permission, answer or sign-in | `blocked`     |
| `done`           | The program reports that it is done          | `done`        |
| `error`          | The program reports an error                 | `unknown`     |
| No status        | It never reported, or it cleared its status  | Left out      |
| Another word     | Not in protocol generation 1                 | Reading stops |

Devaxis has no error state yet, and an error is not `idle` or `done`. The CLI does not count finished turns or errors. The server counts [finished turns](v0.7-herdr.md#recent-observed-activity-and-attention-implemented-v07-slice-5) from marks that the database trigger saves on receipts.

The CLI checks the type of each field that it uses. Another protocol generation, an unknown state word or an unusable shape stops the reading with a fixed message. New unknown fields are ignored.

## Slots and sessions (Implemented)

- **Slot**: the place. It is an HMAC of the core ID and the terminal address, for example `t7` or `t1b`.
- **Session**: one run of one agent program. Its local process proof is an HMAC of the slot, the reported app, the foreground process ID and the start time of this process from `/proc`. A different proof gives a new session only when the process can use the report.
- If there is no foreground process or no start time, the session is "not proven". There is no start time on a system without `/proc`.
- In legacy mode the random key and the table that maps each proof to a random session ID stay in memory. A gap or a herdr-core restart keeps the ID if the proof stays the same. A new connector run assigns new IDs.

Both commands exclude interactive shells from process proof, including a second shell. The rule covers the startup options below. A separate value for another option can look like a script.

The CLI excludes more interactive shells than [herdr-core 0.1.23](https://github.com/herdrdev/herdr-core/blob/v0.1.23/crates/herdr-core/src/foreground.rs#L147-L195). It skips the values of [Bash](https://man7.org/linux/man-pages/man1/bash.1.html) `--rcfile` and `--init-file` and [fish](https://fishshell.com/docs/current/cmds/fish.html) `-C` and `--init-command`, including `--init-command=value`. For fish, only `h`, `P`, `i`, `l`, `N`, `n` and `v` can precede `C` in the same group of flags. The option search ends at `--`. In Bash and [Zsh](https://zsh.sourceforge.io/Doc/Release/Options.html), `-C` takes no value. For the check and legacy mode, a script or a `-c` command still supplies process proof. In durable mode a shell has level c.

The report belongs to one process for that slot and app. The owner always updates the saved `status_ms`. Another process needs a later time. A different time is sufficient if the saved time is in the future. This also applies to the first list after the connector detects a backward clock change. [herdr-core sets this time when the root state changes](https://github.com/herdrdev/herdr-core/blob/v0.1.23/crates/herdr-core/src/status.rs#L82-L127). A repeated state, a change to the message or app alone, or a child report does not advance it. If the old status remains, a new agent with the same app and state can stay absent until the state changes or the program clears the status and reports again.

The check shows `session not proven` without proof. In legacy mode the connector omits an agent without proof. It tries two more lists at the normal one-second interval, even without events. If proof is still absent, it waits for an event or the regular refresh. It sends only a current reading with proof. It never gives a temporary ID to a slot. A short run can end before proof arrives.

A change to the set of agents starts a new stream with a complete baseline. The next baseline removes an agent when the terminal ends, the status clears or a legacy run loses process proof. The connector does not wait for proof retries before it sends the smaller set. After Ctrl+Z and a return to the foreground, the agent can stay absent until it reports again. In legacy mode, links belong to the previous stream.

### Session limits (Implemented)

- `/new` in the same process stays the same session.
- In legacy mode, the connector omits the agent if an editor takes the foreground without a new report. The original process keeps its ID when it returns.
- If another process group is in the foreground when the agent reports, that group can get the report. The agent can stay absent until its next state change.
- If the CLI first reads the last report after the agent ends, the next editor or server can get that report. This can occur during a run.
- The process ID identifies the leader of the foreground process group. A script, `docker exec`, `ssh` or a terminal multiplexer can keep this role after an agent ends or restarts. A killed agent can remain `working` while the leader and status stay the same. In legacy mode a replacement can keep the old ID.
- A new check or legacy run has no record of previous processes. If an agent ended before the first proof, an editor or server can already be in the foreground with the old status. The CLI cannot detect that exit. This limit also applies to a new check.

### Durable sessions (Implemented, B2 part 2)

With [local approval and server support](v0.7-herdr.md#durable-connector-mode-implemented-b2-part-2), each reading also contains the keyed slot hash. A baseline can report confirmed ends. The connector keeps its key and accepted session map in the private state directory. A matching boot identity and complete process proof can preserve the run and its links across restarts. A reboot requires a new run ID.

If the process start time is missing, the connector reserves each new report for the visible program and process ID. When the start time becomes available, matching proof keeps the same session ID. If no program is visible, the connector keeps the existing owner or reservation and updates the report time. If neither exists, it waits for a new report.

The connector can use an agent process or an attached container client as proof. The program name must match the reported agent. For Node.js and Bun the script name must match. Only attached `exec` commands that start the agent directly qualify for Docker, Docker Compose, Podman and nerdctl. Every container `run` has level c. A replacement inside the same command can go undetected.

For a shell, a detached command or unknown options, only continuous observation can keep a run ID. A change of the visible program requires a fresh report. The connector compares unknown program names only in memory. After a restart, an unknown program needs a new report. A changing foreground title can look like repeated program replacements even when the arguments stay the same.

At all three levels, each place has two retries for missing evidence or an old report. During continuous coverage, the connector keeps the last acknowledged status for these retries. A gap clears that status. The latest report owner and time stay separate from the pending request. A confirmed exit takes priority over a missing foreground. It processes all other places on each list. After two unsuccessful retries it omits the place and keeps the accepted run open. See [the results for each reading](v0.7-herdr.md#reading-one-terminal-place-implemented).

At level c, a replacement inside the same shell can go undetected. A gap or a connector restart starts a new session. See the [three levels of proof](v0.7-herdr.md#durable-connector-mode-implemented-b2-part-2).

## Socket rule (Implemented)

herdr-core makes a socket with mode 0755 in a private folder. For this provider, the CLI accepts each socket mode if these conditions are true:

- The socket and its folder belong to the current user.
- The folder is a real directory without access for group and others.
- Each parent folder belongs to root or the current user, and other users cannot change it. A root-owned folder with the sticky bit, such as `/tmp`, is permitted.
- No part of the path is a symbolic link.

The CLI does the check before each connection. Node.js has no function for the user of the connected process, so the CLI cannot check it without a native module. The private folder is the protection.

## Limits and gaps (Implemented)

| Limit                               | Value                                  |
| ----------------------------------- | -------------------------------------- |
| Time for a connection or an answer  | 5 seconds                              |
| Time without an event or heartbeat  | 45 seconds (a heartbeat comes each 15) |
| Size of one message                 | 4 MiB without the newline              |
| Terminals in one list               | 512, with other machines               |
| List requests during a watch or run | One each second                        |
| Event queue                         | None. Many events are one new reading  |

The CLI collects the parts of each line in one buffer. The buffer grows to a maximum of 4 MiB. Title, label, size and document events do not start a reading.

If events are missed, a connection ends or an answer is late during a watch, the command prints a gap. Then it prints a new snapshot. After a lost connection, the CLI waits 1 second before it tries again. The wait doubles after each failure to a maximum of 8 seconds. A successful reading resets the wait to 1 second. herdr-core can also report missed events when another machine connects again. The check ends with an error if its first connection fails.

The run refreshes the list after 30 seconds without an event. It also reads the list for a baseline retry. All list requests use the same rate limit. A slow reply, missed events or a lost connection interrupt delivery. The next baseline has a gap flag. An unusable answer or more than 256 agents in a submission stops the run with an error.

Both providers use the [same queue and delivery rules](v0.7-herdr.md#personal-device-enrollment-and-outbound-intake-implemented-v07-slice-3). The queue holds at most 1,024 records and 256 KiB. The connector discards readings aged 24 hours or more at the next queue check. A restart with a saved queue sends a fresh baseline with a gap. It does not replay old readings as current states.

## Tests and live check (Implemented part)

The tests use a synthetic server in a private temporary folder. They never connect to a real herdr-core. Run them with `pnpm --filter @devws/cli exec node --test src/herdr-core.test.ts src/herdr-core-check.test.ts src/herdr-core-connector.test.ts src/credential-store.test.ts src/herdr-service.test.ts src/herdr-service-guards.test.ts`. Service tests use a fake user manager, session bus, keyring, socket and intake. They check a stop after helper exit while its output pipe is still open. They use private home, configuration and runtime directories. The shapes follow the public [API description and event format](https://github.com/herdrdev/herdr-core/tree/v0.1.23/schema) of version 0.1.23.

Gate 1 passed on 2026-12-26 with herdr-core 0.1.23. The readings matched the agents and their state changes, restarts produced gaps, and no test title or message appeared in the output. The check used a stand-in program for the error state and did not cover a second machine.

## Gate 2 (Planned, owner)

Enroll the device on the development server. Compare the reported states for one day. Check the requests, queue and logs for excluded fields. Resolve any incorrect state or disclosure before the next phase.
