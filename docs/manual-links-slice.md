# Manual repository and pull-request links

## Scope (Implemented, v0.1 slice 8)

The Personal workspace owner can add, view, edit, and remove repository links in project **Settings** and pull-request links on task details. Each project and each task can have 20 active links. The list shows the newest links first. An edit does not change the order. The owner can add an optional label. The link always shows its GitHub address. Archived projects and their tasks keep links available for reading.

A repository address has the form `https://github.com/OWNER/REPO`. A pull-request address has the form `https://github.com/OWNER/REPO/pull/NUMBER`. The pull-request number is positive and has no leading zero. The server checks the raw address format. It removes optional outer ASCII spaces and one optional final slash. It uses lower case for the scheme, host, owner, and repository. It rejects duplicate canonical addresses on the same project or task. The address limit is 512 characters before normalization. The label limit is 120 UTF-16 code units before trimming.

The app makes no request to GitHub. It checks address format only. The link opens in the current tab without a referrer. The slice excludes automatic integration, credentials, metadata, and other providers.

## Writes and retries (Implemented, v0.1 slice 8)

The server uses the authorized Personal workspace ID for each link operation. A task link also belongs to one project and one task. The project row lock serializes changes to links with other link writes and with project archive. Link writes do not acquire a workspace lock after the project lock. Project archive takes the workspace lock before it updates the project row. Task writes take a shared project lock.

Each create request has a creation key. If the project is active and the link still exists, a repeat with the original input returns the current link. A repeat with different input conflicts. After removal, the creation key and original request fingerprint remain reserved for the life of the parent record. Removal clears the stored address and label. A repeat of the original request after removal cannot recreate the link. A deliberate new addition uses a new creation key. Edit and removal requests use the link revision. A stale revision cannot change the link. If the result is unknown, reload the list to check its state.

## Migration and recovery (Implemented, v0.1 slice 8)

The additive migration adds two link tables and a unique index on the task columns used by the task link foreign key. It does not update existing rows. The new index can briefly block task writes. The previous Monthly Dashboard build can use the expanded schema. It does not display the new links.

If deployment fails after migration, identify the build that the stable URL serves. Check the migration ledger and checksum before retrying. Keep the new tables, index, and rows in place. A rollback of the application does not undo the migration. The links are available again when a compatible build serves requests. Follow [the deployment procedure](deployment.md).

## Verification (Implemented, v0.1 slice 8)

Check address validation, duplicates, creation retry after removal, stale revisions, owner access, workspace and parent isolation, archive conflicts, link limits under concurrent writes, and rejected requests. Check keyboard operation and layout at 320 px. Apply the migration on an empty test schema and on a populated test schema. Check record preservation and previous build compatibility.

The integration and browser tests cover the link rules. The `v0.1.0` tag includes this slice. Keep [daily-use acceptance](roadmap.md) open until the owner completes the remaining checks.
