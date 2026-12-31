# CLI timer lifecycle

## Scope (Implemented, v0.2 second slice)

Use the existing project mapping and the hidden token prompt for `workspace status`, `workspace pause`, `workspace resume`, and `workspace stop`. Status shows idle, running, or paused for the mapped project. If another project has an unfinished timer, show only that fact. Pause requires a running timer. Resume requires a paused timer. Stop accepts both states and saves non-billable time. The CLI shows this choice before it sends the request.

Existing terminal tokens keep read and start permissions. To pause, resume, or stop in the terminal, select **Create timer control token** in project **Settings**. Both token types have the same expiration and revocation rules. The web app keeps its existing timer controls and billing choice.

## API and retries (Implemented, v0.2 second slice)

Use the existing timer route. Bearer status includes a project match flag and the token's control permission. Send the mapped `projectId` in the query for bearer pause, resume, and stop. Use the existing action payload and set `billable: false` for stop. The response identifies a confirmed replay. Cookie requests retain their existing contract and Origin checks.

The server checks current Personal workspace ownership, locks the workspace, and locks the authorized project before it checks the receipt and timer. It checks the active timer project under the workspace lock before a new action. Bind bearer pause, resume, and stop receipts to their project. A bearer request cannot replay a browser receipt. An exact replay does not apply the action again. A competing browser action can make a revision stale. Check status and decide whether to issue a new command after a confirmed conflict.

The CLI saves each mutation before it sends it. Retry the same command after an uncertain result. The CLI keeps the original target, revision, request key, and payload. No token goes in the file. A replacement token with the required permission can confirm the same request. A revoked or expired token cannot confirm a replay. Status can run while a request is pending. A branch change does not change a saved start request or its branch snapshot. Stop keeps the original snapshot on the start receipt.

## Migration and recovery (Implemented, v0.2 second slice)

The additive migration adds a control permission with a false default and a nullable project binding for new bearer transition receipts. It adds a check on the permitted receipt actions and billing choice. It does not update existing rows or change start snapshots. The affected tables can wait for migration locks.

The previous terminal-start build can issue read/start tokens, read status, and start timers with the expanded schema. It keeps browser timer controls. It cannot perform terminal pause, resume, or stop. A control token has only read/start authority on that build. A CLI request that this build cannot confirm stays pending. Use a compatible build to confirm it. If necessary, manage the timer in the browser and expect an uncommitted pending request to conflict after the browser changes the revision.

Follow the [deployment recovery procedure](deployment.md) if a future deployment fails after migration. Check the serving SHA and the migration ledger before retrying. Keep the expanded schema, token records, receipts, and timer state during application rollback. Do not reverse the migration.

## Acceptance checks (Implemented, v0.2 second slice)

Check both token types, revocation, project and workspace isolation, mixed credentials, and browser Origin enforcement. Check command retries after response loss, competing actions, and replay after a later timer starts. Check non-billable intervals and preserved branch snapshots. Test fresh and populated migrations and previous-build compatibility with synthetic data. See [Hosted development access](terminal-start-slice.md#hosted-development-access-implemented) for the approved connection and read-only hosted check.
