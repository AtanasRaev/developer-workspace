# herdr-core adapter (Implemented locally, AI Agents phase A1)

The CLI can read agent states from herdr-core on the same computer. `workspace herdr check` prints the readings that a later version can send. **Nothing is sent to a server in this phase.** The command needs no login, device, credential store or network. It writes no files.

herdr-core is not Herdr 0.9.5. The [Herdr 0.9.5 connector](v0.7-herdr.md) stays the only connector that sends data. Its behavior, requests, socket rule and saved state did not change.

## Server intake (Implemented, A2 part 1)

The server accepts version 1 readings from `herdr` and `herdr-core` for enrolled Personal devices. The [intake contract](v0.7-herdr.md#outbound-fields-implemented-part-v07) uses a random agent session ID. It excludes the local slot, terminal address, core ID, process ID and state change time. The observation time is the time of the reading.

The monitor returns the provider with each current reading and each observation in recent history. Both providers use the same coverage, attention, activity and link rules. The Personal export includes device records. The workspace export includes links. Neither export includes the readings.

## Connector uploads (Planned, A2 part 2)

Deploy the server before enabling uploads from herdr-core. The connector must get a new agreement first. An earlier agreement covers Herdr only.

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
| `events.subscribe` | Learn that something changed (on its own connection, watch)                                                          |

The CLI itself changes no terminal. An event never supplies a state. It only starts a new reading of the list.

## Agents, fields and states (Implemented)

A terminal is an agent if it is on this machine, is live and has a current reported status. The other terminals are only counted. The address of a terminal on another machine contains `/`. The number of finished terminals comes from herdr-core and can include other machines.

| Data                                                                                                                                                              | Treatment                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `status.app`                                                                                                                                                      | Shown as a type from a fixed list                                        |
| `status.state`                                                                                                                                                    | Shown as a state from a fixed list                                       |
| `status_ms`                                                                                                                                                       | Shown as a UTC time                                                      |
| Core ID, address, process ID                                                                                                                                      | Read for the local slot and session keys. Not shown                      |
| `generation`, terminal `state`, `reported`, `hidden_finished`, event type                                                                                         | Checked or counted                                                       |
| Titles, messages, arguments, folders, names, labels, identity, records, `status.kind`, progress, turn, host name, core name, process name, machines, all new data | Dropped directly after parsing. Not in the output, errors, logs or files |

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

Devaxis has no error state yet, and an error is not `idle` or `done`. The CLI does not count finished turns or errors.

The CLI checks the type of each field that it uses. Another protocol generation, an unknown state word or an unusable shape stops the reading with a fixed message. New unknown fields are ignored.

## Slots and sessions (Implemented, local only)

- **Slot**: the place. It is an HMAC of the core ID and the terminal address, for example `t7` or `t1b`.
- **Session**: one run of one agent program. It is an HMAC of the slot, the reported app, the foreground process ID and the start time of this process from `/proc`. Another app, another process or a reused process ID gives a new session.
- If there is no foreground process or no start time, the session is "not proven". There is no start time on a system without `/proc`.
- The random key is in memory and ends with the command. A private key file and saved sessions are planned for phase B2.

### Session limits (Implemented)

- `/new` in the same process stays the same session.
- If an agent opens another program in the foreground, for example an editor, the session label changes until that program ends.
- The process ID identifies the leader of the foreground process group. A script, `docker exec`, `ssh` or a terminal multiplexer can stay in this role when the agent restarts. If the leader and app stay the same, the new agent keeps the old session label.

### Saved sessions (Planned for B2)

Before the CLI saves sessions, it must detect a new agent when the group leader and app stay the same. This problem is open.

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
| Readings of the list during a watch | One each second                        |
| Event queue                         | None. Many events are one new reading  |

The CLI collects the parts of each line in one buffer. The buffer grows to a maximum of 4 MiB. Title, label, size and document events do not start a reading.

If events are missed, a connection ends or an answer is late during a watch, the command prints a gap. Then it prints a new snapshot. After a lost connection, the CLI waits 1 second before it tries again. The wait doubles after each failure to a maximum of 8 seconds. A successful reading resets the wait to 1 second. herdr-core can also report missed events when another machine connects again. If the first connection fails, or if there is an unusable answer, the command ends with an error.

## Tests and live check (Implemented part)

The tests use a synthetic server in a private temporary folder. They never connect to a real herdr-core. Run them with `pnpm --filter @devws/cli exec node --test src/herdr-core.test.ts src/herdr-core-check.test.ts`. The shapes follow the public [API description and event format](https://github.com/herdrdev/herdr-core/tree/v0.1.23/schema) of version 0.1.23.

Gate 1 passed on 2026-12-26 with herdr-core 0.1.23. The readings matched the agents and their state changes, restarts produced gaps, and no test title or message appeared in the output. The check used a stand-in program for the error state and did not cover a second machine.
