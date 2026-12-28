# Download your data

## Personal export (Implemented, v0.8)

1. Sign in with an account that has a verified email address.
2. Select **Account settings**.
3. Open **Data and privacy**.
4. Select **Download personal export**.

For your current Personal workspace, `herdrHistoryDays.json` contains saved dates, time zones, device names, time limits and completion flags. `herdrHistorySessions.json` contains saved agent time by state, agent type, session identifiers, observation and event counts and the first and last times. Project and profile names come from the links and assignments at export time. Time after profile release has no profile name. The same page and size limits apply as for the other JSON files. The export excludes raw readings and unsaved dates.

The ZIP file contains your profile, preferences, session list, workspace memberships, time entries, timers, currently assigned tasks, CLI token details, and Herdr device details. Each record in `herdrDevices.json` includes the device name or `null`. For a device with durable sessions in your current Personal workspace, `storedSessions` gives the number of open and ended sessions. The field is absent if the count is zero or you no longer own the workspace. The account export excludes technical agent session records and submission receipts. The time entries include records from your Personal workspace and Team timer entries tied to your account. The CSV uses the project ID for Team entries from workspaces you have left. Team financial data is available in the workspace export.

In `preferences.json`, `appearance` gives the saved account setting (`SYSTEM`, `LIGHT` or `DARK`). The ZIP file excludes browser cookies.

In `memberships.json`, each current membership includes your `shareWorkStatus`, `shareWorkProject`, `shareOnlinePresence` and `shareLastActive` preferences. The workspace export excludes all four preferences. Both exports exclude `onlineUntil` and `lastActiveHour`.

## Work session details (Implemented, S2)

Your personal ZIP includes `taskId` and `description` for your timers in `personalTimers.json` and `teamTimers.json`. Read the details of sessions you recorded in `completedTimerSessions.json`.

After you leave a Team, you cannot use its session routes. Your personal ZIP still includes your own session description, task ID and project ID. It excludes the task title and project name. A task rename or a change of Team Owner does not give you more data.

Only the Team Owner can add a task or description to a Team time entry. If you have no billing rights in that Team, `timeEntries.json` omits `taskId`, `description` and `billable` for every Team entry. This includes old entries without a session and applies after you leave. The Billable cell in `timeEntries.csv` is empty. Your Personal entries and the Team Owner's own entries keep all three fields. For an entry linked to a session, the two detail fields are null when included.

The Owner's workspace ZIP includes the task ID and description on completed sessions and manual entries. The Admin's workspace ZIP excludes the two fields. Neither workspace ZIP includes running or paused timer details. The time CSV keeps its four summary columns.

## Feedback in the personal export (Implemented, v0.9 slice 2)

Open `feedback.json` for the submissions from your account. The file contains the feedback and user IDs, category, message, status, page path if supplied, app version if available, and timestamps. Admin notes stay in platform administration.

## Workspace export (Implemented, v0.8)

1. Sign in as an Owner or Admin with a verified email address.
2. Open **Account settings**.
3. Select **Data and privacy**.
4. Find your workspace under **Workspace export**. Select **Next workspace page** to see more workspaces.
5. Select **Download workspace export**.

You can also download the file from **Workspace settings** on the overview page.

The ZIP file contains projects and their budgets, tasks and assignments, time entries and saved rates, clients, invoices and invoice lines, payments and reversals, member names and roles, repository and pull request links, and your Herdr links in the workspace. Each Herdr link includes its saved agent type. For durable sessions the optional `durable` field is true. The field `streamId` identifies the first stream and `origin` gives `automatic` or `manual`. Durable links use the stored session type. Legacy links use the current reading when the server creates the link. Only a legacy link gets a null type if there is no current reading. Invoice lines use `invoiceId` to identify their invoice. The archive includes time entry and invoice CSV files.

Each row in `projects.json` includes the saved `color` and `icon`. A field with no saved value contains JSON `null`. The file omits calculated defaults. The ZIP keeps schema version 1. The personal export has no `projects.json` file.

In `invoices.json`, `dueDate` is a date in `YYYY-MM-DD` format or `null`. The last column of `invoices.csv` is **Due date**. It contains the same date or an empty field. The other columns keep their positions. The export excludes the calculated `overdue` flag.

In the Owner's `invoiceLines.json`, `text` contains the saved invoice line text or `null` for a line without text. The export does not look up a title or a name for this field. The Admin's ZIP excludes this field. The workspace ZIP has no invoice line CSV file.

## GitHub attachments (Implemented in the repository)

Only the Personal workspace Owner receives `githubAttachments.json` in the workspace ZIP. The manifest includes the count, also when the file is empty. Each active record includes the attachment, workspace, project and parent IDs, kind, repository ID and saved name, target and creation time. A branch record includes the initial verified tip SHA. Opening a branch through the [API](github-attachments.md) does not update that value. Issue numbers use decimal strings.

The file excludes removed records, receipts, actor IDs, GitHub account and node IDs, bindings and credentials. Saved text remains available after GitHub access ends. Removal cannot change a downloaded copy. Team and account ZIP files, PR files and CSV files stay unchanged. The archive uses schema version 1 and the same limits.

## File format and limits (Implemented, v0.8)

Open `manifest.json` for the file format version, export time in UTC, app version, and record counts. Each entity has its own JSON file. The archive can contain private information. Keep the file in a location that you trust.

Each ZIP file has a limit of 4 MB and 20,000 records. The app also limits the size of large fields in each record. If the export exceeds a limit, the app returns an error. For saved time entries, Owners can use the separate timesheet CSV download and choose a date range. If you reach the request limit, try again in the next minute.

## GitHub connection identity (Implemented, G1)

The personal ZIP includes `githubConnections.json` only if you have saved App connections. Each record contains the workspace and project IDs, your DevAxis ID, GitHub user ID and login, repository role and last successful check time. For a Team, the record also contains the ID of the person who confirmed sharing, the confirmation time and the text version. Only the connector can confirm sharing.

Workspace exports exclude these identity and confirmation fields. Pilot connections add no personal file. A disconnect or membership deletion clears the saved identity and confirmation. Workspace deletion removes the records. These changes do not affect earlier downloads.

## Temporary GitHub choices (Implemented, G2)

Both ZIP files exclude open flows. The candidate list is temporary authorization data. Only the session that started the flow can read it. An export from another session must not disclose these repositories. A completed connection uses the existing personal export.

## Finance CSV files (Implemented, F6)

Personal and Team Owners can use the [finance CSV API](api.md#finance-csv-files-implemented-f6) to download a cost report for up to 500 projects or a list of up to 10,000 matching invoices. These downloads are separate from the ZIP files. They exclude invoice lines. Each amount has a currency. Sum only amounts in the same currency.
