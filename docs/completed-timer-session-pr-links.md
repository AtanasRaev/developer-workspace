# Completed timer sessions and pull requests

## Scope (Implemented, v0.3)

The project Time page shows completed timer sessions by stop time, 20 per page. A successful stop that saves positive work also saves one completed session in the same transaction. The session refers to the original start receipt and shows its branch snapshot, if present. The [session API](api.md#completed-timer-sessions-implemented-s1) calculates duration and pauses from linked entries. Corrections can change these values. Manual entries and stops with no saved work do not create sessions. There is no backfill.

The Personal Owner, the Team Owner or the [Team Member who started the timer](api.md#team-github-items-implemented-g5-part-2) can link one open pull request from the project's connected repository. On the [project GitHub page](frontend.md#project-github-page-implemented-u2), select **Link work** or **Manage links** on an open pull request. Select **Completed sessions**. Find the session by stop time and saved branch. Select **Link session**. The Time page shows the saved pull request and [attachments](github-attachments.md). Keep the repository ID and pull request number as the identity. Keep the verified repository name as historical text. When the user opens a saved link, the server verifies the repository ID again. It uses the current name to make the destination. The Time page does not contact GitHub to show saved links. An archived project is read-only. When the connection or access is unavailable, show the historical link as text. Removal on an active project works offline.

## Transactions and retries (Implemented, v0.3)

Stop takes the existing workspace lock and then the project lock. It binds the completed session to the latest successful start receipt for the active timer. A retry of the stop cannot create another session.

Pilot association writes lock the workspace, memberships, login session and project in that order. The server then checks access again. A confirmed create retry resolves from the original receipt before any GitHub request. The receipt remains after removal and prevents the retry from restoring the link. Removal addresses the exact association ID and can be repeated. A new association verifies the open PR outside the transaction. It then checks the project, session, repository binding, and connection revision again under the project lock. Opening a saved link after a rename uses the verified new name and keeps the original association.

For a [saved App connection](api.md#saved-links-and-attachments-implemented-g3-part-2), the server locks the workspace, membership, session and project in that order to save a verified link. A successful check of the same connection can change the revision. The receipt keeps the original revision.

## Migration and recovery (Implemented, v0.3)

The migration adds the session and association tables, indexes, and constraints. It does not update existing rows. The previous build can continue to save time on the expanded schema. It does not create sessions for stops it handles. Changes to time entries during rollback do not change saved sessions.

If deployment fails, check the serving build and migration ledger before retrying. Keep the expanded schema and saved links if the app rolls back. Restore an existing compatible deployment through the deployment runbook. The migration guard blocks a new deployment from a checkout that lacks an applied migration. The previous build cannot show completed sessions or their links. Keep Metadata and Pull requests read permissions for the immediate previous build. Follow the pilot guide if an earlier Metadata-only build is needed.

## API (Implemented, v0.3)

Use `GET .../projects/{projectId}/completed-timer-sessions` with an optional cursor. Use `POST .../completed-timer-sessions/{sessionId}/pull-request` with the PR number, connection revision, and creation key. Use `DELETE` on the same path with the association ID. Both write responses give the exact association ID and the connection revision from the creation receipt. Use a current browser session and the approved Origin for writes.

The saved repository name is historical. The link opens through `GET .../pull-request/{associationId}`. The pilot uses Metadata read access to verify the repository. For a link from the saved App, the pilot also checks the stored owner account ID. A [saved App open](api.md#saved-links-and-attachments-implemented-g3-part-2) requires Metadata and Pull requests read access. The server redirects to the current GitHub address. A closed pull request can still open. If the connection or access is unavailable, the server does not redirect. Confirmed retries still work after an archive or disconnect. A removed association stays removed.
