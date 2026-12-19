# v0.1 Personal workspace — Manual time entries and corrections

## Approved scope (Implemented, v0.1 third slice)

Open Time from a project. Create, list, open, and correct manual time entries. Each entry belongs to one project. Store start and end instants in UTC at whole-second precision. Show both instants in the Personal workspace owner's configured IANA time zone. The server calculates duration in whole seconds.

Allow midnight crossings and adjacent intervals. Each interval includes its start and excludes its end. Reject timestamps in the future, a duration of zero or less, and overlaps with entries in any project in the same Personal workspace. Keep entries in archived projects available for reading and include them in overlap checks. Reject writes to archived projects.

Reject a local time that does not exist during a daylight-saving transition. If a local time occurs twice, require the user to select its offset. Defer timers, task attribution, billing fields, earnings, totals, calendar views, and deletion. Keep v0.1 open.

## Design (Implemented, v0.1 third slice)

Add project-scoped REST collection routes for GET and POST, and entry routes for GET and PATCH. Accept UTC instants in `YYYY-MM-DDTHH:mm:ssZ` format. A creation request includes a creation key. A correction sends both instants and the last revision. A repeated key or stale revision returns `409 CONFLICT`. A correction with the current revision and the same instants leaves the revision unchanged. List entries by start time and ID in descending order. Scope the cursor to its project and workspace.

Add a TimeEntry table. Use a composite foreign key for the project and workspace. Index the project list and workspace overlap queries. Keep the start and end instants as the source for duration. Reject a future end against the database clock. Use an additive migration and keep the prior migration files intact.

Each write uses one Read Committed transaction. Lock the authorized workspace row, then lock the scoped project row in shared mode. Check the key or revision and query overlaps after the locks. This sequence serializes time writes across projects and coordinates them with project archive updates. Keep the same lock order if a later timer writes a completed interval to this table.

The form converts local times to UTC in the configured time zone. If a time occurs twice, show both offsets before submission. A correction starts with the offset for the saved instant. The API independently checks the exact instants and derives the duration.

## Acceptance criteria (Implemented, v0.1 third slice)

1. Check authentication, the actual Personal workspace owner and Owner role, exact Origin, workspace and project scope, foreign entry and cursor IDs, and malformed requests. Use the existing API errors and log rules.
2. Verify that duplicate creation keys do not add entries, stale corrections return a conflict, and unsuccessful corrections preserve the original entry. Test concurrent creates and corrections across projects and both orders of the archive and write race.
3. Check whole seconds, server-calculated duration, future boundaries, midnight crossings, adjacent intervals, overlaps, daylight-saving gaps, and repeated times with explicit offset selection.
4. Verify the browser flow in more than one time zone, including Europe/Sofia. Check keyboard access, mobile layout, validation messages, and the existing Content Security Policy.
5. Test a fresh migration and an upgrade from the deployed Tasks schema with a guarded database and synthetic data. Preserve accounts, workspaces, memberships, preferences, projects, rates, and tasks. Verify that the previous Tasks build works with the expanded schema.
6. Run the repository checks. Run integration and browser tests in sequence. Obtain an independent review of the exact final commit.
