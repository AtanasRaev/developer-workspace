# v0.1 Personal workspace — Projects and hourly-rate history

## Approved scope (Implemented, v0.1 first slice)

The owner approved this first slice of v0.1. Open Projects from the existing Personal workspace. Create, view, rename, and archive projects. A project name is required. Different projects can have the same name.

A project can have no rate or an explicit zero rate. Set the first rate in project **Settings**. Suggest the owner's preference currency if this slice supports it. A change to the amount or currency adds a history entry when the server saves it. Keep the amount, currency, and effective time of earlier entries. Renaming and archiving a project keep its full rate history. Archived projects appear in a separate read-only list and keep their details and history.

Tasks, time tracking, dashboard and calendar views, earnings, and manual PR and repository links remain in the v0.1 roadmap. Restore, delete, backdate, and currency conversion are outside this slice. The full v0.1 milestone stays open.

## Data and access rules (Implemented, v0.1 first slice)

- Use the existing Personal workspace and require its owner to have `OWNER` membership. Use the authorized workspace ID for each project and rate query. Check rate access separately from the project response.
- Add project and hourly-rate data with an additive migration. Index `workspaceId` on both tables. Use a composite foreign key to prevent a rate from referencing a project in a different workspace.
- Store amounts as `Decimal(19,4)` and transfer them as decimal strings. Accept this explicit currency set: `AUD`, `BRL`, `CAD`, `CHF`, `CNY`, `CZK`, `DKK`, `EUR`, `GBP`, `HKD`, `INR`, `JPY`, `KRW`, `MXN`, `NOK`, `NZD`, `PLN`, `RON`, `SEK`, `SGD`, `TRY`, `USD`, `ZAR`. Require an explicit selection when the preference currency is outside this set.
- Protect cookie-authenticated REST writes with an exact match to the configured application origin and a size limit for JSON bodies. Preserve the existing status, request ID, error envelope, and log rules.

## Retries and concurrent edits (Implemented, v0.1 first slice)

- A project create request has a client-generated creation key. A repeat key in the same workspace returns `409 CONFLICT` and creates no second project. If the result is unknown, retry from the open form. The form keeps the same key until you leave or reload the page. If you left the page or reloaded it, check the project list before you create the project again. Reload the project list after a conflict.
- Renaming, archiving, and setting a rate require the last revision that the client read. Only one competing change at a revision can succeed. A stale revision or a write to an archived project returns `409 CONFLICT`. Reload the project before another edit. Never overwrite another change automatically.
- Saving the same name or the same amount and currency at the current revision leaves the revision and history unchanged. A successful rate change advances the project revision and adds the history entry in one transaction. Use that revision to order entries even when effective times are equal.

## Acceptance criteria (Implemented, v0.1 first slice)

1. A synthetic account from v0.0.7 can sign in after the migration. Its Personal workspace ID, Owner membership, and preferences are the same. Apply the migration to an empty guarded test database as well.
2. The owner can create, rename, and archive a project in the browser. The current rate and earlier rates are visible when applicable. Renaming and archiving preserve the entire history. Check keyboard access and the layout at 320 px.
3. Check optional and zero rates, exact decimal values, the explicit currency set, and currency-only changes. Test duplicate create requests, stale revisions, unchanged edits, and concurrent edits. Check that a rate change and archive cannot both succeed at one revision.
4. A signed-out request gets `401` before input validation. Another user cannot read or change projects or rates, even with a known ID. An unauthorized origin or invalid body produces no project or rate writes.
5. Run the frozen install, lint, typecheck, formatting check, unit tests, migration check, and a production build without secrets. Run integration and E2E tests in sequence against the guarded test database with synthetic accounts. Review the exact commit independently. Before a merge, the owner checks the `Verify` job for that commit.
