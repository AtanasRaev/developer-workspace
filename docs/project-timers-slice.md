# v0.1 Personal workspace — Project timers

## Approved scope (Implemented, v0.1 fourth slice)

Start, pause, resume, and stop a timer for a project. The Personal workspace owner can have one unfinished timer. A paused timer is unfinished. Stop the timer before you start another timer or archive its project.

Keep the timer in the database. Closing the browser, signing out, or restarting the server does not pause it. Show its project and state on the project Time pages. After a reload, show the saved state. Keep completed intervals in the existing Time list and correction flow. Defer task attribution, billing, dashboards, calendar views, idle detection, and background jobs.

## State and storage (Implemented, v0.1 fourth slice)

Use one timer state row per workspace. Before the first start, the workspace has no timer row and the API returns revision zero. Keep the revision after a stop. A project ID marks an unfinished timer. A running start instant marks a running timer. An unfinished timer without that instant is paused. The row stores the last transition instant during an unfinished timer. Each positive interval closed by a pause has a separate row under that workspace. The tables use workspace keys, scoped foreign keys, and checks for valid state and whole-second intervals.

Read the database clock after the write locks. Truncate it to a whole second. Use half-open intervals. Reject a transition if this instant is before the last transition of an unfinished timer. A pause closes the running interval if it has positive duration. A resume opens a new interval. A stop from either state saves the positive intervals as separate TimeEntry rows. Clear the timer and its saved intervals in the same transaction. A stop with zero seconds clears the timer without a TimeEntry. A failure rolls back the full operation.

## Writes and overlap checks (Implemented, v0.1 fourth slice)

Use a Read Committed transaction. Lock the authorized workspace, then the scoped project. Take a shared project lock for time and timer writes. The new archive flow takes the workspace lock before it updates the project. Project rename, rate, and task writers keep their project locks and do not request the workspace lock.

Under the workspace lock, start and resume check for completed entries with end instants after the proposed start. The open interval has no end for conflict checks. Manual creation and correction check closed timer intervals and the open interval in all projects of the workspace. A paused gap and adjacent intervals remain available. On stop, clear the timer reservation inside the transaction before you insert its TimeEntry rows. Other writers cannot enter the workspace until the transaction ends.

The database guards check TimeEntry writes against timer reservations and block an archive when that project has an unfinished timer. The previous manual writer already locks the workspace before it updates TimeEntry. The legacy archive guard uses a volatile function and reads the timer after PostgreSQL locks the project row. It does not lock the workspace. Install the guards in one transaction. Take locks on the existing tables in workspace, project, then time-entry order. The migration keeps all prior records. The previous build can operate on the expanded schema. It cannot manage unfinished timers and can return a generic server error when a guard rejects a write.

## API and browser (Implemented, v0.1 fourth slice)

Provide authenticated GET and PATCH on the workspace timer resource. Require the actual Personal workspace owner for both methods. GET uses one database snapshot to return the current revision, state, project when present, saved work in seconds, and a database time sample. If the time sample is before the start of the open interval, show zero elapsed seconds for that interval. PATCH accepts an action, the observed revision, a request key, and a project ID for start. It uses the existing origin, body size, response, and log rules.

Save a receipt for each successful request key with its action, input revision, and start project. Check the receipt before the revision. An exact replay returns the current snapshot and makes no write. Reuse of a key with different input, a stale revision, an illegal transition, overlap, an archived project, or a reversed database clock gives a conflict with a fixed detail code. A foreign project gives the existing not-found error. Failed requests do not save a receipt.

Show the current project, state, and elapsed work in Time. Use the elapsed value for display only. Disable an action while its request is pending. After an uncertain response, allow retry of the same request. After a conflict, show the reason and read the current state. Refresh the Time list after a successful stop. Use the existing time-zone and daylight-saving display for completed intervals.

## Optional task and description (Implemented, S2)

A browser start can set both details. A browser can replace them during a run or pause. Lock the workspace, project and newly selected task in that order. Check that the task is readable and active. A completed task is valid. Keep a previously selected archived task until the caller changes or clears it.

Use the current transition revision for replacements. Keep that revision unchanged so terminal controls continue to work. A retry of a start reads the current state. The stop transaction copies the latest details to one completed session and clears the timer. Its interval entries have no details. A later correction uses the session revision and preserves all prices and intervals. See the [API](api.md#work-session-details-implemented-s2) and [rollback procedure](database.md#work-session-details-implemented-s2).

## Completed sessions and Team timers (Implemented, S1)

A browser stop, terminal stop or member departure closes the timer in one transaction. After the server clears the reservation, it creates one session for positive work. It inserts each interval with that session ID. An exact retry returns the current timer. A zero-second stop creates no session or entry.

The [session API](api.md#completed-timer-sessions-implemented-s1) calculates work and pauses from the linked entries. Manual entries and entries from earlier versions have no link. Corrections keep the link. Entry deletion has no public route. If a database operator removes an entry, the next read uses the remaining intervals.

The Team timer reads the caller's closed intervals, running start and database time in one snapshot. The Team page keeps its current state display. Older pages read only the fields they use. Terminal clients use a separate response.

## Work history (Implemented, S3)

The [work history API](api.md#work-history-implemented-s3) groups linked entries by completed session. Send the search filters in the JSON body of a read-only POST request. Separate entries keep their own IDs. The server uses the saved intervals after corrections. The last interval end sets the position in the list. Only work inside the selected local dates contributes to the time and amount totals. Use the session detail route to read pauses and intervals.

## Acceptance criteria (Implemented, v0.1 fourth slice)

1. Check legal and illegal transitions, elapsed seconds, separate completed intervals, pause gaps, adjacent intervals, and zero-duration stop.
2. Check request replay, response loss, stale requests, simultaneous starts, concurrent transitions, and failed transactions.
3. Check authorization, workspace isolation, project archive conflicts, and manual creation and correction across projects and timer states.
4. Check reload, browser closure, sign-out, mobile layout, keyboard access, and time display across time zones and daylight-saving changes.
5. Apply all migrations to a fresh guarded test schema. Upgrade a guarded test schema with synthetic data from the Manual Time build. Check data preservation and run the previous build against the expanded schema.
6. Run the required local checks. Run integration and browser tests in sequence. Review the design before implementation. Review the exact final commit before handoff.
