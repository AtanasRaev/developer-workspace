# v0.1 Personal workspace — Tasks in Projects

## Approved scope (Implemented, v0.1 second slice)

Open Tasks from a project. List the tasks, open a task, and create or edit a task. Each task belongs to one project. Require a title and an explicit choice of Feature or Bug. A task can have a plain-text description with line breaks. Support Low, Normal, and High priorities and To do, In progress, and Done statuses. Default to Normal and To do. A user can reopen a Done task.

Set a limit of 200 UTF-16 code units for the title and 4,000 Unicode code points for the description. Check the limits before trimming. Reject null characters and unpaired surrogates. An omitted description in an edit keeps its value. A null or blank description clears it. Apply the same rules in the browser and on the server.

Limit task write bodies to 65,536 bytes of UTF-8 JSON. An escaped code point can use 12 bytes. Thus an escaped description uses at most 48,000 bytes. An escaped title uses at most 1,200 bytes. The rest of the request fits within the remaining bytes. The existing limit of 4,096 bytes applies to other REST write routes.

List all statuses, newest first. Show the title, type, priority, and status in the list. Show the full description on the task page. Use the existing page size of 20 and maximum page size of 100. Scope the cursor to its project and workspace. An archived project keeps its tasks available for reading and prevents task writes.

Defer task deletion, task archive and restore, moves, assignments, labels, subtasks, search, filters, and boards. Defer time tracking, dashboard and calendar views, earnings, and manual PR and repository links. Task status has no effect on timers. Task attribution for future time entries is undecided. The full v0.1 milestone stays open.

## Data and access rules (Implemented, v0.1 second slice)

Add one Task table with stable UUIDv7 IDs, timestamps, and a task revision. Index the workspace and project list path. Use a composite foreign key for the project and workspace. Scope each creation key to its project and workspace. Do not edit applied migrations or change existing project or rate records.

Add nested REST collection routes for GET and POST and task routes for GET and PATCH. Update the shared contracts and OpenAPI. Require the actual Personal workspace owner to have OWNER membership. Use the authorized workspace ID for each project, task, and cursor query. Use the existing session, exact Origin check, error response, request ID, and log rules.

## Retries and concurrent edits (Implemented, v0.1 second slice)

Keep the creation key while the create form is open. If a response is lost, retry with the same key. A repeat key returns `409 CONFLICT` and creates no second task. After a reload or navigation away, check the list before you create the task again.

Send the last task revision with each edit. A stale revision returns `409 CONFLICT`. Show the conflict and let the user reload the task. Do not overwrite another edit. Saving the same values at the current revision leaves the revision unchanged.

Lock the scoped parent project in the same transaction as the task write. Use a parameterized row lock that conflicts with the archive update. If the archive commits first, the write returns `409 CONFLICT`. If the task write commits first, the archive preserves the saved task. Task writes do not change project revisions or rate history.

## Acceptance criteria (Implemented, v0.1 second slice)

1. Apply the migrations to the guarded test database from an empty schema and from the deployed Projects schema. Keep the v0.0.7 upgrade regression. Use synthetic data for the account, Personal workspace, Owner membership, preferences, active and archived projects, and rate history. Compare the data after migration and check that the previous Projects build can still use the expanded schema.
2. Unit tests cover defaults, text normalization, Unicode code points, invalid Unicode, escaped JSON at the write limit, and the unchanged limit for other routes. Check cursor and API contracts.
3. Integration tests cover workspace, project, task, and cursor scope. Check sign-in, role, Origin, malformed input, retry keys, stale revisions, unchanged edits, competing edits, and both archive race orders. Verify that failed writes leave data unchanged.
4. Browser tests cover the task flow, Done and reopen, multiline and HTML-like text, a lost create response, conflict and reload, archived read-only access, keyboard use, and the layout at 320 px. Check the existing Content Security Policy and project rate displays.
5. Run the frozen install, lint, typecheck, format check, unit tests, migration guard, and a production build without secrets. Run integration and browser tests in sequence with synthetic data in the guarded test database only. Obtain an independent review of the exact final commit. Before a merge, the owner checks the Verify job for that commit.
