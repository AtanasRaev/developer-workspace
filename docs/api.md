# API

This document describes the REST API under `/api/v1`. All clients (web app, CLI, agents) use this API. The authentication endpoints under `/api/auth` are described in [docs/security.md](security.md).

The main plan put this document in v0.0.7. It starts in v0.0.4 because v0.0.4 implements the API foundation.

## Code locations (Implemented, v0.0.4)

| Item                                                  | Location                                           |
| ----------------------------------------------------- | -------------------------------------------------- |
| Route files                                           | `apps/web/src/app/api/v1/**/route.ts`              |
| Handler factory (`apiHandler`)                        | `apps/web/src/lib/api/handler.ts`                  |
| Error responses (`ApiError`, `errorResponse`)         | `apps/web/src/lib/api/errors.ts`                   |
| Unknown paths, `OPTIONS` and `405` responses          | `apps/web/src/lib/api/fallback.ts`                 |
| Route for unknown paths                               | `apps/web/src/app/api/v1/[[...path]]/route.ts`     |
| Pagination cursor                                     | `apps/web/src/lib/api/cursor.ts`                   |
| Request context and request ID                        | `apps/web/src/lib/request-context.ts`              |
| Readiness check                                       | `apps/web/src/lib/readiness.ts`                    |
| Authentication and workspace authorization            | `apps/web/src/modules/workspaces/authorization.ts` |
| Workspace queries                                     | `apps/web/src/modules/workspaces/queries.ts`       |
| Current user                                          | `apps/web/src/modules/identity/me.ts`              |
| Shared schemas, error codes, OpenAPI document builder | `packages/contracts` (package `@devws/contracts`)  |

The route files contain no business logic. They call functions in `apps/web/src/modules/`. Future clients and routes use the same functions.

## Use by the web user interface (Implemented, v0.0.5)

- Server components do not send requests to `/api/v1`. They call the same module functions as the routes (`getMe`, `listWorkspacesForUser`). Thus the business logic exists only one time (`AGENTS.md`: "Do not duplicate business logic between clients").
- Server components read the session with `requireAuth(headers, { refresh: false })` (through `apps/web/src/lib/page-session.ts`). The option `refresh: false` reads the session without a refresh, because a server component cannot send a new cookie. The `/api/v1` handler uses the default `refresh: true`. Herdr GET routes use `readOnlySession: true` to skip the refresh and Personal setup repair.
- Server components run outside the `/api/v1` handler. Their log lines have no `requestId`.
- The signed-in app and admin layouts supply the account ID for the page. The browser uses `apiFetch` for all reads and writes to `/api/v1`. It sends that ID in `x-expected-user-id`, also for searches, downloads, retries and account checks. If the ID is missing, the helper returns a local 401 and sends no request.
- After the app loads, `SessionKeepAlive` calls `GET /api/v1/me` with the same header. The server renews the session and sends a new cookie only when renewal is due.
- A plain link to a page or file is navigation, not a request of the page. This includes the 303 redirects for saved GitHub attachments and pull requests. Public pages and `/api/auth` do not use this header.
- On authenticated routes, `apiHandler` accepts this optional header for all methods. It compares the value with the authenticated session or bearer user ID. A mismatch, including an empty value, returns `401 UNAUTHENTICATED` with detail code `account_changed` before parameter or body validation. A missing session does not give that detail. A route that checks a role first keeps its usual response if the role is missing.
- The first session read with the header cannot renew the session or repair Personal setup. A mismatch sends no `Set-Cookie` header. For a match, the usual route options apply. The handler uses the verified session directly when no renewal is necessary. For renewal, it reads the session again and checks the ID again. Without the header, all checks and results stay the same.
- Refer to [docs/frontend.md](frontend.md).

## Routes (Implemented, v0.0.4)

The foundation routes use `GET`. `HEAD` runs the `GET` handler and sends no body. The project, task, and time entry routes also accept writes. Refer to "Methods and unknown paths" for `OPTIONS` and for unsupported methods.

| Path                      | Authentication | Success response (`200`)                                   | Error responses                                                 |
| ------------------------- | -------------- | ---------------------------------------------------------- | --------------------------------------------------------------- |
| `/api/v1/health`          | No             | `{ "data": { "status": "ok" } }`                           | None                                                            |
| `/api/v1/ready`           | No             | `{ "data": { "status": "ready" } }`                        | `503 SERVICE_UNAVAILABLE`                                       |
| `/api/v1/me`              | Yes            | `{ "data": { "user": {...}, "preferences": {...} } }`      | `401 UNAUTHENTICATED`, `500 INTERNAL_ERROR`                     |
| `/api/v1/workspaces`      | Yes            | `{ "data": [ ... ], "pagination": { "nextCursor": ... } }` | `401`, `400 VALIDATION_ERROR`, `500`                            |
| `/api/v1/workspaces/{id}` | Yes            | `{ "data": { ... } }`                                      | `401`, `400 VALIDATION_ERROR`, `404 WORKSPACE_NOT_FOUND`, `500` |
| `/api/v1/openapi.json`    | No             | The OpenAPI 3.1 document (not in the `data` envelope)      | None                                                            |

Response fields:

- `/api/v1/me`: `user` has `id`, `name`, `email`, `image` (or `null`) and `createdAt`. `preferences` has `timezone`, `currency` and `appearance`. The response does not contain the session or the session token.
- `/api/v1/workspaces`: each item has `id`, `name`, `slug`, `type` (`PERSONAL` or `TEAM`), `role` (`OWNER`, `ADMIN`, `MEMBER` or `VIEWER`) and `createdAt`. The list contains only the workspaces in which the caller is a member.
- `/api/v1/workspaces/{id}`: the same fields as a list item, and `ownerId`.
- Times are ISO 8601 strings in UTC.
- The handler validates each `data` value against its schema in `@devws/contracts`. It removes keys that are not in the schema. A value that does not agree with the schema gives `500 INTERNAL_ERROR`.

## Display names and Team names (Implemented, P4a and P7)

Use a web session and the exact application Origin. Send only `{"name":"New name"}`. The server trims the name. The result must have 1 to 200 Unicode code points. The server rejects control characters and unpaired surrogates in the result. Registration and activation use the same rule. An existing account with an empty name stays readable.

- `PATCH /api/v1/me` changes the display name of the signed-in user. The response has the user object from `GET /api/v1/me` directly in `data`. The email address and picture stay the same.
- `PATCH /api/v1/workspaces/{id}` changes the Team name. Only the current Team Owner can change it. The response has the same fields as the workspace detail in `data`. The ID, slug and links stay the same. A Member, Admin or Viewer gets `403 FORBIDDEN`. A Personal workspace or a workspace without current membership gives `404 WORKSPACE_NOT_FOUND`.

Both requests return `200` on success. The last write sets the name. The same name leaves the record unchanged. Current views and exports show the new names on the next read. Saved task attribution in `completedAssignees` and saved invoices stay unchanged.

## Time zone, currency and appearance (Implemented, F1 and P4b)

Send `PATCH /api/v1/me/preferences` with a web session and the exact Origin. Use a JSON object such as `{"timezone":"Europe/Sofia","currency":"EUR","appearance":"DARK"}`. Supply one or more fields. The server rejects other fields. It uses the same account setup check as `GET /api/v1/me`. It does not accept tokens.

- Use `UTC` or an IANA name with a slash and the correct case. The limit is 64 characters. The server calendar and PostgreSQL must both recognize the name. The server rejects all names with the prefix `SystemV/` in any case. An offset, an abbreviation other than `UTC`, or an unknown name gives `400 VALIDATION_ERROR`.
- Use a currency from `SUPPORTED_PROJECT_CURRENCIES`. An older saved currency stays readable. The currency is only a suggestion for new rates, budgets and invoices in forms. It changes no saved amount and no server default of an existing route. The server does no currency conversion.
- Send `{"appearance":"SYSTEM"}` to use the system setting. This is the default. Use `LIGHT` or `DARK` to select a theme. Other values and an empty object give `400 VALIDATION_ERROR`.
- A successful appearance change sets or clears the [appearance cookie](security.md#appearance-cookie-implemented-p4b). Another device with an active session gets the change at the next sign-in.
- The response gives all three saved fields in `data`. An omitted field stays unchanged. If two tabs change the same field, the last write sets its value.
- Time summary, Personal Overview, work history and Herdr history use the new time zone on the next request. Finished agent days that the server already saved keep their original start and end instants.

## Team workspace creation (Implemented, v0.4)

Send `POST /api/v1/workspaces` with a signed-in browser session, the same origin, and JSON with `name` and `creationKey`. The server trims the name and requires 1 to 200 characters. The creation key is a client-generated UUID. The server creates a Team and its Owner membership in one write and returns `201` with the workspace detail in `data`.

If the result is unknown, send the same request again. Reusing the creation key for the same owner gives `409 CONFLICT`. Read the workspace list to see the result. Membership governs access to the Team workspace detail. Team creation does not grant access to Personal projects, rates, or time data.

**Viewer (Implemented).** No screen or API route assigns this role. An invitation adds a Member. A Viewer can read Team projects, tasks, GitHub lists and the Team overview. The overview shows presence and work status only with the member's consent. A Viewer can run a timer, edit their own completed sessions and change their sharing settings. They can read only their own work. They cannot change projects or tasks, read Team financial data or export the Team workspace. A Viewer cannot leave the Team. The Owner cannot remove a Viewer. Both requests give `409 CONFLICT`.

## Team member overview (Implemented, T1)

`GET /api/v1/workspaces/{id}/team-overview` requires a browser session. All current Team members can use this route. A Personal workspace or a Team without current membership gives `404 WORKSPACE_NOT_FOUND`. A bearer token alone gives `401 UNAUTHENTICATED`.

The response contains `data` and `pagination.nextCursor`. Each item has these fields.

| Field                    | Value                                                                        |
| ------------------------ | ---------------------------------------------------------------------------- |
| `userId`, `name`, `role` | The current member's user ID, name and role.                                 |
| `isYou`                  | `true` for the caller. Otherwise, `false`.                                   |
| `online`                 | `true` if the member appears in `presence/online`. Otherwise, `null`.        |
| `lastActive`             | One of the four last active ranges below, or `null`.                         |
| `workStatus`             | The state from `work-status/shared` (`Working` or `Paused`), or `null`.      |
| `project`                | The shared project (`{ id, name, color, icon }`) from that state, or `null`. |

The server sorts by name and then by user ID. Use the same cursor format and limit as the Team member roster (1 to 100, default 20). Use the cursor from the previous overview page. A malformed cursor or a cursor for a user outside the Team gives `400 VALIDATION_ERROR`. Each page uses a new database snapshot. A name change between requests can move a member across the page boundary.

The response has `Cache-Control: no-store`. The read does not extend the session or renew presence. The server skips the routine request log.

## Team member roster (Implemented, v0.4)

`GET /api/v1/workspaces/{id}/members` requires a browser session. The caller must own the Team and have the `OWNER` role. A member with a different role gets `403 FORBIDDEN`. A caller without membership gets `404 WORKSPACE_NOT_FOUND`. A caller with the `OWNER` role also gets `404` if the workspace is Personal or belongs to a different owner.

The response contains a page of member user IDs, names, roles, and opaque membership versions. Use a limit from 1 to 100. The default is 20. Use `pagination.nextCursor` from the same Team. If the member at the cursor no longer belongs to the Team, the API returns `400 VALIDATION_ERROR`. Start from the first page.

`DELETE /api/v1/workspaces/{id}/members` requires the same Team Owner access and the permitted Origin. Send `{ userId, membershipVersion }` from the roster. The version can be null for a membership created before the migration. The server removes only that Member record and returns its user ID. A missing, changed, or protected membership gives `409 CONFLICT`. Read the roster after an uncertain result. On success, the account loses access to the Team. Its sign-in, Personal workspace, and invitation history are still available.

## Team membership changes (Implemented, v0.4)

Use a browser session and the permitted Origin for each change.

- To leave a Team, send `DELETE /api/v1/workspaces/{id}/members/self` with `{ membershipVersion }`. Read this version from the Member's Team item in `GET /api/v1/workspaces`. The response contains the departing user's ID. A changed membership or an Owner who tries to leave gets `409 CONFLICT`.
- To transfer ownership, send `PATCH /api/v1/workspaces/{id}/members` with `{ userId, membershipVersion }` from the roster. The current Owner selects a current Member of the same Team. The response contains `{ ownerId }`. The former Owner becomes a Member. A target that is missing, ineligible, or has a different membership version gives `409 CONFLICT`.
- Removal and transfer apply to Members. The Owner must transfer ownership before they can leave or be removed.

## Work status and project sharing (Implemented in the repository)

`GET /api/v1/workspaces/{id}/work-status` returns your `shareWorkStatus`, `shareWorkProject`, and `membershipVersion` for the Team. Project sharing starts off, including for members who already share their status. Members can change both settings on **Team** under **Sharing**.

Send `PATCH` to the same route with `shareWorkStatus` and the `membershipVersion` from the read. You can also send the boolean `shareWorkProject`. The response still contains only `shareWorkStatus` in `data`.

- To share the project, set both preferences to `true`.
- To share only the status, set `shareWorkStatus` to `true` and `shareWorkProject` to `false`.
- If you set `shareWorkStatus` to `true` and omit `shareWorkProject`, the server keeps the saved project preference.
- If you set `shareWorkStatus` to `false`, the server clears both preferences in one update. A request with `shareWorkStatus: false` and `shareWorkProject: true` gives `400 VALIDATION_ERROR` and changes nothing.

Both methods require a browser session and current Team membership. Writes require the permitted Origin. A Personal workspace or a Team without current membership gives `404 WORKSPACE_NOT_FOUND`. A stale membership version gives `409 CONFLICT`.

## Last active (Implemented, T2)

`GET /api/v1/workspaces/{id}/last-active` returns your `shareLastActive` setting and `membershipVersion`. Send `PATCH` to this route with both fields. The response contains only `shareLastActive` in `data`. Use a browser session for a current Team member. The write requires the exact permitted Origin. A stale membership version gives `409 CONFLICT`. A Personal workspace or a Team without current membership gives `404 WORKSPACE_NOT_FOUND`.

The default is off for each membership. Enabling this setting records no activity. Only `POST /api/v1/workspaces/{id}/presence` for that Team can record activity. Team pages send the signal for activity when online presence or last active is on. The server updates only the fields with consent. The overview can show both `online` and `lastActive`. Work status has its own setting.

The server rounds the signal time down to the start of the UTC hour. It measures the age of that hour at the start of the overview query.

| Age in hours         | `lastActive`    |
| -------------------- | --------------- |
| 0 to less than 1     | `last_hour`     |
| 1 to less than 24    | `last_24_hours` |
| 24 to less than 168  | `last_7_days`   |
| 168 to less than 169 | `null`          |
| 169 or more          | `older`         |

Each recent range gives an upper limit. The signal can be almost one hour newer than the saved hour. At 168 hours the signal can still be within seven days. At 169 hours it must be older than seven days. The server also returns `null` for a missing or future hour or for disabled sharing. It gives no reason.

## Online presence (Implemented, v0.4)

`GET /api/v1/workspaces/{id}/presence` returns your `shareOnlinePresence` setting and `membershipVersion`. Send `PATCH` to the same route with the new setting and the membership version. Turning sharing on starts the five-minute period. Turning sharing off clears it.

Send `POST` to the same route with `{ membershipVersion }` to record activity in this Team. The server updates the expiry only if sharing is on. The response is `204 No Content`. A stale membership version gives `409 CONFLICT` for `PATCH` and `POST`.

`GET /api/v1/workspaces/{id}/presence/online` returns only the names and user IDs of current members who share their presence and are online. This read does not renew presence or extend the session. Presence routes do not write routine request logs.

Each route requires a browser session and current Team membership. A Personal workspace or a Team without current membership gives `404 WORKSPACE_NOT_FOUND`. Write requests require the permitted Origin.

## Password and other sessions (Implemented, P5)

Both routes require a verified web session and an `Origin` that matches the app origin exactly. The request body limit is 4,096 bytes. A terminal token cannot authorize either request.

- Send `POST /api/v1/account/password` with the JSON fields `currentPassword`, `newPassword` and `revokeDevices`. Use 15 to 128 UTF-16 code units for the new password. Set the boolean `revokeDevices` to `true` to revoke active terminal tokens and Herdr devices. Set it to `false` to keep them.
- Success ends all other web sessions and cancels open password reset links. The response sets a new cookie for the current session. The response body contains only counts, for example `{"data":{"sessions":2,"tokens":1,"devices":0}}`. The token count excludes reset links.
- A wrong current password or a missing password credential gives `400 WRONG_CURRENT_PASSWORD`. An equal password after normalization gives `400 PASSWORD_UNCHANGED`. Both errors keep the session.
- Send `POST /api/v1/account/sessions/revoke-others` without a body. This request keeps the current cookie and ends all other web sessions for the account. It requires no password. The response gives the count, for example `{"data":{"sessions":2}}`.

The old cookie stops working when the password change commits. If the response is lost, the client cannot confirm the change. At the next sign-in, try the new password first. If it fails, try the previous password. A request with a stale session gives `401`. The [account limits](security.md#password-and-session-controls-implemented-p5) apply separately to each route. Excess requests give `429`.

A request can start before the password change and return a response after it. This can happen in another tab or during a concurrent request, including an automatic session refresh. The late response can replace the new cookie with the old one or clear it. The password has changed in both cases.

After a `200` response, the client must show the password change confirmation immediately. Then it must check the session with `GET /api/v1/me`. The Security tab stops this check after ten seconds. Only a `401` response affects the page. It indicates that the session ended.

Only a response that sets or clears the same session cookie can cause this loss. A refresh can set the old value. Even a read-only API request can clear a stale cookie. Server components cannot set cookies.

The replacement session stays valid on the server until it expires or the server revokes it. A new sign-in creates another session. A late response can arrive after a successful `GET /api/v1/me`. If the check or a later request gives `401`, keep the latest result for each Security action visible. Show a separate sign-in link if any request is pending, succeeded or has an unknown result. Otherwise, go to sign-in. A new password attempt replaces the previous password result.

## Team invitation routes (Implemented, v0.4)

- Only the actual Team Owner can use `GET`, `POST`, and `DELETE /api/v1/workspaces/{id}/invitations`. GET lists pending invitations. POST takes `{ email }` and issues an invitation for an existing account with a verified address. DELETE takes `{ invitationId }` and revokes only a pending invitation on that Team.
- `POST /api/v1/account/email-verification` accepts `{ action: "request" }` or `{ action: "confirm", code }`. Both actions require a same-origin browser session. The server sends a code to the account's current address, at most once per minute. The first confirmation must occur within 15 minutes. It verifies that exact address. A repeat returns `verified` even after 15 minutes if the saved proof matches the account, current address, address version and code digest. A wrong code, an expired unused code, a replaced code or a code for an earlier address gives `409`. A delivery failure gives `503`. The response contains only `status: "sent"` or `status: "verified"`.
- `GET /api/v1/team-invitations` lists pending invitations for the signed-in account and its current verified email. POST takes `{ invitationId }`. It consumes that invitation and creates a Member record in one transaction. Replays, expired invitations, and invitations for a different account give `404`. An existing membership is never changed.
- All routes require a browser session. Writes require the permitted Origin. IDs are random UUIDs in response or request bodies. They grant no access by themselves. The app logs only the fixed API route pattern.
- Matching ignores case and treats all other email characters literally. Invitations expire after seven 24-hour days. Each Team and each invitee can have up to 50 pending invitations. A duplicate invitation or ineligible address gives a generic `409`. Reload the owner list after an uncertain issue response before trying again.

## Billing session routes (Implemented in the repository, v1.0)

- `POST /api/v1/account/billing/checkout` opens Stripe test-mode Checkout for the Pro plan. The account must have a current session and the permitted Origin. The server checks the current plan under the account grant lock. An active Pro plan gives `409 CONFLICT` with detail code `already_pro`. The server returns the URL of an open subscription Checkout session for the customer only if the session meets all of these conditions: its client reference is the signed-in account; its success URL and cancel URL equal, in full, the URLs built from the current `BETTER_AUTH_URL` with the paths `/app/settings?billing=success` and `/app/settings?billing=cancelled`; and it has exactly one line item with the current `STRIPE_PRO_PRICE_ID` and quantity 1. The server creates a new session only if no open session matches. A session with an older price could leave the account on Free after payment. A session with an older origin would return the browser to the wrong site.
- `POST /api/v1/account/billing/portal` opens the Stripe billing portal for the account. The account must have a saved Stripe customer. A missing customer gives `404 NOT_FOUND`.
- Each route returns `200` with `{ "data": { "url": "..." } }`. The session URL uses HTTPS. Checkout success and cancel URLs and the portal return URL use `BETTER_AUTH_URL` and return to `/app/settings`.
- The routes need no request body. They use the signed-in user ID. Reuse the same UUID in `x-request-id` if you retry a request with an unknown result. The server uses this UUID and the account ID for the Stripe session idempotency key.
- Each route permits five requests per minute per account. An incomplete billing configuration gives `503 SERVICE_UNAVAILABLE` with detail code `billing_not_configured`. A Stripe failure gives `502` with code `BILLING_PROVIDER_ERROR` and a fixed message.

## Stripe webhook (Implemented in the repository, v1.0)

Stripe sends test-mode events to `POST /api/stripe/webhook`. The server verifies the `Stripe-Signature` header against the original request body with the Stripe SDK. The route permits requests without a browser session or Origin header. It rejects cookies, invalid signatures, and live-mode events. The body limit is 1 MiB. The shared ingress limit is 600 requests per UTC minute.

The route returns `200` with an empty body after a successful transaction. It also returns `200` for duplicate events, unhandled event types, and unknown or mismatched customer references. An incomplete billing configuration gives `503`. An invalid or expired signature gives `400`. A transaction failure leaves the event unprocessed so Stripe can retry.

## Project routes (Implemented, v0.1 first slice)

Each route starts with `/api/v1/workspaces/{id}/projects`. These rules apply to the Personal workspace. Only its owner can use these routes. The owner must have `OWNER` membership. Rate access has a separate check. Project list and detail responses contain no rate data.

| Method  | Path after `projects` | Request                                                           | Result                                                                                                          |
| ------- | --------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `GET`   | None                  | Optional `archived`, `limit`, and `cursor` query parameters       | `200` with one page of projects, newest first. `archived=true` lists archived projects. The default is `false`. |
| `POST`  | None                  | `name`, `creationKey`                                             | `201` with the new project. The creation key is a client-generated UUID.                                        |
| `GET`   | `/{projectId}`        | None                                                              | `200` with the project.                                                                                         |
| `PATCH` | `/{projectId}`        | `revision` and a project edit, `archive`, `clientId`, or `budget` | `200` with the project.                                                                                         |
| `GET`   | `/{projectId}/rates`  | Optional `limit` and `cursor` query parameters                    | `200` with rates in descending revision order. The first entry on the first page is the current rate.           |
| `POST`  | `/{projectId}/rates`  | `revision`, `amount`, `currency`                                  | `200` with the project. Read the rates to get the new history.                                                  |

- A project has `id`, `name`, `color`, `icon`, `archivedAt`, and `revision`. An active project has `archivedAt: null`. A name has 1 to 200 characters after the server removes leading and trailing spaces. Duplicate names are permitted.
- A rate has `amount`, `currency`, `effectiveAt`, and `revision`. The request amount is a nonnegative decimal string with at most 15 digits before the decimal point and up to four digits after it. The response has four digits after the decimal point. See [the approved slice](projects-slice.md) for the supported currencies.
- Use a page limit from 1 to 100. The default is 20. Use the cursor from the same project list or rate history. A cursor that is outside the list scope or is no longer valid gives `400 VALIDATION_ERROR`. Reload the first page.
- A workspace that does not exist, a workspace in which the user is not a member, or a workspace that is outside the Personal owner scope gives `404 WORKSPACE_NOT_FOUND`. A member without the Owner role gets `403 FORBIDDEN`. A project ID outside the authorized workspace gives `404 NOT_FOUND`.
- A project starts at revision 0. If a change succeeds, it increases the revision by one. A stale revision or an edit to an archived project gives `409 CONFLICT`. Read the current project before another edit. If all supplied values are the same as the saved values, the revision stays the same.
- Use an Owner browser session and the current `revision`. Send `archive: true` to archive an active project. Send `archive: false` to restore an archived project. A restore gives `409 CONFLICT` if the project is active or the revision is stale or at its maximum.
- A restore revokes all active timer and task read tokens for the project in the same transaction. Expired and revoked tokens keep their dates. Issue new tokens after the restore.
- Reusing a creation key in the same workspace gives `409 CONFLICT` and creates no second project. If the result of a create request is unknown, use the same key on retry. Read the list after a conflict.

### Project colors and icons (Implemented, P6a)

Use an Owner browser session to edit an active project. Send the current `revision` and at least one of `name`, `color` and `icon` in one `PATCH`. Omit a field to keep its value. Send `null` for `color` or `icon` to use the default for that field. Send each client, budget or archive change in a separate request.

| Field   | Accepted strings                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------ |
| `color` | `purple`, `blue`, `orange`, `mint`, `pink`, `gold`, `sky`, `gray`                                      |
| `icon`  | `logo`, `layers`, `clapperboard`, `dumbbell`, `folders`, `orbit`, `activity`, `sun`, `bug`, `grid-2x2` |

The strings are case-sensitive. Each `ProjectItem` includes both saved values. A new project has `null` in both fields. The server never substitutes a calculated value. To show the project, import `defaultProjectMark` from `@devws/contracts/project-mark`. Call `defaultProjectMark(project.id)` with the ID from the response. For each null field, use the corresponding field from the result. Always show the project name.

### Current project names (Implemented, P6b)

When a JSON response gives a current project name, it also gives the saved color and icon. A project object has `name`, `color` and `icon`. A row with `projectName` has `projectColor` and `projectIcon`. Either value can be `null`. An idle timer has `null` in all three fields.

This rule applies to task search, timers, completed sessions, work history, daily work, time summaries, finance reports and the invoice entry picker. History shows the current values even if the project has a new name or is archived. Shared work status and Team overview return `project: null` when the viewer cannot see the project.

Herdr alerts and history lanes use project objects. Herdr activity, associations, profile links and target options use `projectColor` and `projectIcon` beside `label`. A history group has these fields only when its label identifies a project.

Invoice documents and invoice lists keep the saved invoice name without a color or icon. CSV files keep their existing columns. In a ZIP export, only the project records include the saved color and icon.

## Team projects (Implemented, v0.4)

Use a browser session. Current Team members can list and read projects. Only the Team Owner can create, edit, archive, or restore projects. Send `archive: false` and the current `revision` to restore an archived Team project. A Member who tries a write gets `403 FORBIDDEN`. Users without membership get `404 WORKSPACE_NOT_FOUND`. A project ID outside the Team gives `404 NOT_FOUND`.

### Team financial data (Implemented, v0.4)

Only the Team Owner can list and set project rates, list and read time entries, create and correct time entries, and read the time summary with earnings. These operations use the existing routes. A Member gets `403 FORBIDDEN`. Archived projects permit financial reads. For Team access, see [Team GitHub items](#team-github-items-implemented-g5-part-2) and [Team connections](#team-github-app-connections-implemented-g5-part-1).

### Personal and Team project lists (Implemented, P1)

Project lists and project details include `createdAt` in UTC. Write responses omit this field.

Each item in **Active projects** and **Archived projects** includes `taskStatusCounts`. The server counts the tasks in that project that are not archived. The keys are `TODO`, `IN_PROGRESS`, and `DONE`. A status with no tasks has a count of zero. Project details and write responses omit these counts.

### Project search and list fields (Implemented, P2)

Use `POST /api/v1/workspaces/{id}/projects/search` with a browser session and the exact Origin. Send a JSON object of up to 4,096 bytes. Send `{}` for the first page with the defaults. The server rejects unknown fields. Keep text and cursors in the request body.

- Set `archived` to `"exclude"` (default), `"only"` or `"include"`.
- Set `text` to part of a project name or a visible saved repository name. Supply 2 to 100 Unicode characters after trimming. The search ignores case. It treats `%`, `_` and `\` as ordinary characters. It excludes client names and manual links.
- Omit `filter` for all projects. Use `"repository"` for a saved repository or `"no-repository"` for none. Use `"open-tasks"` for at least one task that is not done or archived. Only the Owner can use `"budget"` for projects with a budget. Other workspace members receive `403 FORBIDDEN` without a count.
- Use `"repository"` or `"-repository"` to sort by the visible saved repository name. Use `"completion"` or `"-completion"` to sort by the fraction of tasks that are done. The calculation excludes archived tasks. The minus sign selects descending order. Projects without a visible name or without tasks come last in the applicable order.
- Set `sort` to `"newest"` (default) or `"oldest"` for creation time. Use `"updated"` for the latest project change first. Use `"name"` or `"-name"` for ascending or descending name order. The server folds case with the fixed `und-x-icu` collation. It treats both forms of lowercase Greek sigma as equal. The project ID breaks ties in the same direction.
- Set `limit` to an integer from 1 to 50. The default is 50. Send `data.nextCursor` as `cursor` with the same account, workspace, filters, sort and limit. A null cursor indicates the last page. An invalid cursor gives `400 VALIDATION_ERROR`.

The first page includes `data.total` for all matches. Each request reads a new snapshot. A name cursor contains the folded name and ID. This keeps the original position if someone renames, archives or removes the project. A project that moves across the position can appear twice or be absent. The GET list keeps its descending ID order and its existing cursors.

The search returns `data.items`. Each item has the same fields as a GET list item. Both lists now include these fields.

- `updatedAt` is the UTC time of the last save to the project record. Creation, a name, color or icon change, a client assignment change, a budget or rate change, archive and restore set this time. Task, timer and repository changes do not set it.
- `repository` is null without a connection. Otherwise it has only `name` and `status`. The name is the saved name that the project page can show. An invalid name gives null. A verified connection has status `connected`. All other saved connections have status `needs_attention`. The server makes no GitHub request.

## Client records and project assignment (Implemented, v0.6 second slice)

Use a browser session. Only the current owner of the Personal or Team workspace can use the client routes or change a project assignment. The owner must have `OWNER` membership. A member without the Owner role gets `403 FORBIDDEN`. A user without membership gets `404 WORKSPACE_NOT_FOUND`. Writes require the permitted Origin.

| Method  | Path                                         | Request    | Result                                             |
| ------- | -------------------------------------------- | ---------- | -------------------------------------------------- |
| `GET`   | `/api/v1/workspaces/{id}/clients`            | None       | `200` with the client list, sorted by name and ID. |
| `POST`  | `/api/v1/workspaces/{id}/clients`            | `{ name }` | `201` with the new client.                         |
| `PATCH` | `/api/v1/workspaces/{id}/clients/{clientId}` | `{ name }` | `200` with the renamed client.                     |

A client response has `id` and `name`. The server removes leading and trailing spaces from the display name. The result must have 1 to 200 UTF-16 code units. The server rejects control characters and unpaired surrogates in the result. Duplicate names are permitted. Each successful create request adds a record. If the result is unknown, read the directory before you retry.

Send `{ revision, clientId }` to the project PATCH route. Use an ID from the same workspace to assign a client. Use `null` to clear the assignment. A client or project ID outside the workspace gives `404 NOT_FOUND`. The project must be active and the revision must be current. A change increases the revision by one. Saving the current assignment keeps the revision.

The project detail GET response includes `clientId` for the owner. Its value is `null` for an unassigned project. Member responses omit this field. Project responses omit client names. Project lists omit client data. The timesheet export uses its existing columns.

### Client directory pagination (Implemented, v0.8)

Send `limit` to read one page of clients. The limit range is 1 to 100. Use the returned `pagination.nextCursor` as `cursor` to read the next page. A cursor without a limit uses a page size of 20. A request without either parameter returns the full list.

## Project budgets (Implemented, v0.6 third slice)

- On `GET /api/v1/workspaces/{id}/projects/{projectId}`, the current Personal or Team workspace owner receives `budget`. Its value is `null` or an object with `amount` and `currency`. Team member responses and all project lists omit `budget`.
- Use the same path with PATCH and the permitted Origin. Send `{ "revision": 4, "budget": { "amount": "1250.50", "currency": "EUR" } }` to set or change a budget. Send `{ "revision": 4, "budget": null }` to clear it. Send the budget as a separate project edit. A PATCH without `budget` keeps the saved amount and currency. Read the project to get the saved budget after a successful PATCH.
- Send a positive decimal string with at most 15 digits before the decimal point. Use the supported project currency codes in uppercase. JPY and KRW use whole amounts with a maximum of `999999999999999`. The other supported currencies use up to two decimal places with a maximum of `999999999999999.99`. GET returns the amount as a string with the number of decimal places for the currency. When you change the currency, send the amount in the selected currency.
- The owner must have `OWNER` membership. A missing session gives `401 UNAUTHENTICATED`. A Team member's budget write gives `403 FORBIDDEN`. A workspace outside the user's membership gives `404 WORKSPACE_NOT_FOUND`. A project outside the authorized workspace gives `404 NOT_FOUND`.
- Invalid budget fields give `400 VALIDATION_ERROR`. A stale revision or a budget write to an archived project gives `409 CONFLICT`. A budget change increases the project revision by one. Saving the current budget at the current revision keeps the revision. The owner can read a budget on an archived project.

## Task routes (Implemented, v0.1 second slice)

Each route starts with `/api/v1/workspaces/{id}/projects/{projectId}/tasks`. In a Personal workspace, access requires the owner to have `OWNER` membership. The owner can read tasks in an active or archived project. Only the Personal Owner can change a task. Use a browser session for each change.

| Method  | Path after `tasks` | Request                                                                               | Result                                      |
| ------- | ------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------- |
| `GET`   | None               | Optional `limit` and `cursor` query parameters                                        | `200` with one page of tasks, newest first. |
| `POST`  | None               | `creationKey`, `title`, and `type`. Optional `description`, `priority`, and `status`. | `201` with the new task.                    |
| `GET`   | `/{taskId}`        | None                                                                                  | `200` with the task.                        |
| `PATCH` | `/{taskId}`        | `revision` and one or more task fields, or only `revision` and `archive`.             | `200` with the task.                        |

- Each list item has `id`, `title`, `type`, `priority`, `status`, and `archivedAt`. The detail also has `description`, `revision`, `createdAt`, and `updatedAt`. Creation and update responses contain the same fields as the detail.
- To edit a task, send the current `revision` and one or more of `title`, `type`, `description`, `priority`, and `status`.
- To archive a task, send only the current `revision` and `archive: true`. To restore it, send only the current `revision` and `archive: false`. Each operation increases the revision by one. Additional fields give `400 VALIDATION_ERROR`.
- An active task has `archivedAt: null`. An archived task stays in the list with its archive time. A second archive or restore in the same state gives `409 CONFLICT`. An edit to an archived task also gives `409 CONFLICT`.
- An archived task keeps its sessions, invoice lines and links. You cannot select an archived task for new work or a new Herdr link. Restore the project before you restore a task in it.
- Use `FEATURE` or `BUG` for `type`, `LOW`, `NORMAL`, or `HIGH` for `priority`, and `TODO`, `IN_PROGRESS`, or `DONE` for `status`. The default priority is `NORMAL`. The default status is `TODO`.
- A title has at most 200 UTF-16 code units and must contain text. A description has at most 4,000 Unicode code points and can contain line breaks. The length checks occur before trimming. The server rejects null characters and unpaired surrogates. For an edit, omit `description` to keep it. Send null or blank text to clear it.
- The default page limit is 20. The maximum is 100. A cursor that is outside the project or workspace gives `400 VALIDATION_ERROR`.
- A project or task ID outside the authorized scope gives `404 NOT_FOUND`. Reusing a client-generated creation UUID in the same project, editing with a stale revision, or writing to an archived project gives `409 CONFLICT`. A task starts at revision 0. Saving the current values at the current revision leaves the revision unchanged.

### Task search across projects (Implemented, T3)

Use `POST /api/v1/tasks/search` with a browser session and the exact Origin. Send the filters in an `application/json` object of up to 4,096 bytes. Keep search text out of URLs. Send `{}` for the first page with the defaults. The server rejects unknown fields. The operation reads data only.

- Omit `workspaceId` to search your Personal workspace and all Teams of which you are a current member. Supply `workspaceId` to search one workspace. An unknown workspace or one outside your access gives `404 WORKSPACE_NOT_FOUND`.
- Use `projectId` to select one project. Use `assignee` to select `"me"`, `"none"` or a member's user ID. A user ID requires a Team `workspaceId`. In Personal, `"me"` selects all your tasks as Owner. They have no assignee, so `"none"` also selects them. In Teams, these filters use only the current assignment. Unknown and out-of-scope project and member IDs give an empty list.
- Send `status`, `type` and `priority` as nonempty arrays of the task values above. A task must match one value in each supplied array.
- Set `archived` to `"exclude"` (default), `"only"` or `"include"`. All tasks in an archived project count as archived. The task's own `archivedAt` stays unchanged.
- Set `text` to a literal part of the title. Supply 2 to 100 Unicode characters after trimming. The search ignores case. The characters `%`, `_` and `\` have no special function.
- Set `sort` to `"updated"` (default) or `"created"` for the latest time first. Use `"priority"` for HIGH, NORMAL, LOW or `"status"` for TODO, IN_PROGRESS, DONE. Within each priority or status, the latest update comes first. The last key is the task ID in descending order.
- Set `limit` to an integer from 1 to 50. The default is 50. Send `data.nextCursor` as `cursor` with the same filters, sort and limit. A null cursor indicates the last page. An invalid cursor gives `400 VALIDATION_ERROR`. Each page reads a new snapshot. An edit can move a task across the page boundary.

The first page includes `data.countsByStatus` with the count for each status, including zeros. The counts apply all filters except `status`. For example, `{"assignee":"me","status":["IN_PROGRESS"]}` lists your tasks in progress and counts your tasks in all three statuses.

Each row in `data.items` has the task list fields, `revision`, `createdAt`, `updatedAt`, `project` with `id`, `name` and `archived`, and `workspace` with `id`, `name` and `type`. The row omits the description. An unassigned task has `assignee: null`. Team tasks keep the same previous assignees as the project list.

`pullRequests.count` counts all saved pull request links that remain on the task. `pullRequests.items` contains up to three links, newest first. Each has `number`, `state` and `url`. A number above the safe integer range is a decimal string. Saved links contain no state, so `state` is null. The server makes no GitHub request. The links remain after disconnection.

### Team task reads (Implemented, v0.4)

Use a browser session to list and read tasks in an active or archived Team project. Each GET request checks current Team membership. Users without membership get `404 WORKSPACE_NOT_FOUND`. A project or task ID outside the requested Team project gives `404 NOT_FOUND`.

The Team Owner and current Members (`MEMBER`) can use `POST` to create a task in an active project. The new task has no assignee. Creation gives no additional permissions. Only the Team Owner can use the general task update route. Send `archive: true` to archive a task or `archive: false` to restore it. Include the current `revision`. Send an archive change separately from other fields. Archived tasks are visible and have an `archivedAt` timestamp. Restore the project before you change a task in it.

### Team task assignment (Implemented, v0.4)

Team task list items and details include `assignee`. It contains `userId` and `name`, or is null for an unassigned task. Personal task responses omit this field.

Use `PATCH /api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/assignee` with a browser session and the exact application Origin. The task and project must be active. A successful request returns `200` with the saved `assignee` or null. It does not change the task revision.

- The Owner can assign or reassign a task to any current Team member with `{"userId":"<uuid>"}`. Send `{"userId":null}` to clear the assignment. A user ID outside the Team gives `409 CONFLICT`.
- A Member can send their own user ID to claim an unassigned task. If another user holds it, the server returns `409 CONFLICT`. Only one of two concurrent claims by different Members can succeed.
- A Member can send `{"userId":null}` to release their task. If another user holds it, the server returns `403 FORBIDDEN`.
- A repeated claim by the current assignee or a release of an unassigned task returns `200` without a change.
- If a Member sends another user ID, the server returns `403 FORBIDDEN` before it checks the project or task. The other user's membership does not affect this result. Only the Owner can list assignable members.

An archived task or project gives `409 CONFLICT`. A task outside the project gives `404 NOT_FOUND`. Only the Owner and Members with the `MEMBER` role can change assignments. Terminal tokens and Herdr credentials cannot create or assign tasks.

When a Member leaves or the Owner removes them, the database clears their active assignments. For a Done task, `completedAssignees` records the Member's user ID and name only if they are the assignee at departure. If they release the task before departure, the server adds no entry. The list keeps one record for each former assignee. A record gives no task permission. If the Member joins again, the app does not restore the assignments.

### Team task status (Implemented, v0.4)

Use `PATCH /api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/status` with a browser session. Send the task `revision` and a `status` of `TODO`, `IN_PROGRESS`, or `DONE`. The Team Owner and an assigned Member can change the status of an active task in an active project. The server checks current membership and assignment when it saves the change.

The response is `200` with the task. An archived project, an archived task, or a stale revision gives `409 CONFLICT`. A Team member without permission gets `403 FORBIDDEN`.

### Terminal task reads (Implemented, v0.2)

- The list and detail GET routes accept a project-scoped task read token in the Bearer authorization header. Both responses include `archivedAt` for each task. Do not send session cookies with it.
- A signed-in owner can issue a task read token through the project token route with `{"purpose":"TASK_READ"}`. The token works only for its project. It can read tasks while the project is archived. A restore revokes the token. New tokens require an active project.
- Timer tokens keep their existing permissions. Task read tokens have no timer access or task write access.

## Manual link routes (Implemented, v0.1 eighth slice)

Repository link routes use `/api/v1/workspaces/{id}/projects/{projectId}/repository-links`.
Pull-request link routes use `/api/v1/workspaces/{id}/projects/{projectId}/tasks/{taskId}/pull-request-links`.
Manual URL creation, edits and all repository link operations require the Personal Owner. For task PR reads and removals, see [Team items](#team-github-items-implemented-g5-part-2). Archived projects and their tasks permit reads only.

| Method   | Path        | Body                                   | Result                                                      |
| -------- | ----------- | -------------------------------------- | ----------------------------------------------------------- |
| `GET`    | Collection  | None                                   | `200` with up to 20 links, newest first.                    |
| `POST`   | Collection  | `url`, optional `label`, `creationKey` | `201` with the created link or its current state on replay. |
| `PATCH`  | `/{linkId}` | `url`, optional `label`, `revision`    | `200` with the updated link.                                |
| `DELETE` | `/{linkId}` | `revision`                             | `200` with the removed link ID and final revision.          |

- Each link has `id`, `url`, `label`, `revision`, `createdAt`, and `updatedAt`. An edit keeps the original list position. Omit the label in an edit to keep it. Send null or a blank label to clear it.
- Send a client-generated UUID as the creation key and use it to retry the same input. A repeat with different input or a repeat after removal returns `409 CONFLICT`. A successful edit increases the revision. An unchanged edit keeps the revision. Send the current revision when you edit or remove a link.
- A duplicate canonical URL, the 20-link limit, a stale revision, or a write to an archived project returns `409 CONFLICT`. A missing or removed link returns `404 NOT_FOUND`. Read the list after an unknown result.
- Refer to the [approved slice](manual-links-slice.md) for the address format and normalization rules. All three write methods use same-origin JSON with the standard body limit.

### GitHub owner names (Implemented, G2)

Readers accept an underscore in a GitHub owner name. A connection can save this name. To keep lists readable after rollback, the server refuses to save this owner in a manual repository link, a task or completed session pull request link, or an attachment. This applies to new links, edits and names from GitHub after a rename. The API returns `409 CONFLICT` with detail `github_owner_unsupported`. An underscore in the repository part is valid. Opening an attachment verifies the current name and leaves the saved name unchanged.

## GitHub attachments (Implemented in the repository)

Use a Personal Owner session or an authorized [Team session](#team-github-items-implemented-g5-part-2). Start with `/api/v1/workspaces/{id}/projects/{projectId}`. Append `/tasks/{taskId}/github-attachments` or `/completed-timer-sessions/{sessionId}/github-attachments`. Mutations require the exact application Origin. All responses use `Cache-Control: no-store`.

| Method and suffix        | Request                       | Result                                                                                                |
| ------------------------ | ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET`                    | No body                       | `200` with an array in `data`. The list includes up to 20 active attachments, newest first.           |
| `POST`                   | UTF-8 JSON, up to 8,192 bytes | `201` with `data.id` and the original `data.connectionRevision`, also on a confirmed retry.           |
| `GET /{attachmentId}`    | No body                       | `303` with a verified `Location` on `https://github.com`, `Referrer-Policy: no-referrer` and no body. |
| `DELETE /{attachmentId}` | No body                       | `200` with `data.id`, also on repeat.                                                                 |

For a new attachment, send a UUID `creationKey`, the current `connectionRevision`, and one target. Use `kind: "ISSUE"` with a positive safe integer `number`, `kind: "BRANCH"` with an exact Git branch `name`, or `kind: "COMMIT"` with a full `sha`. Do not send additional fields. Preserve branch case, slashes and Unicode. The limit is 1,024 UTF-16 code units. A SHA has 40 lowercase hexadecimal digits. Use the same key and input to retry. Use a new key after removal.

Each list item has `id`, `repositoryName`, `kind`, the target field, `createdAt` and `canOpen`. Branches also have `initialTipSha`. The list uses saved names and local connection data. Opening verifies access and the target again. A branch opens the current tip commit, including after reuse of the branch name. Do not prefetch item URLs.

Invalid input or mixed Authorization and cookie credentials give `400 VALIDATION_ERROR`. Excess bytes give `413 PAYLOAD_TOO_LARGE`. A missing session gives `401 UNAUTHENTICATED`. An invalid Origin or an unauthorized task change gives `403 FORBIDDEN`. A caller outside the workspace gets `404 WORKSPACE_NOT_FOUND`. A missing, foreign or hidden item or parent gives `404 NOT_FOUND`. See [Team GitHub items](#team-github-items-implemented-g5-part-2).

Duplicates, the 20-item limit, stale state, unavailable targets and new writes on archived projects give `409 CONFLICT`. A user can start 20 verifications per UTC minute across both collections and both create and open. Further attempts give `429 RATE_LIMITED`. GitHub throttling, timeouts and inconclusive results give `503 SERVICE_UNAVAILABLE`. See [verification and retry rules](github-attachments.md).

## GitHub activity (Implemented)

Use `GET /api/v1/workspaces/{id}/github-activity?from=<UTC>&to=<UTC>` with the Personal Owner's browser session. Convert the two local midnights to UTC separately. Use timestamps with the suffix `Z`. The start is inclusive. The end is exclusive. The interval must be positive and cannot exceed 25 hours. Each user can make three requests per UTC minute. Excess requests give 429. Request this data when the page opens, when the day changes or when the user requests it.

`data.projects` lists active projects with saved GitHub App connections. The server orders projects by the last project update (`Project.updatedAt`, newest first), then by project ID. This is the local activity indicator. The server has no saved GitHub activity time. It selects up to 20 connections without a recorded loss. Each result includes `projectId` and `status`.

- `read` includes `openPullRequests`, `events` and `incomplete`. The count includes all open pull requests in the repository at the time of the query. The day and author filters apply only to events.
- `not_read` indicates a project outside the limit, an installation pause, a low budget, a closed request or an expired request budget.
- `no_permission` indicates a missing Contents or Pull requests grant. `needs_attention` indicates a lost or changed connection. `unavailable` indicates a temporary failure or an invalid result. Only a successful read can give a count of zero.

Events use the GitHub user ID of the connector. A change to the login has no effect. Commits use the linked author and the history time (`committedDate`, the committer time). The server uses the full commit ID to remove duplicates across branches. Each commit has `type: commit`, a seven-character `shortId` and the first line of the message in `subject`. A pull request by this author can have an `opened` event at creation and a `merged` event at merge, regardless of who performed the merge. Each has `number` and `title`. All events have a UTC `time` and a GitHub `url`. Events start with the earliest time. Subjects and titles have a limit of 256 characters.

The server reads the default branch and the first 20 branch names in alphabetical order. Only current branch histories in this repository can supply commits. This excludes commits reachable only from deleted branches, tags or forks. Bots, other accounts and co-author trailers do not qualify. The server makes no requests for additional pages. The `incomplete` array identifies possible omissions in the returned histories and pull requests.

| Value           | Limit                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `branches`      | GitHub reported more branch names.                                                                                            |
| `history`       | A branch target is absent or GitHub reported more than the first 20 commits in a branch history for the interval.             |
| `unlinked`      | GitHub could not link a commit author to a user ID. This can occur with an unlinked email address.                            |
| `pull_requests` | GitHub reported more than 100 pull requests. The query selects the 100 most recently updated pull requests across all states. |

If the installation lacks a required grant from the last successful check, the server runs one full access check. If the check confirms the missing grant, activity gives `no_permission` and connection status gives `problem` immediately. The next activity read uses the recent check without a GitHub call. A GitHub permission event requires a new check immediately. Without an event, activity can report a restored grant as missing for up to ten minutes.

The server runs up to three reads at a time. The server stops new work after eight seconds. Each provider operation has a six-second limit. A GraphQL error or an answer above 512 KiB withholds that repository's result. The server never repeats its activity query.

With recent checks, each repository costs four REST calls and one GraphQL query. REST checks the installation, issues a token for that repository, checks the scope and revokes the token. **20 repositories cost 100 calls** (80 REST and 20 GraphQL). Each full access check adds six REST calls. With one check per repository, the total is 220. A denial or a concurrent change can require another check. The [saved list checks](#saved-repository-lists-implemented-g3-part-1) and installation pauses apply.

If a response during activity shows 20 or fewer remaining requests or points, the server stops new activity calls for that installation until reset. It uses one minute without a valid reset time and a maximum of one hour. Immediately before each token request and each activity query, the server checks the shared stop and the GraphQL budget for the installation. A stop or an exhausted budget gives `not_read`, even if another request set the limit. A client disconnect or the eight-second limit stops new projects, token requests, scope checks and queries. A token request already in progress keeps the original six-second operation limit, including the response body. If the token arrives after the stop, the server skips the scope check and immediately tries to revoke the token. Revocation has a separate one-second limit. Cleanup can extend the response time beyond eight seconds.

## Connection status (Implemented)

Use `GET /api/v1/connection-status` with a browser session. Add `?workspaceId=<UUID>` to select one accessible workspace. Omit it for all accessible workspaces. This read makes no GitHub request. It does not update the session, repair membership or write data. Both reads in this section and the activity section use `Cache-Control: no-store`.

### GitHub (Implemented)

`data.github.connections` lists up to 50 saved connections on active projects. The most recently updated project comes first. Each row gives the workspace ID (`workspaceId`), project ID, name, color, icon, state, reason, `verifiedAt` and `canCheck`. The time in `verifiedAt` is the start of the **last successful check** of access. The field is null if no time is available. The response gives no synchronization time.

If the request includes `workspaceId`, each GitHub row with verified access includes the saved repository name in `repositoryName`. The server omits this field for all other rows and for requests across workspaces.

If a full access check fails temporarily, the saved check stays unchanged. Status can still give `works` until the next successful check or access event. This can last at most 24 hours from the last successful check. A status request alone cannot correct the result.

Only this status read uses a 24-hour limit. The repository pages, lists and activity keep their ten-minute access rule. A check applies to the status only if it is at most 24 hours old and its saved permissions match the connection revision. A request for a new check at or after the check time invalidates it. This includes `recheckAt` and a Team ownership change.

- `works` requires a valid check with Contents and Pull requests read access.
- `problem` indicates confirmed access loss, a changed binding or a valid check with a missing grant. Confirmed loss and a changed binding apply regardless of the check time. Loss reasons follow the repository state rules.
- `unknown` applies in all other cases. This includes an expired or invalidated check with a missing grant. The reason is null.

`canCheck` indicates that this user can use **Check access** on the repository page. The same action checks access again when the user starts it. A Team Member or Viewer always gets `false`.

The totals include connections beyond the list limit. `total`, `problems` and `unknown` count all connections, problems and unknown states. `checkableUnknown` counts only unknown connections with `canCheck` set to `true`. `oldestCheckAt` gives the earliest check time among working connections. It is null if none qualify.

### Herdr (Implemented)

`data.herdr.devices` lists up to 50 of the user's own Personal devices, newest first. A Team selection gives no devices. The list and both totals exclude revoked devices. The device page still shows them. Each row has `id`, `name`, `online` and `lastHeartbeatAt`. The last heartbeat can be null. As in monitoring, a device is online only if its saved heartbeat is less than 90 seconds old. The counts `total` and `online` include devices outside the list. A recent heartbeat does not prove a continuous connection. The server has no live socket state for `Connected`.

## GitHub repository connection (Implemented, v0.3 first slice)

Use `/api/v1/workspaces/{id}/projects/{projectId}/github-repository` with a browser session for the Personal workspace owner. For the pilot, only the configured workspace can verify a repository. The pilot uses the configured installation and repository. For saved App connections, see [Personal connections](#personal-github-app-connections-implemented-g2) and [Team connections](#team-github-app-connections-implemented-g5-part-1).

- `GET` reads the saved state. It makes no GitHub request.
- `POST` takes `action` and the current slot `revision`. Use `preview` to review the repository. Send the returned `confirmation` with `connect`. Use `check` to verify a saved connection or `disconnect` to clear it. Disconnect also works offline and on archived projects.
- A stale revision gives `409 CONFLICT`. Read the current state before you try another change. A temporary verification failure gives `503 SERVICE_UNAVAILABLE` and keeps the saved state. A check that confirms access loss removes the link from the saved state.

Refer to [GitHub repository pilot](github-repository-pilot.md) for configuration and recovery.

### GitHub list items and linked work (Implemented, G7)

For pilot and saved App connections, pull requests and issues include `createdAt` and `updatedAt`. Times use UTC. Issues also include `author` with the GitHub `login` and `type` (`user` or `bot`). For issues and pull requests, GitHub type `Bot` gives `bot`. All other account types give `user`. A missing author or an invalid login gives null.

Pull requests include `headBranch`, `baseBranch` and `isFork`. The branch names use the [attachment branch rules](github-attachments.md#slice-1--storage-and-export-implemented-in-the-repository). Different head and base repository IDs give `isFork: true`. Equal IDs give false. A missing or invalid value gives null for that field only. For example, a deleted head repository can leave a valid branch name. These fields use the existing GitHub REST responses.

Each pull request, issue, branch and commit in `data.items` includes `linkedWork`. The server reads it in the final access check after GitHub responds. This check uses one SQL statement for the page. A database failure gives HTTP 500. The server requires an active project and the same access as for the list. See [Team GitHub items](#team-github-items-implemented-g5-part-2).

- `tasks` contains up to five tasks. Each entry has `id`, `title`, `status`, `archived`, `linkId` and `canRemove`. Only a task on a pull request includes the link's `revision`. Send this value in the DELETE request to remove the link. All current Members can see task links. The Owner and the assigned Member can remove a link, including a link on an archived task.
- `sessions` contains up to five completed timer sessions. Each entry has `id`, `stoppedAt`, `gitContext`, `linkId` and `canRemove`. The Git context is the snapshot at timer start or null. Only the Owner and the Member who started the timer can see and remove the link.
- Both arrays use descending link ID order. `hasMoreTasks` and `hasMoreSessions` are true only if more visible links exist. A hidden session has no effect on the response. A removed link has no entry.

The server matches active links in the same workspace and project. A task PR link stores only the canonical URL. It must match the URL for the current verified repository name and PR number after conversion to lowercase. A rename or transfer that changes this URL stops the match. The old URL stays on the task. If another repository uses the old name, the URL alone cannot distinguish the two repositories.

A session PR link must match the repository ID, owner account ID and PR number. An older pilot link without an owner account ID has no match. Attachments must match both IDs, the kind and the exact issue number, branch name or commit SHA. A rename preserves these matches. A transfer to another account stops them. A Team ownership transfer stops list access until the new Owner reconnects. A connection to the same repository and account can show the links again.

### GitHub pull request details (Implemented, G6a)

Use `GET /api/v1/workspaces/{id}/projects/{projectId}/github-repository/pull-requests`. Use a browser session for the Personal Owner or a [current Team Member](#team-github-app-connections-implemented-g5-part-1). The project must be active. Send the verified connection's `revision`. Send each parameter only once.

- `page` is an integer from 1 to 50. The default is 1.
- `state` accepts `open` (default), `closed` or `all`. GitHub includes merged pull requests in `closed`. It has no filter for merged pull requests alone. An invalid or repeated value gives 400.
- A 200 response contains `data.items`, `data.hasNext`, `data.limitReached` and `data.reviews`. If GitHub has more items after page 50, `hasNext` is false and `limitReached` is true. Each page has up to 20 items in descending order of creation time. Keep the same state on the next page. The list can change between requests.

In addition to the [G7 fields](#github-list-items-and-linked-work-implemented-g7), each item has `number`, `title`, `url`, `draft`, `state`, `mergedAt`, `closedAt` and `headSha`. Times can be null. A merge time gives the item state `merged`. Other states are `open` and `closed`. Drafts use the same state filter. A new task or session link still requires an open pull request.

- `headSha` is the full ID of the last commit. Use it to read the [CI status](#github-ci-status-implemented-g6d). It is null if GitHub gives no usable ID.
- `author` has a `login` and a `type` of `user` or `bot`. A deleted author gives null.
- `labels` gives up to ten names and colors. Each color has six hexadecimal digits or is null. `labelCount` gives the total.
- `reviewers` gives up to ten entries, with requests first. Each has `login`, `type`, `requested` and `result`. For type `team`, the login is the team slug or name. The list omits unavailable identities, for example an unusual login or a review by an organization. It also omits the name of a secret team. The `reviewerCount` total includes them. Subtract the list length from the total for the number of other entries.
- A new request and an earlier review by the same reviewer share one entry. The entry keeps `requested: true` and the earlier GitHub review state in `result`. A null result means that the response has no opinion for this reviewer.
- With `reviews: "available"`, each `review` has the GitHub `decision`, `approvals`, `changesRequested` and `totalCount`. Counts use all latest opinionated reviews, including those outside the ten displayed entries. Zero is a valid count. A repository without a review rule can have a null decision even with approvals. Show approval only for the decision `APPROVED`.
- With `reviews: "unavailable"`, each `review` is null. The pilot skips the query. A failed, incomplete or invalid query also gives this response. An empty page of a saved connection also skips the query, but gives `available`. The server keeps the REST fields and requested reviewers.

A changed connection, access loss or missing Pull requests read permission gives 409. A temporary REST failure gives 503. See [saved repository lists](#saved-repository-lists-implemented-g3-part-1). Responses use `Cache-Control: no-store`. The pilot leaves the connection and manual links unchanged.

### GitHub commit authors and branch details (Implemented, G6b)

Use the same session, project and `revision` rules as for [pull requests](#github-pull-request-details-implemented-g6a). Append `/commits` or `/branches` to the repository path. The optional `page` is an integer from 1 to 50. Send each parameter only once.

**Commits.** The optional `branch` selects a branch. Without it, the list shows the default branch. Keep the same branch on the next page. An empty, repeated or invalid name gives 400. Git revision syntax, 40 hexadecimal digits and the prefix `refs/` are also invalid, because GitHub does not permit them in branch names. GitHub resolves the name. A tag or a short commit ID with the same name can answer if the branch does not exist. If a branch and a tag have the same name, the list can show the commits of the tag. GitHub does not document which one it uses. A short commit ID can possibly show a commit of a fork in the same repository network.

- Each item has `sha`, `subject`, `committedAt`, `url` and `author`.
- `author` has the `login` and the `type` (`user` or `bot`) of the GitHub account that GitHub links to the commit. Null means that no GitHub account is linked. The API never returns the name or email from the Git data. The subject is the first line of the commit message. It can contain any text of its author.
- If GitHub cannot show the selected branch, the server checks access. With good access, the request gives `409 CONFLICT` with the detail `github_branch_unavailable`. The connection does not change. Lost access gives `github_commit_access_lost`. The pilot verifies the repository in the same request, so it needs no second check. An empty repository gives an empty list.

**Branches.** The response keeps `names`. It adds `details` and one entry in `items` for each name, in the same order.

- Each entry has `name`, `isDefault`, `lastCommit` and `comparison`.
- `lastCommit` has the same fields as a commit item except for `linkedWork`. GitHub gives fewer linked accounts here than in the commit list. A commit of a bot can have a null author. A null `lastCommit` with available details means that the branch was deleted after GitHub made the list.
- `comparison` compares the branch with the default branch. `aheadBy` counts the commits that only the branch has. `behindBy` counts the commits that only the default branch has. Null means that GitHub gave no comparison for this commit, for example because the branches have no common history. Do not show null as zero. If the repository has no default branch, `comparison` is null in all entries. The details stay available.
- With `details: "unavailable"`, `isDefault`, `lastCommit` and `comparison` are null in all entries. The names stay complete. The pilot always gives this value. A failed, incomplete or invalid query also gives it. An empty page of a saved connection gives `available`.
- If the page has an existing branch and GitHub makes no comparison at all, the server treats the query as failed. It gives `details: "unavailable"` and writes the diagnostic with the stage `branch_details`. One missing comparison beside a good one stays null. A page is also unavailable if GitHub cannot compare any of its branches, for example because none has a common history with the default branch.

The names come from the REST list. The default branch flag, last commit and comparison come from one GraphQL query for the page, so an entry never mixes two states of a branch. See [saved repository lists](#saved-repository-lists-implemented-g3-part-1) for limits and access checks.

### GitHub issue labels and assignees (Implemented, G6c)

Use the same session, project and `revision` rules as for [pull requests](#github-pull-request-details-implemented-g6a). Append `/issues` to the repository path. The optional `page` is an integer from 1 to 50. Send each parameter only once. There is no filter. The pilot gives the same fields as saved connections.

A 200 response contains `data.items`, `data.filteredPullRequests`, `data.hasNext` and `data.limitReached`. GitHub includes pull requests in this list. The server removes them and gives their count in `filteredPullRequests`.

- Each item has `number`, `title`, `state` (`open` or `closed`) and `url`.
- `labels` and `labelCount` follow the same rules as for pull requests: up to ten names and colors, and the total. If GitHub gives a label only as text, the color is null. A label without a usable name has the name `Untitled label`.
- `assignees` gives the `login` and the `type` (`user` or `bot`) of up to ten assignees. `assigneeCount` gives the total. An unavailable identity, for example an unusual login, counts but has no entry. Subtract the list length from the total for the number of other assignees.

An unusual label or assignee does not affect the other fields. If the labels or assignees of an issue are not a list, the request gives 503. A null or missing assignee list gives an empty list with the count 0. The server ignores these fields of a pull request. The labels and assignees come from the same GitHub request as the issues.

### GitHub CI status (Implemented, G6d)

Use `GET .../github-repository/ci-status?revision=<n>&sha=<list>` to read if CI passed, failed, is running or does not exist. Use the same session, project and `revision` rules as for [pull requests](#github-pull-request-details-implemented-g6a). The request changes nothing on GitHub. The four lists do not contain the CI status and do not wait for it.

- `sha` takes 1 to 20 different full commit IDs in lowercase, with commas between them. Send the parameter only once. An invalid ID, the same ID twice or more than 20 IDs give 400.
- Use the IDs that the lists give: `headSha` of a pull request, `lastCommit.sha` of a branch and `sha` of a commit.

A 200 response contains `data.status` and `data.items`. With `status: "available"`, there is one item for each commit in the order of the request. Each item has `sha` and `ci`.

- `ci` is null if GitHub does not know this ID or if it is not the ID of a commit.
- `ci.state` combines the checks and the commit statuses. GitHub decides it. The server does not calculate a state of its own, so the state can differ from the counts.

| `state`   | Meaning                                                                         |
| --------- | ------------------------------------------------------------------------------- |
| `none`    | GitHub has neither a check nor a status for this commit. This is not a success. |
| `pending` | GitHub waits for a result (`PENDING` or `EXPECTED`).                            |
| `success` | `SUCCESS`                                                                       |
| `failure` | `FAILURE`                                                                       |
| `error`   | `ERROR`                                                                         |

`ci.counts` gives `total`, `passed`, `failed`, `pending` and `skippedOrNeutral`. It counts check runs and commit statuses together. Both use this mapping:

| Count              | GitHub values                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `passed`           | `SUCCESS`                                                                                   |
| `failed`           | `FAILURE`, `ERROR`, `ACTION_REQUIRED`, `CANCELLED`, `STALE`, `STARTUP_FAILURE`, `TIMED_OUT` |
| `pending`          | `EXPECTED`, `IN_PROGRESS`, `PENDING`, `QUEUED`, `WAITING`                                   |
| `skippedOrNeutral` | `NEUTRAL`, `SKIPPED`, `COMPLETED` (a check that ended without a more specific result)       |

`counts` is null if GitHub gives a value that is not in this table or if the numbers do not agree with the total. The state stays. Do not show null as zero.

With `status: "unavailable"`, `items` is empty and the CI status is not known. The pilot always gives this value without a GitHub request. A failed, incomplete or invalid query, a time limit and a GitHub limit also give it. One unusable commit makes the complete answer unavailable. Show "CI unknown", never `none`. The server uses this value and not 503 because it confirmed the access at this point. Only the CI result is missing. If the server cannot confirm the access, the request gives the same errors as a list. For a 503, also show "CI unknown". Neither answer changes the connection.

The request needs Contents, Checks and Commit statuses read access. If one is missing, it gives `409 CONFLICT` with the detail `github_ci_permission`. Lost access gives `github_ci_access_lost`. The response contains no names, links, descriptions or logs of checks. See [saved repository lists](#saved-repository-lists-implemented-g3-part-1) for access checks and limits.

**Not verified.** GitHub documents the permissions of the REST endpoints for checks and statuses, but not those of this GraphQL field. The live test must confirm that these three permissions are sufficient.

### Link an open pull request to a task (Implemented, v0.3)

Use `POST .../tasks/{taskId}/pull-request-links/from-github`. Send `number`, `connectionRevision`, and `creationKey`. A new request needs a browser session, a current verified connection, an active project, and an open PR in the connected repository. The server derives the canonical URL. It saves a normal task link with no label. Manual URL requests keep their existing format.

An exact retry reads the creation receipt with current workspace and task authorization. The PR can be closed and the repository can be disconnected. A removed link returns a conflict. A stale connection, missing permission, or unavailable PR also returns a conflict. A temporary provider failure returns `503 SERVICE_UNAVAILABLE`. A pilot request leaves the connection unchanged. For a saved App, a full check can confirm loss.

## Herdr device routes (Implemented, v0.7 slice 3)

- `GET /api/v1/workspaces/{id}/herdr-devices` lists all devices of the signed-in Personal owner, including revoked devices. Each item includes `id`, `name`, `createdAt`, and `revokedAt`. An unnamed device has `name: null`. Earlier servers omit the field. This request does not extend the session or repair the Personal setup.
- `POST /api/v1/workspaces/{id}/herdr-devices` requires the permitted Origin and `{"enroll":true}`. To add a name, send `{"enroll":true,"name":"Desk"}`. HTTP 201 returns the device fields and `credential`. Save the credential on the selected device. The response has `Cache-Control: no-store`.
- `PATCH /api/v1/workspaces/{id}/herdr-devices/{deviceId}` requires the permitted Origin and the current Personal owner session. Send `{"name":"Desk"}` to set the name or `{"name":null}` to clear it. HTTP 200 returns the device fields. You can rename your revoked devices. If two changes overlap, the last committed change applies.
- The server rejects control characters, line breaks and bidirectional control characters before it trims the name. The trimmed name must contain 1 to 60 Unicode code points. New names must include a visible base character. Earlier names remain readable. Different devices can have the same name. To show names with monitoring data, match the device IDs. If the device or its name is missing, show the ID.
- `DELETE /api/v1/workspaces/{id}/herdr-devices/{deviceId}` requires the permitted Origin and `{}`. It revokes that device. A retry returns the saved revocation time.
- `POST /api/v1/herdr/intake` accepts a device bearer credential and a version 1 JSON submission. Send no cookies or query parameters. The body limit is 96 KiB and the read deadline is 2.5 seconds. A batch has at most 256 observations. Use `baseline`, `observations`, `heartbeat`, or `gap`. The service allows 600 intake requests per minute in one shared counter and 90 requests per minute per authenticated device. The minute starts at a UTC minute boundary.
- Each reading requires `provider` with value `herdr` or `herdr-core`. A submission with an unknown provider or more than one provider gives HTTP 400 `VALIDATION_ERROR`. The first reading sets the provider for the stream, even after an empty baseline. A change in that stream gives HTTP 409 `CONFLICT`. A new stream on the same device can use the other provider. Both providers share all limits and replay checks.
- HTTP 204 acknowledges a new submission or a retry with the same normalized content. HTTP 409 `CONFLICT` indicates a conflict with the saved receipt or stream, reuse of an accepted observation ID in a new receipt for the same device binding, or a send time outside the allowed interval. The server rejects the complete submission when an observation ID already exists. This also applies to an observation with the same content in a new receipt. A retry of the original receipt with the same normalized content still returns HTTP 204. Errors use the standard fixed envelope. Clients can send `Herdr-Baseline-Bound: 1` to request the minimum baseline time check. For a new baseline with this header before the accepted device time or stream bound, HTTP 409 includes the `Herdr-Minimum-Baseline-At` response header. The UTC timestamp has millisecond precision. The minimum is the later of the previous stream start plus one millisecond and the greatest accepted device time. A conflicting durable state can increase this minimum by one millisecond. The server rejects the complete baseline. Send a new baseline from a fresh inventory at or after this time. The send time must still be within the server interval of 60 seconds behind to five seconds ahead. Other conflicts can omit the header. Earlier clients can omit the request header to keep the previous stream rules. [Stream rules and credential use](v0.7-herdr.md#personal-device-enrollment-and-outbound-intake-implemented-v07-slice-3)

## Durable agent sessions (Implemented, B2 part 1)

The server accepts two forms of version 1 submissions. Connectors in legacy mode use the original form. In that form each stream has separate session counts and links. The server does not combine old records. The monitor response and the MCP tools keep their existing fields.

For durable sessions, use these rules.

1. Send `durableSessions: true` on each complete baseline. Include it for an empty inventory. Use a new stream for each change to the set of agents.
2. Include `slotId` in each baseline and incremental reading. Use 64 lowercase hexadecimal digits from a keyed hash on the device. Use a random lowercase UUIDv4 for `agentSessionId`. Keep that ID only while local evidence identifies the same run.
3. Include each present session and slot only once in the baseline. Use the same slot, agent type and provider for the full session. Send incremental readings only for sessions in this baseline.
4. To report exits, include an optional `endedSessionIds` array on the baseline. Use up to 256 distinct session UUIDs that the device has already submitted. Repeating an exit is safe. A replacement in the same slot ends the earlier session automatically. An omitted agent can return with the same ID if it has no replacement or recorded exit.
5. Set `gapBeforeBaseline` to true after a restart or loss of coverage. Send a heartbeat after the baseline. Use the baseline time header for clock recovery. The server enforces the device time bound for durable baselines even without the header.
6. Increase observation times across inventory changes. For a continued session, a different known state must have a later time than the last ordered reading. A tie can repeat the same state or report `unknown`. Send `Herdr-Baseline-Bound: 1` to get the minimum time for the proposed inventory on a time conflict. After HTTP 409, wait until `Herdr-Minimum-Baseline-At` if present. Send a fresh inventory with new IDs for the stream, submission and observations.

HTTP 400 indicates an invalid format. HTTP 409 indicates a conflict with stored identity, duplicate slots or sessions in a baseline, or a session limit. Each device can have 256 open sessions and 65,536 stored sessions. Missing sessions occupy open slots until an exit or replacement. The server keeps ended IDs and refuses reuse. At the storage limit, known open sessions can continue. A new enrollment starts a separate history. The 96 KiB body limit still applies.

## Agent session links (Implemented, C server)

Check the baseline alternative in `components.schemas.HerdrSubmissionInput.oneOf`. Require both `properties.durableSessions` and `properties.observations.items.properties.projectId` before sending a proposal. On older servers, omit the proposal. Set `durableSessions` to true. Each baseline reading can include one optional `projectId` (UUID). Omit it for ambiguous matches and incremental readings. Send no local selection data. Check the size of the serialized baseline. If it exceeds 96 KiB, remove all proposals before you save the request for retry. Keep all readings and exits. Repeat the exact request on a retry.

Only a new session can receive an automatic link. The project must be open in the device owner's Personal workspace. If the project is unavailable or locked, intake returns the usual acknowledgment. It gives no selection result. The first manual link replaces the automatic link. A duplicate manual link gives HTTP 409. Removal is permanent for automatic selection.

Use the first stream ID for a stored durable session, including an ended session. The current stream ID also works for a present session. Other streams can give HTTP 409. Legacy writes still require current coverage. The monitor returns the current stream ID for a present session and the first stream ID for an absent or ended session. It never returns a slot ID.

With `profiles=true`, durable associations can include `firstStreamId` and `origin` (`automatic` or `manual`). Match recent observations by device, first stream and session ID. Device session records and profile history can include `links` with the link ID, origin, target, label and archive flag. The default monitor and MCP formats stay the same.

## Agent profiles (Implemented, B3)

Use a verified Personal owner web session. The routes start with `/api/v1/workspaces/{id}/herdr-profiles`. Team workspaces, other accounts and missing workspaces give HTTP 404 `WORKSPACE_NOT_FOUND`. A missing profile or device gives HTTP 404 `NOT_FOUND`. Write requests require the permitted Origin and a JSON body. GET requests do not refresh the session or repair the Personal setup.

- `GET` returns all matching profiles in one response, up to 500. The default list contains only active profiles. The server sorts by the normalized name and then by ID. The value of `pagination.nextCursor` is always null. A `cursor` parameter gives HTTP 400 `VALIDATION_ERROR`. Use `archived=false` (default), `true` or `all`. To filter by role, set `role`. Each item has `id`, `name`, `role`, `revision`, `createdAt`, `archivedAt` and `liveSession`. The last field contains `deviceId` and `agentSessionId` or is null.
- `POST` creates a profile. Send `{"name":"Sol","role":"WORKER"}`. The role can be `ORCHESTRATOR`, `WORKER`, `REVIEWER` or `UNSPECIFIED` (default). For create and rename, use the device name character rules. Include a visible character. The server normalizes the name to Unicode NFC and trims it before it checks the limit of 60 Unicode code points. It compares the lowercase NFKC form for active name uniqueness and sorting. Greek final sigma (ς) and ordinary sigma (σ) stay distinct. The limits are 100 active profiles and 500 profiles in all. HTTP 201 returns the profile.
- `PATCH /{profileId}` requires the last `revision` and at least one of `name`, `role` and `archived`. Set `archived` to true to archive. Set it to false to restore. HTTP 200 returns the profile with a new revision. Archive releases the live session. It preserves all history. Restore checks the name and active limit.
- `DELETE /{profileId}` requires `{"revision":1}` with the current revision. HTTP 200 returns the ID. A profile with any assigned session requires archive.
- `GET /{profileId}/sessions` lists assigned sessions by first server acceptance time, newest first. Device ID and session ID break ties in descending order. Each item includes the assignment fields, provider, agent type, first baseline time (`startedAt`), server receipt time (`firstAcceptedAt`) and `ended`. Each session has both times.

Only the session list uses pages. Each response contains up to 20 sessions in `data`. Pass `pagination.nextCursor` as `cursor` for the next page. A null value ends the list. The cursor encodes the first acceptance time, device ID and session ID. It contains no profile name. An invalid format gives HTTP 400 `VALIDATION_ERROR`. The server checks access to the requested workspace and profile on every request. A changed cursor or a cursor from another profile can only change the position in the requested history.

Each request reads current data. An unchanged session appears exactly once, even if other sessions change or the owner renames the profile. A session that the owner assigns again between requests can appear twice or be absent.

### Session assignments (Implemented, B3)

The device list includes `profileSessions` when a device has open durable sessions. Use `GET /api/v1/workspaces/{id}/herdr-monitoring?profiles=true` to add profile data to readings and history observations. Do not combine this option with `deviceLimit`. Without it, the monitor keeps the installed MCP format. A null `profile` means unassigned. A profile contains its ID, name and role. A null `suggestion` means no suggestion. Legacy readings have neither a first stream ID nor an assignment revision.

An open session reserves its profile only while `releasedAt` is null. A move or archive saves the server time in `releasedAt`. The session keeps its `profile` as history up to that time. Later work has no profile. The release also increases `assignmentRevision`. An exit alone preserves the assignment for the complete run. A released predecessor can still supply a suggestion if its profile is active and free.

Send `POST /assignments` with the current `deviceId`, `agentSessionId`, `firstStreamId` and `assignmentRevision` of the durable session. Use one of these actions.

- Set `action` to `assign`. Include the active `profileId`. You can include `profileRevision` from the selected profile. If the revision changed, the server returns HTTP 409 `stale_profile` and saves no change. Assignment changes the label for the whole session. If the session has a release time, ask the owner before replacing its history. Send `"replaceHistory":true` only with that approval. This clears the release time. To move from another open session, include `moveFrom` with that session's `deviceId` and `agentSessionId`. A move releases the other session in the same transaction.
- Set `action` to `remove` to clear the assignment and release time for the whole session.
- Set `action` to `dismiss` to hide the suggestion for this session permanently. To check the suggestion before dismissal, send `profileId`, `profileRevision` and `previousSessionId` as for `confirm`. Send all three fields or omit all three. If the supplied values do not match the current suggestion, the server returns HTTP 409 `stale_suggestion` and saves no change. Dismissal does not assign a profile.
- For one to ten confirmations, send `{"action":"confirm","items":[...]}`. Put the four session fields in each item. Add `profileId` from `suggestion.profile.id`, `profileRevision` and `previousSessionId` from the suggestion. Compare `previousAgentType` with `agentType` before confirmation. If any suggestion changed, the server refuses the complete request.

HTTP 200 returns `items` in request order. Each result includes the four session fields with the new assignment revision and a nullable `profileId`. HTTP 409 `CONFLICT` returns the reason in `error.details[0].code`.

| Code                                                                  | Action                                                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `confirm_replace_history`                                             | Keep the history unless the owner confirms the change. To replace it, send `"replaceHistory":true`.    |
| `profile_busy_try_again`                                              | Try the request again. No change was saved.                                                            |
| `profile_in_use`                                                      | Read `error.details[0].path` as `["moveFrom", deviceId, agentSessionId]`. Ask the owner before a move. |
| `durable_session_required`                                            | Select a durable session with its original first stream ID. A legacy session cannot have a profile.    |
| `stale_profile`, `stale_assignment`, `stale_move`, `stale_suggestion` | Read the current data again.                                                                           |
| `profile_name_taken`                                                  | Select another name.                                                                                   |
| `active_profile_limit`, `profile_limit`                               | Archive an active profile or delete an unused profile as applicable.                                   |
| `profile_archived`, `profile_has_sessions`                            | Restore before assignment. Archive a profile with history.                                             |

## Herdr agent alerts (Implemented, D3)

Use the verified web session of the Personal owner. The [monitoring access rules](#herdr-monitoring-routes-implemented-v07-slices-45) apply. Device and project credentials have no access. PUT and PATCH require the permitted Origin and a JSON body. Requests do not extend the session or repair Personal setup.

The workspace routes start with `/api/v1/workspaces/{id}/herdr-alerts`. The time limit includes receipts exactly 720 hours old. Earlier receipts are outside the list, summary and read operation.

- `GET` returns up to 50 items, newest first by receipt time and then ID. Pass `pagination.nextCursor` as `cursor` with the same filters. A null cursor indicates the last page. IDs are decimal strings.
- Filter by `kind` (`attention`, `finished`, `error`), `state` (`current`, `resolved`, `historical`), `deviceId`, `agentSessionId` or `profileId`. The API includes legacy alerts with the same `agentSessionId`. Use inclusive UTC receipt times with milliseconds for `from` and `to`. Current alerts ignore these two filters within the 30-day limit. Use `state=current` for current alerts only.
- Each item includes `id`, `kind`, `state`, `observedAt`, `receivedAt`, `resolvedAt` (or null), `read`, the device ID, name and revocation flag, and the agent session ID, type and provider. The list and `profileId` filter keep the assigned profile for the whole run, except for alerts observed at or after a move or archive (`releasedAt`). The profile contains an ID and a name. The linked project also includes its color and icon. Each is null if unavailable. If several projects qualify, the first by project ID appears.
- `GET /summary` gives `unread` (0 through 100 or `"more"`), `current` (count) and `newestId` (null for an empty list). Only the unread count uses preferences.
- `PUT /read` accepts and returns `{"through":"123"}`. Use the ID of an alert you have seen. The operation marks that alert and all older alerts as read, including disabled kinds. Repeating it has no effect. An unknown, expired or foreign ID gives HTTP 404 `NOT_FOUND`.

Use `GET /api/v1/account/herdr-alerts` for preferences. The defaults are `{"attention":true,"errors":true,"finished":false}`. Send one or more of these booleans with PATCH to the same route. The response includes all three values. A change does not hide, remove or mark alerts.

The Personal export includes saved rows in `herdrAlerts.json` and the switches in `preferences.json`. See [alert states and limits](v0.7-herdr.md#in-app-agent-alerts-implemented-d3-api).

## Herdr history (Implemented, E2a)

Use `GET /api/v1/workspaces/{id}/herdr-history` with the Personal owner's web session. A missing workspace or membership gives `404 WORKSPACE_NOT_FOUND`. A member without the Owner role gets `403 FORBIDDEN`. A Team owner gets 404. The server does not refresh the session, repair the Personal setup, log the request or permit caching.

- `period` selects `day` (default), `week` (Monday through Sunday) or `month`. Supply a local `date` in YYYY-MM-DD format within the period. The default is today in the owner's time zone. The earliest permitted date is 13 months before today. Future dates are invalid.
- `groupBy` selects `agentType` (default), `profile`, `role`, `project` or `device`. The server applies all supplied filters together. The filters are `deviceId`, `profileId`, `projectId`, `role` and `agentType`.
- With `projectId`, only links to that project, its tasks or its work sessions count. The server selects linked devices before the device limit. Groups and lanes show only that project. Each linked session counts once. The result includes the whole session time in the selected period. Links do not show how to divide the time between projects. An unknown project ID or an ID from another workspace gives an empty result.
- Use `detail=true` only for a day. The default omits detail.

The response gives `period`, `timeZone`, inclusive local dates `from` and `to`, and the UTC check time `asOf`. The period ends no later than today. The server uses UTC if the owner has no valid time zone. Saved dates keep their original limits. The server adds separate ranges for the same date after a zone change.

`totals` gives agent time in milliseconds in `workingMs`, `waitingMs` (Blocked), `idleMs`, `doneMs` and `noDataMs` (gaps between observations). Parallel agents each add their full time. The counts are `sessions`, `finishedTurns` and `attentionEvents`. Each session counts once per period even if it occurs on several dates. Each entry in `days` gives a `date`, `observed` and the same values. A date without matching data has zeros and `observed: false`.

Each entry in `groups` gives a `key`, `label`, `totals` and `days`. Current profile assignments and project links apply to saved dates. Archived profiles and projects have `archived: true`. A session counts in full for each linked project and once in the overall totals. A missing project or profile has the key `unassigned`. Time from profile release has no profile. The role group `unassigned` differs from the profile role `UNSPECIFIED`.

For detail, `lanes` gives the device, session ID, legacy stream ID, agent type, profile with release time and projects for each session. Each lane has ordered `intervals` with `state`, `start` and `end`, and `marks` with `kind` (`finished` or `attention`) and `time`. Times are UTC. If the server cannot reconstruct the day from raw readings, it returns `detailAvailable: false` and omits `lanes`.

The server reads up to 20 devices, with active devices first. It returns up to 50 groups and the longest complete lanes that fit (60 lanes and 3,000 intervals in all). An exceeded limit sets `truncated: true`. There is no cursor. Group and lane limits do not reduce totals. The device limit sets `complete: false`. Use `deviceId` to select one device.

The server first saves up to two finished days per device. It calculates up to two more dates per device without saving them, newest first. Missing coverage sets `complete: false`. The `incomplete` list gives each affected `date` and `reason`. For `pending`, the next request continues the saves. For `tooLarge`, the day or its earlier evidence exceeds the [receipt limits](v0.7-herdr.md#history-reader-implemented-e2a).

## Herdr monitoring routes (Implemented, v0.7 slices 4–5)

Each route starts with `/api/v1/workspaces/{id}/herdr-monitoring`. Use a browser session with current Personal owner access. Write requests require the permitted Origin. GET requests do not extend the session or repair the Personal setup. A missing workspace or membership gives `404 WORKSPACE_NOT_FOUND`. A member without the Owner role gets `403 FORBIDDEN`. These checks also apply to the device list.

- `GET` returns the server check time, device freshness, current stream observations, recent history, and saved links. Each entry in `readings` and each `observation` in `history` includes `provider` (`herdr` or `herdr-core`). Each device also includes a recent activity summary and current attention notifications. Each activity total by agent type and by project includes `finishedTurns`. This integer counts observed changes from Working to Done. It gives no information about the result. The server cannot distinguish an interrupt that the program reports as Done. The migration adds no marks to earlier receipts. Clients accept responses from earlier servers without this field. Counts of observations, attention events and finished turns use the latest 256 submissions of the hour. Both the receipt time and the reading time must be in that hour. `activity.limited` is true if the hour has more submissions or the server cannot confirm the earlier state within the [read limits](v0.7-herdr.md#recent-observed-activity-and-attention-implemented-v07-slice-5). Durations can then be shorter than the actual time. `readingsTruncated` indicates that the device has more than 256 agent states. `attentionTruncated` indicates that more alerts follow the current page. Each device starts with its newest alerts. Send the device's `olderAlertCursor` as `olderAlerts` or its `newerAlertCursor` as `newerAlerts`. Use one cursor per request. A cursor applies to one device. For legacy streams it applies only to the same stream. A durable cursor can continue across streams while the same boundary alert remains live under continuous coverage. The next cursors identify the current stream. A gap, an unrelated stream or a missing or expired durable boundary restarts the list at the newest alerts. Each page contains up to 20 alerts. If a durable request finds no newer alerts, it returns the newest page. If it finds no older alerts, it returns the adjacent page with the boundary alert. The restart notice appears only on the web page.
- Use `GET ?projectId={projectId}` alone. The server first selects agents with a link to this project, one of its tasks or one of its work sessions. It matches the first stream for durable sessions and the current stream for legacy readings. The result gives `checkedAt` and up to 20 devices with matching agents. Each device has its ID, stream ID, last heartbeat, freshness, coverage and up to 256 readings. Readings include the profile or `null`. The result includes up to 50 project links for these readings. The flags are `devicesTruncated`, `readingsTruncated` per device and `associationsTruncated`. The result omits activity totals, alerts, event history and suggestions. An unknown project ID or an ID from another workspace gives empty device and link lists.
- `GET /targets` lists active targets by `type`. Use `project`, `task`, or `workSession`. The optional `search` matches the target label. For a project or task, it also matches the displayed reference. A bare UUID matches only the exact target ID. For the reference match, the server replaces each sequence of whitespace characters with one space and removes spaces at the start and end of both values. The optional `page` starts at 1. Each page contains up to 20 targets.
- `POST /associations` accepts `agent` with `deviceId`, `streamId`, and `agentSessionId`. Send `target` with `type` and `projectId`. Add `taskId` for a task or `workSessionId` for a work session. HTTP 201 returns the new link ID. HTTP 409 indicates a duplicate link or a source or target that is no longer eligible.
- `DELETE /associations/{associationId}` accepts `{}` and returns the removed link ID. A removed or inaccessible link returns HTTP 404. Archived targets give HTTP 409.

## External report routes (Implemented, v0.5)

- `POST /api/v1/reports` accepts a signed report for one configured project.
- `POST /api/v1/reports/status` gives the current task status and revision for one report. The route requires the status sync setting, a signature for the configured project and owner, and current owner access.

Refer to [the report intake and status sync procedure](v0.5-outbox.md#report-status-sync-implemented-locally) for request and response fields.

## Manual time entry routes (Implemented, v0.1 third slice)

Each route starts with `/api/v1/workspaces/{id}/projects/{projectId}/time-entries`. Access requires the actual workspace owner to have `OWNER` membership. The owner can read entries in archived projects. Only active projects permit writes.

| Method  | Path after `time-entries` | Request                                 | Result                         |
| ------- | ------------------------- | --------------------------------------- | ------------------------------ |
| `GET`   | None                      | Optional `limit` and `cursor`           | `200` with a page of entries   |
| `POST`  | None                      | `creationKey`, `startsAt`, and `endsAt` | `201` with the new entry       |
| `GET`   | `/{entryId}`              | None                                    | `200` with the entry           |
| `PATCH` | `/{entryId}`              | `revision`, `startsAt`, and `endsAt`    | `200` with the corrected entry |

- Send both instants in `YYYY-MM-DDTHH:mm:ssZ` format. A response also contains `id`, server-calculated `durationSeconds`, `revision`, `createdAt`, and `updatedAt`.
- Use a page limit from 1 to 100. The default is 20. Entries are in descending order by start time and ID. Use a cursor from the same project and workspace.
- The API returns `400 VALIDATION_ERROR` for an end in the future or at or before the start. The API returns `409 CONFLICT` with detail code `overlap` for an interval that overlaps an entry in the same workspace. Adjacent intervals are valid.
- A repeated creation key in the same project, a stale revision, or a write to an archived project gives `409 CONFLICT`. For an archived project, the create response includes the detail code `project_archived`. Use the same key if you retry an unconfirmed create request. Read the list after a create conflict. Read the current entry after a stale correction. A correction with the current revision and the same instants, billing choice, task and description leaves the revision unchanged.
- The optional `billable` boolean defaults to false on creation. A correction without this field keeps the saved choice. The response has `billable: null` for an Unreviewed entry. `hasMissingRate: true` means that part or all of a billable entry has no rate. (Implemented, v0.1 sixth slice)

## Project timer route (Implemented, v0.1 fourth slice)

Use `/api/v1/workspaces/{id}/timer`. In a Personal workspace, access requires the actual owner with `OWNER` membership.

- `GET` returns the revision, state, project ID, name, color and icon, running start instant, closed work in seconds, and a database time sample. The idle response has no project or running instant. The paused response has no running instant.
- `PATCH` requires `action`, `revision`, and `requestKey`. Send `projectId` only with `start`. The available actions are `start`, `pause`, `resume`, and `stop`. The API returns the current state after a successful change or an exact replay of a successful request.
- Send the same body if the first response is lost. For a new change, send a new request key and the last read revision. After a conflict, read the current state. The API returns `409 CONFLICT` for stale revisions, illegal transitions, request key reuse with different input, overlaps, archived projects, or a clock that moved back during an unfinished timer.
- Manual creation and correction return detail code `timer_overlap` when an unfinished timer reserves the interval. An archive request returns `timer_unfinished` if that project has an unfinished timer.
- A stop can include `billable`. The default is false. Use the same billing choice when you retry the same request key. (Implemented, v0.1 sixth slice)

### Team timer access (Implemented, v0.4)

- Use the same timer route with a session cookie. Each current Team member can read and change their own timer in that Team.
- GET and PATCH return the revision, state, project ID, name, color and icon for the caller's timer. The same snapshot includes `serverNow`, `runningSince` and `recordedSeconds`. Only a running timer has a non-null `runningSince`. Add the whole seconds from `runningSince` to `serverNow` to the recorded seconds. Use zero for a negative difference. Paused and idle timers use only the recorded seconds.
- The app scopes the revision and request key to the workspace and caller. A retry of a successful request returns the caller's current state.
- Only a Team Owner can set `billable: true` when they stop their own timer. Team time entries, rates and earnings require Team ownership. Members can read [their own completed sessions](#team-github-items-implemented-g5-part-2).
- Use `GET /api/v1/workspaces/{id}/work-status/shared` with a current Team member session. The list includes only current members who share their status and have an unfinished timer on an active project in this Team. Each item contains `userId`, `name`, `state` (**Working** or **Paused**), and `project`. In either state, `project` is `null` unless the member also shares their project. With both preferences on, it contains `id`, `name`, `color` and `icon`. To select one project, filter the list by `project.id`.

### Terminal timer access (Implemented, v0.2)

- Use a project token in the Bearer authorization header. Do not send session cookies with it. An invalid bearer token fails authentication.
- Send `?projectId=<project-id>` with a bearer `GET`. The response has the revision and timer state, `projectMatches`, and `control`. It does not contain project identifiers, names, branch names, or timestamps. The state field keeps the original workspace-level timer contract. The CLI shows only the presence of a timer when the project does not match.
- For bearer `start`, send the project ID and Git context in the body. For bearer `pause`, `resume`, and `stop`, send `?projectId=<project-id>` and the existing action payload. A control token is required for these three actions. A bearer stop saves non-billable work.
- A successful bearer `PATCH` includes `replayed`. A replay confirms the original request and does not change the current timer. A bearer control request cannot replay a browser receipt or a receipt bound to another project.
- A signed-in owner can issue a token with `POST /api/v1/workspaces/{id}/projects/{projectId}/terminal-tokens`. Send `{"control":true}` for a control token. An empty object issues a read/start token. List and revoke tokens through the existing project token routes.

## Completed timer sessions (Implemented, S1)

Use `GET /api/v1/workspaces/{id}/projects/{projectId}/completed-timer-sessions` with a browser session. Append `/{sessionId}` to read one session. The Personal Owner or Team Owner can read all sessions in the project. A current Team Member can read only sessions that they started. A wrong scope or an inaccessible session returns `404`. Archived projects remain readable. Terminal tokens cannot read these routes.

- Linked list rows and the detail include `startedAt`, `workedSeconds` and `pausedSeconds`. These values come from the current linked entries. The first entry gives the start time. Only gaps between entries count as pauses. A stop during a pause adds no final gap.
- The detail includes `id`, `project` with `id` and `name`, the original `stoppedAt`, `linked`, `intervals` and `pauses`. Both arrays use `startsAt`, `endsAt` and `durationSeconds` in time order. With no linked entries, `linked` is false, both arrays are empty and the three calculated fields are null. The list omits these fields for unlinked rows.
- GET and PATCH return `canEditDetails`. It is true for the recorder in an active project. Only the Owner receives the UUID `entryId` for each interval. Use it to open the time entry. The session list omits both fields.
- Only Owner intervals include `billable`, `hasMissingRate` and `amounts`. Each amount has a currency and a decimal string. The server sums saved price segments by currency before rounding. Non-billable work has an empty amount list. The response omits person and rate data. Each Owner interval includes `invoice` (see [Invoice markers](#invoice-markers)).
- A time correction can change the intervals and gaps. A billing change can change the amounts. Neither operation changes the link or the original stop time. Entry requests cannot supply a session ID.

## Work session details (Implemented, S2)

Use a browser session. Send the exact Origin on writes. Project-only work remains valid.

- Select a readable task in the same workspace and project. A completed task is valid. An unknown, inaccessible or out-of-scope task returns `404`. A new selection of an archived task returns `409` with `task_archived`. You can keep or clear an existing archived selection.
- Send one line for `description`. The server rejects control characters, line and paragraph separators and bidirectional controls. It trims spaces at both ends and accepts up to 200 Unicode characters after trimming. An empty value becomes `null`.
- On timer start, optionally send `taskId` and `description`. These fields are outside the request receipt. The server never saves them in `ProjectTimerRequest`. A retry with the same key and transition returns the current timer and leaves later edits intact.
- Use `PUT /api/v1/workspaces/{id}/timer/details` with `{"revision":1,"taskId":null,"description":"Review changes"}`. Send all three fields. Use `null` to clear either detail. The timer must be running or paused. A different revision returns `409` with `timer_stale`. An idle timer at the requested revision returns `409` with `timer_state`. The revision stays the same. The last accepted replacement at that revision applies.
- The caller's Personal and Team timer responses include `task` with `id` and `title`, and `description`. Each can be null. An idle timer has two null values. Terminal requests must omit the fields. Terminal responses exclude them. A stop from any client or a membership removal saves the details once on the completed session and clears the timer. Zero seconds of work saves nothing.
- Completed session list and detail responses include `revision`, nullable `description` and nullable `task` with `id`, current `title` and `archived`. Use `PATCH /api/v1/workspaces/{id}/projects/{projectId}/completed-timer-sessions/{sessionId}`. Send the current `revision` and optionally `taskId` or `description`. Omit a field to keep it. Send `null` to clear it. A change increments the revision from its initial value of zero. Success returns the session detail. A stale revision or archived project returns `409`.
- Only the Personal Owner or the current Team member who recorded the session can change it. The Team Owner can read another member's session. A change by that Owner returns `403`. The same session is hidden from other members.
- Only the Owner responses for GET and PATCH of one time entry include `sessionId`. The value is the UUID of the completed session or `null` for a manual entry. The list and creation responses omit this field.
- Owner time entry routes return nullable `taskId` and `description`. Both are optional on manual creation and correction. Corrections still require both timestamps and the entry revision. Omitted details stay unchanged. Use `null` to clear a detail. For a linked entry both fields are null. Supplying either field on correction returns `409` with `session_entry_details`. Change the completed session instead.

## Work history (Implemented, S3)

Use `POST /api/v1/workspaces/{id}/work-history/search` with a browser session and the exact Origin. Send all filters and the cursor in an `application/json` object of up to 4,096 bytes. Use `{}` for the defaults. The server rejects unknown fields. The search only reads data and returns `200` on success. It needs no idempotency key. Keep search text out of request URLs and page addresses.

The Owner can read all work in the workspace. Other current Team members can read only their own work. The response has no recorder name or ID, GitHub links or agent links. An Owner session row shows an `invoice` only if one invoice claims every interval. A null value can also indicate a partial claim or several invoices. Read the session intervals to check each claim.

- Set `from` and `to` to local calendar dates in ISO format. Both dates count toward the limit of 366 days. The default for `to` is today. The default for `from` is 29 days before `to`. The server uses the time zone of the signed-in user. The range is one continuous span from the first instant of `from` up to but excluding the first instant of the day after `to`. Each page returns `data.from`, `to`, `timeZone` and `timeZoneFallback`. An unknown zone gives UTC and a true fallback flag.
- Combine `projectId`, `taskId` and `q` as necessary. A foreign or unknown ID gives an empty list. Set `q` to a literal part of the current task title or description. It ignores case. Supply 2 to 100 Unicode characters after trimming. The characters `%`, `_` and `\` have no special function.
- Only an Owner can send the JSON booleans `billable` and `missingRate`. The server accepts `true` or `false` for `billable` and only `true` for `missingRate`. Another Team member gets `403`. The filters apply to the complete row. A row with different billing flags or an unknown flag has `billable: null` and matches neither boolean. A missing rate on any billable interval matches `"missingRate": true`.
- Read up to 50 rows from `data.items`. The order is descending by `endedAt`, then by ID, with a session first for equal IDs. Send `data.nextCursor` as `cursor` with the same filters. A null cursor indicates the last page. A changed filter or an invalid cursor gives `400`. Each request reads a new snapshot.
- Each row has `kind` (`session` or `entry`), `id`, `project` with `id`, `name` and `archived`, nullable `task` with `id`, `title` and `archived`, and nullable `description`. A linked session counts once. Older sessions without linked entries have no recorded duration and do not appear. Their entries and manual entries appear separately. For a Team member without Owner access, the task and description of a separate entry are null. Search excludes these Owner notes.
- Only work inside the range selects a row. A pause alone cannot select a row. The first and last saved intervals give `startedAt` and `endedAt`. The complete row gives `workedSeconds`, `pausedSeconds` and `intervalCount`. Only `inRangeSeconds` excludes work outside the range. Use [session detail](#completed-timer-sessions-implemented-s1) for intervals and pauses. Unfinished timers are excluded.
- Only Owner rows include `billable`, `hasMissingRate` and `amounts` for the whole row. Each amount has a `currency` and a decimal string `amount`. Only saved price segments of billable intervals contribute. The server sums each currency before rounding.
- Only the first page includes `data.totals`. It gives `rows` and `inRangeSeconds` for all matching rows. Owner totals also include `hasMissingRate` and `amounts`. These totals use only the part of each price segment inside the range. The server rounds once per currency across all matching rows.

## Work history across workspaces (Implemented, Q4)

Send `POST /api/v1/work-history/search` with the same browser session, Origin and JSON body as [work history](#work-history-implemented-s3). Send `x-expected-user-id` to check the signed-in account. A mismatch gives `401`. The response uses `no-store`. Keep the search text in the body.

- Omit `workspaceId` to search all current memberships. Supply one workspace UUID to limit the search. A workspace without membership gives `404 WORKSPACE_NOT_FOUND`. The same account time zone, 30-day default and 366-day limit apply.
- Read up to 50 items in the same order across all workspaces. Each item includes `workspace.id`, `workspace.name` and `workspace.owner`. Only Owner rows include billing, amounts and an invoice marker. For these rows, `mixedBilling` is true if the saved billing decisions differ. If all decisions are unknown, `billable` is null and `mixedBilling` is false.
- Without `view`, each item has a `github` field. Manual entries and sessions without a saved target have `github: null`. The server reads only the visible sessions on this page. It ignores removed links and task attachments.
- The server selects the first available `kind` in this order — `PR`, `ISSUE`, `BRANCH`, `COMMIT`. For each kind, the newest attachment comes first. If no branch attachment exists, the server uses the branch from the timer start before a commit.
- Read `repositoryName` and the target's `number` (pull request or issue), `name` (branch) or `sha` (commit). The start branch has no saved repository name, so its `repositoryName` is null. The field `more` counts other distinct targets. A start branch and an attached branch with the same name count once. To open a target, use the session page. The search does not contact GitHub.
- Label billing filters and financial figures “Owned workspaces only”. With no workspace selection, either billing filter excludes all other workspaces. For a selected workspace without Owner access, either filter gives `403`.
- Each page includes `totals.rows` and `totals.inRangeSeconds` for all visible matches. Each element of `days` gives the local end `date`, `rows` and `inRangeSeconds` for the full group, newest first. A session can end after the selected range. Its group includes only the time inside that range.
- Only a search that includes an owned workspace returns `totals.owned`. It gives `billableSeconds`, `nonBillableSeconds`, `undecidedSeconds`, `noRateSeconds`, `amounts` and `hasMissingRate` for owned work in the range. Time without a rate is part of billable time. If `hasMissingRate` is true, the amounts are partial. The server sums saved prices and rounds once per currency.
- Send `nextCursor` as `cursor` with the same selection and filters. Each page uses a new snapshot. If `totalsKey` changes, load the first page again. A change to membership, role or ownership invalidates the cursor. The server returns `400 VALIDATION_ERROR` or, for a lost selection, `404 WORKSPACE_NOT_FOUND`. Both errors include the detail code `work_access_changed`. Clear the previous results. Do not expand a lost selection to all workspaces.

### Intervals and daily totals (Implemented)

Omit `view` for the list above. Set `view` to `"intervals"` or `"days"` for owned workspaces only. Both responses include `view` and `scope: "owned"`. A selected workspace requires Owner access. Other members get `403`. A caller without membership gets `404`.

- Select up to 42 local dates, including both limits. A longer range gives `400 VALIDATION_ERROR`. The same default range, account time zone and row filters apply.
- Each view counts the saved intervals of the matching rows. The server cuts each interval at the range limits and each local midnight. Pauses add no time. A skipped local date has zero seconds.
- Compare the sum with the list for the same selection and saved data. For owned workspaces, the sum equals `totals.inRangeSeconds`. If the list includes other Teams, use the sum of `billableSeconds`, `nonBillableSeconds` and `undecidedSeconds` in `totals.owned`.
- For `"intervals"`, read up to 50 `items` in ascending start order. Each item gives the local `date`, UTC `startedAt` and `endedAt`, `seconds`, row `kind` and `id`, `workspace`, `project`, `task`, `description` and the interval's saved `billable` decision. The end is exclusive. A row can have several items. Send `nextCursor` with the same view and filters until it is null. The list and interval cursors are not interchangeable.
- For `"days"`, omit the cursor. Read `totals`, `projects` and `otherProjects` as for [daily work](#daily-work-per-project-implemented-f5b). Each project also includes its `workspace` ID and name. The limit of 100 projects applies across all owned workspaces. The daily totals include all remaining projects.

## Tracked time per project (Implemented, P3)

Send `GET /api/v1/workspaces/{id}/project-figures` with the current Personal or Team Owner's web session. The server rejects tokens. A Team Admin, Member or Viewer gets `403 FORBIDDEN`. A caller without membership gets `404 WORKSPACE_NOT_FOUND`.

- Omit `projectId` to select all active and archived projects. More than 500 projects give `400 DEVELOPMENT_COST_REPORT_LIMIT`.
- To select projects, supply one `projectId` per UUID. For example, use `?projectId={firstId}&projectId={secondId}`. The server accepts up to 100 values, including duplicates. An empty value, an invalid UUID or more than 100 values gives `400 VALIDATION_ERROR`. Each matching project occurs once. The server omits unknown IDs and IDs from other workspaces.
- Read `data.timeZone` and `data.timeZoneFallback` for the Owner's time zone. If the saved zone is unknown, the server uses UTC and sets the flag to true.
- `data.ranges` gives the inclusive local dates `from` and `to` for `today`, `week` (Monday through Sunday) and `month` (the current calendar month). Both dates are null for `allTime`.
- Each item in `data.projects` has `projectId` and `trackedSeconds`. The latter contains `today`, `week`, `month` and `allTime`. Each total includes saved seconds from all workers. The server counts only the part of each entry inside the range. It excludes the first instant of the next day after `to`. Running timers add no time. A project without saved time has four zeros.
- Use the existing project budgets, uninvoiced work and development cost report routes for money.

## Daily work per project (Implemented, F5b)

Send `GET /api/v1/workspaces/{id}/daily-work?from=2025-01-01&to=2025-01-31` with a web session. The Owner can read all saved work in a Personal or Team workspace. Other current Team members can read only their own work. The server rejects tokens.

- Supply both local dates in ISO format. The limit is 92 days, including both dates. Invalid dates, a reversed range or a longer range give `400 VALIDATION_ERROR`.
- Set `projectId` to restrict the projects and all totals to one project. An unknown project or a project in another workspace gives empty project lists and zero totals.
- Read `data.from`, `to`, `timeZone` and `timeZoneFallback` for the range and the time zone of the reader. If the saved zone is unknown, the server uses UTC and sets the flag to true.
- The server splits each saved interval at the first instant of each local day. It excludes the first instant after the last day. Today includes only saved work. A running timer contributes no time until the server saves the entries.
- `data.totals` contains one item per date in ascending order, including days with zero seconds. Each item has `date` and `seconds`. Only Owners also receive `billableSeconds`, `nonBillableSeconds` and `undecidedSeconds`. The last field counts seconds with no billing decision. The three values add up to `seconds`.
- `data.projects` contains up to 100 projects with work. Each project has `id`, the current `name`, `archived` and `days`. The server sorts projects by total seconds in descending order, then by name and ID in ascending order.
- `data.otherProjects` contains the daily sums for all remaining projects. It is empty if all projects fit. This list and each project's `days` use the same fields and date order as `totals`. They omit dates without work. The daily totals include all matching projects, including the remaining projects.

## Time summary route (Implemented, v0.1 fifth slice)

Use `GET /api/v1/workspaces/{id}/time-summary`. Only the actual workspace owner with `OWNER` membership has access.

- Set `date` to select a local date and its Monday through Sunday week. The default is today in the owner's time zone. `timeZoneFallback: true` means that the reader used UTC because the saved time zone is unavailable.
- The response contains seven daily totals, a week total, project totals for the week and selected date, and entries for the selected date. Each entry has its original start and end and the seconds counted for the selected date. Archived projects appear with `projectArchived: true`. Timer intervals count after the stop operation saves the entries.
- Set `limit` to a number from 1 to 100. The default is 20 for each list. Use `projectCursor` for the value from `data.projects.nextCursor`. Use `entryCursor` for the value from `data.selectedDay.entries.nextCursor`. A null cursor marks the last page. The two cursors advance independently. All totals include every matching entry.
- Use a project cursor for the same workspace, time zone, and week. Use an entry cursor for the same workspace, time zone, and date. A cursor that is outside its scope or refers to an entry that no longer contributes gives `400 VALIDATION_ERROR`. Reload the first page when that occurs.
- Read `week.earnings` and `selectedDay.earnings` for complete workspace totals. Each project row has `weekEarnings` and `dayEarnings`. Each total gives `billableSeconds`, `noRateSeconds`, and `amounts`. A monetary amount is a decimal string in its specified currency. Each entry row gives the billing choice and whether the entry contains billable time without a rate. (Implemented, v0.1 sixth slice)

## Onboarding preference (Implemented, v0.8)

Send `PATCH /api/v1/account/onboarding` from the app origin with a verified browser session. Send `{"hidden":true}` to hide the checklist or `{"hidden":false}` to show it. The response gives the saved value in `data.hidden`.

## Data export (Implemented, v0.8)

- Use `GET /api/v1/account/export.zip` for the signed-in account. Use `GET /api/v1/workspaces/{id}/export.zip` for a workspace. Both require a browser session with a verified email address.
- The workspace route permits the current Owner or an Admin. An unauthenticated caller gets `401 UNAUTHENTICATED`. A member with a different role gets `403 FORBIDDEN`. A caller without membership gets `404 WORKSPACE_NOT_FOUND`.
- A successful request returns an `application/zip` attachment with `Cache-Control: no-store`. The filename is `devws-personal-export.zip` or `devws-workspace-export.zip`. `HEAD` checks access and returns the download headers. It uses no export quota.
- Each account can request up to three personal exports and three workspace exports per UTC minute. The workspace quota applies across all workspaces. An additional request gets `429 RATE_LIMITED`.
- The limit is 4,000,000 bytes for the ZIP file, or 20,000 JSON records across all files. The archive uses one database snapshot. The server checks the size of large fields before it reads them. If these fields exceed 4,000,000 bytes in one record, the server stops the export. It reads large records in smaller batches. The database transaction has a 20-second limit. If an export exceeds the ZIP or record limit, or a record exceeds the field size limit, the request gets `400 DATA_EXPORT_LIMIT` before the download starts.
- `manifest.json` contains `schemaVersion` (currently `1`), `exportedAt` (ISO 8601 UTC), `appVersion` (the web package version), `scope` (`personal` or `workspace`), and `counts` (JSON record counts by file basename). Each entity file is a JSON array. Dates use UTC. Decimals and 64-bit integers use JSON strings. CSV uses the same text-cell rules and line endings as the [timesheet CSV](#timesheet-csv-export-implemented-v06-first-slice).

See [Download your data](data-export.md) for export contents.

## Finance CSV files (Implemented, F6)

Use a browser session as the current Personal or Team Owner. Both downloads use UTF-8, CRLF, `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment` and `Cache-Control: no-store`. Text cells use the [timesheet CSV](#timesheet-csv-export-implemented-v06-first-slice) rules. An empty result contains only the header. If a limit is exceeded, the server sends a JSON error without an attachment.

Read `X-Time-Zone` and `X-Time-Zone-Fallback` for the time zone and fallback flag. For a date range, `X-Range-Start` and `X-Range-End` give the first and last dates.

### Cost report CSV (Implemented)

Send `GET /api/v1/workspaces/{id}/development-cost-report.csv?start=2025-01-01&end=2025-01-31`. Use the [development cost report](#development-cost-report-implemented-v06-sixth-slice) query and date rules. The file name is `development-cost-report-<start>-to-<end>.csv`. With `dates=local`, the name ends in `-local.csv`. The same 500-project limit applies. A larger result gives `400 DEVELOPMENT_COST_REPORT_LIMIT`.

Each row gives the project name, project ID, currency, tracked seconds, priced billable seconds, unrated billable seconds, billable amount, finalized invoice total, net paid, outstanding, budget and usage percentage. Each project has one row per currency. Only the first row of each project contains tracked seconds and unrated billable seconds. This lets you sum each column without counting the same seconds twice. A project without a currency has one row with zero priced seconds and empty currency, money and usage cells. Sum amounts only within one currency.

### Invoice CSV (Implemented)

Send `POST /api/v1/workspaces/{id}/invoices/search.csv` with the exact Origin. Use the [workspace invoice search](#workspace-invoices-implemented-f3) JSON body and sort order. Omit `cursor` and `limit`. The server rejects both fields. Keep search text in the body. If more than 10,000 invoices match or the complete UTF-8 file exceeds 4,000,000 bytes, the server returns `400 INVOICE_EXPORT_LIMIT` without an attachment.

Each row in `invoices.csv` gives the number, status, overdue flag, saved client and project names, currency, total, net paid, outstanding, UTC creation and finalization times, due date and invoice ID. A draft has status `draft`, an overdue flag of `false` and empty number, payment balance and finalization cells. A finalized invoice has status `unpaid`, `partially_paid` or `paid`. The file has no totals row. Amounts in different currencies stay separate.

## Timesheet CSV export (Implemented, v0.6 first slice)

Send `GET /api/v1/workspaces/{id}/timesheet.csv?start=2025-01-01&end=2025-01-31`.
Use a browser session. The server checks that the current user owns the requested Personal or Team workspace and has `OWNER` membership. A Team member without ownership gets `403 FORBIDDEN`. A user without membership gets `404 WORKSPACE_NOT_FOUND`. Requests without a session and requests with only a bearer token get `401 UNAUTHENTICATED`.

Give both dates in `YYYY-MM-DD` format, from `0001-01-01` through `9999-12-31`. The server includes entries that start at or after midnight UTC on `start` and before midnight UTC on the day after `end`. It sorts by start time, then by entry ID, with the earliest values first. Each saved entry has one row. An entry that crosses midnight keeps its full duration. Entries from archived projects are included.

| Column             | Value                                                                                                                                                                                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Project            | Current project name. The CSV puts the name in quotes and doubles each quote in the name. The export can add a leading apostrophe to prevent spreadsheets from reading the name as a formula. This applies to formula triggers after spaces or control characters and to leading tabs or line breaks. The decoded CSV value can contain this additional character. |
| Work date (UTC)    | Entry start date in UTC, in `YYYY-MM-DD` format.                                                                                                                                                                                                                                                                                                                   |
| Duration (seconds) | Full saved entry duration as an integer number of seconds.                                                                                                                                                                                                                                                                                                         |
| Billable           | `true` for an entry marked billable. All other entries give `false`, including entries saved before the billable field was added.                                                                                                                                                                                                                                  |

An empty range gives only the header row. The range can contain up to 366 calendar days and 10,000 saved entries. Invalid or reversed dates give `400 VALIDATION_ERROR`. If a limit is exceeded, the server gives `400 TIMESHEET_EXPORT_LIMIT` and asks for a shorter range.

The download uses `Content-Type: text/csv; charset=utf-8` and `Cache-Control: no-store`. The `Content-Disposition` header requests an attachment with the filename `timesheet-<start>-to-<end>.csv`.

## Envelopes (Implemented, v0.0.4)

Success:

```json
{ "data": {} }
```

A list response also has `pagination`:

```json
{ "data": [], "pagination": { "nextCursor": null } }
```

Error:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The request is not valid.",
    "requestId": "0194f1d2-7c3a-7b4e-9a51-3f2a1c0d9e8b",
    "details": [{ "path": ["id"], "code": "invalid_format" }]
  }
}
```

- `message` is a fixed text for each code (`ERROR_MESSAGES` in `@devws/contracts`). It never contains text from the request.
- `requestId` is the same value as the `x-request-id` response header.
- The response can include `details` for `VALIDATION_ERROR` and for a time entry overlap. Each item contains only the path and the issue code.
- An error response never contains a stack, SQL, a connection string, a host name or configuration values.

## Error codes (Implemented, v0.0.4 and v0.1 first slice)

| Code                     | HTTP status | Use                                                                                                                                |
| ------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `VALIDATION_ERROR`       | 400         | Path parameter, query, or request body is not valid                                                                                |
| `INVOICE_EXPORT_LIMIT`   | 400         | More than 10,000 invoices match or the file exceeds 4,000,000 bytes.                                                               |
| `TIMESHEET_EXPORT_LIMIT` | 400         | The export range exceeds 366 UTC calendar days, or the result exceeds 10,000 rows                                                  |
| `CLIENT_TOTALS_LIMIT`    | 400         | The workspace has more than 500 clients. See [Client totals](#client-totals).                                                      |
| `DATA_EXPORT_LIMIT`      | 400         | The export exceeds a size or record limit. See [Data export](#data-export-implemented-v08).                                        |
| `UNAUTHENTICATED`        | 401         | No session, a changed (tampered) session, an expired session, or signed out                                                        |
| `FORBIDDEN`              | 403         | Member without an allowed role, or project write without a trusted origin                                                          |
| `WORKSPACE_NOT_FOUND`    | 404         | Workspace does not exist or is outside the authorized scope                                                                        |
| `NOT_FOUND`              | 404         | Unknown route or project outside the authorized workspace                                                                          |
| `METHOD_NOT_ALLOWED`     | 405         | The route does not support the method                                                                                              |
| `CONFLICT`               | 409         | Reused creation key, stale revision, or edit to an archived project                                                                |
| `PAYLOAD_TOO_LARGE`      | 413         | The request body exceeds the byte limit.                                                                                           |
| `RATE_LIMITED`           | 429         | Request quota exceeded. See [Data export](#data-export-implemented-v08) and [Herdr limits](security.md#client-ip-implemented-v08). |
| `INTERNAL_ERROR`         | 500         | Unknown error                                                                                                                      |
| `SERVICE_UNAVAILABLE`    | 503         | Readiness check failed                                                                                                             |

The codes come from `ErrorCode` and `ERROR_STATUS` in `@devws/contracts`.

## Order of checks (Implemented, v0.0.4 and v0.1)

The handler does these steps in this order:

1. It makes the request context with the request ID.
2. On routes with authentication, it checks the session (`401`).
3. It validates the path parameters and the query (`400`).
4. On write routes, it checks the origin (`403`) and validates the body (`400` or `413`).
5. It runs the route function. The route function checks the workspace access (`404`, `403`).

Thus a caller without a session gets `401` also when the parameters are not valid. A caller without a session cannot find out which inputs are valid.

## Authentication (Implemented, v0.0.4)

`requireAuth(headers, options?)` returns the `Principal` of the request: `{ userId, authMethod: "session", sessionId }`. The principal never contains the session token. `authMethod` lets v0.2 add API tokens without a change to the routes.

- Better Auth checks the session on the server (`auth.api.getSession`). There is no session cookie cache, so each check reads the database. Sign-out and expiry have an effect immediately.
- When Better Auth refreshes the session (see "Sessions" in [docs/security.md](security.md)), the handler adds the new `set-cookie` header to the `/api/v1` response. Thus the cookie expiry and the database expiry stay the same.
- When the session is expired, or Better Auth cannot refresh the session (for example, the session is deleted during the refresh), Better Auth clears the session cookie. The handler adds this `set-cookie` header to the `401` response too.
- A changed (tampered) or unknown session cookie gives `401` without a `set-cookie` header. Better Auth does not clear the cookie in this case.
- A missing session or a `401` error from Better Auth gives `401 UNAUTHENTICATED`. All other errors give `500 INTERNAL_ERROR`. The integration tests cover the `401` error path of Better Auth (`apps/web/tests/integration/api-v1.test.ts`).
- When the database is not available, a request with a session cookie gets `500` (the session read fails), not `503`. Only `/api/v1/ready` returns `503`.

**Personal workspace repair:** after the session check, `requireAuth` checks with one read-only query if the Personal setup of the user is complete (`hasCompletePersonalSetup`). When a record is missing, it runs the idempotent bootstrap (`ensurePersonalWorkspace`). When the repair fails, the request fails with `500` (fail closed). The option `readOnly: true` skips the setup check, repair and session refresh. It also leaves expired session records in place. The server still checks the verified session and workspace access. Refer to [docs/database.md](database.md).

## Workspace authorization (Implemented, v0.0.4)

| Function                                                     | Result                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `requireWorkspaceMember(principal, workspaceId)`             | The membership (`WorkspaceAccess`: `workspaceId`, `userId`, `role`), read from the database |
| `requireWorkspaceRole(principal, workspaceId, allowedRoles)` | The membership when its role is in `allowedRoles`. Another role gives `403 FORBIDDEN`.      |

- A workspace ID that is not a UUID, a workspace that does not exist, and a workspace in which the caller is not a member give the same `404 WORKSPACE_NOT_FOUND` body. Only `requestId` is different. Thus a caller cannot find out which workspaces exist.
- On `/api/v1/workspaces/{id}`, the path schema rejects an ID that is not a UUID with `400 VALIDATION_ERROR` before the membership check.
- A workspace ID from the client is input. It is not authorization. The queries use the `workspaceId` of the returned `WorkspaceAccess`.
- Project list, detail, and creation check current membership and workspace type. Personal access requires the actual owner with the `OWNER` role. Team creation also requires the actual owner with the `OWNER` role.

## Pagination (Implemented, v0.0.4)

`GET /api/v1/workspaces` uses cursor pagination.

| Query parameter | Rule                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------ |
| `limit`         | Decimal number from 1 to 100. Default: 20 (`DEFAULT_PAGE_LIMIT`, `MAX_PAGE_LIMIT`).        |
| `cursor`        | The `nextCursor` value of the previous page. The value is opaque. Do not make it yourself. |

- The items are in the order of the workspace ID, from low to high. The IDs are UUIDv7, so this is the order of creation.
- `pagination.nextCursor` is `null` on the last page.
- A `limit` that is not valid, and a cursor that the server did not make, give `400 VALIDATION_ERROR`. The details do not contain the cursor value.
- The server ignores other query parameters.

## Query parameters (Implemented, v0.0.4)

- This rule applies only to routes that have query parameters. In v0.0.4, only `/api/v1/workspaces` has query parameters. The other routes ignore the query string, also a key that occurs two or more times.
- Each query parameter can occur once unless the route permits repeated values. A duplicate key without this permission gives `400 VALIDATION_ERROR` with the detail code `duplicate_parameter`. Example: `?limit=5&limit=500`.
- The detail `path` contains the key only when the query schema of the route has that key (for example `limit` or `cursor`). For other keys, the `path` is empty. Thus the response does not repeat a key that the client made. The details never contain a parameter value.

## Request ID (Implemented, v0.0.4)

- The server accepts an incoming `x-request-id` header only when its value is a UUID. It changes the value to lower case.
- For all other values, and when the header is missing, the server makes a new UUIDv7. Thus a client cannot put other text into the logs through this header.
- Each response from the `/api/v1` handler has the header `x-request-id`. Error bodies also have `requestId`.
- The `/api/auth` route also runs in a request context. Its responses also have `x-request-id`, and its log lines have the same `requestId`.
- Each log line of a request has the same `requestId`. Concurrent requests do not share a request context (`AsyncLocalStorage`).

## Caching (Implemented, v0.0.4)

Each response from the `/api/v1` handler has `Cache-Control: no-store`. The `/api/auth` route does not add this header.

## Health and readiness (Implemented, v0.0.4)

| Route            | Check                                                                                     | Failure                   |
| ---------------- | ----------------------------------------------------------------------------------------- | ------------------------- |
| `/api/v1/health` | The process runs. No database call. No environment variables are read.                    | None                      |
| `/api/v1/ready`  | The database reports a UTC session time zone in 2000 ms or less (`READINESS_TIMEOUT_MS`). | `503 SERVICE_UNAVAILABLE` |

- `/api/v1/health` returns `200` when the database is not available.
- The readiness check stops after 2000 ms. A database that does not answer cannot stop the request for a longer time.
- The connection pool stops a new connection after 5000 ms (`connectionTimeoutMillis`, `CONNECTION_TIMEOUT_MS` in `apps/web/src/lib/db.ts`). Thus requests do not wait in the pool without a limit when the database cannot be reached.
- pg stops the wait for a query result after 10000 ms (`query_timeout`, `QUERY_TIMEOUT_MS`). This limit is longer than the readiness timeout. Refer to [docs/database.md](database.md).
- A missing or invalid `DATABASE_URL` also gives `503`.
- The `503` body is the generic error envelope. It does not contain the database name, the host, credentials or the error message. The log line has the error class name and the safe code only.

## OpenAPI document (Implemented, v0.0.4)

`GET /api/v1/openapi.json` returns an OpenAPI 3.1 document. `buildOpenApiDocument()` in `@devws/contracts` makes it from the same Zod schemas that the handler uses. It uses the native Zod 4 function `z.toJSONSchema` (target `draft-2020-12`). The paths map is written in `packages/contracts/src/openapi.ts`. The project has no other OpenAPI dependency.

- The eight GitHub attachment operations use only `sessionCookie`. OpenAPI specifies the request byte limit and the redirect headers. The server also checks Git ref syntax, UTF-16 length and SHA characters.
- The security schemes `reportSignature` and `herdrBearer` apply to the report routes and Herdr intake.
- The security scheme `sessionCookie` is the Better Auth session cookie `better-auth.session_token` (with the `__Host-` prefix when `BETTER_AUTH_URL` uses HTTPS). The user, workspace, project, and rate routes use it.
- Each response has the header `x-request-id`. Each operation has a `500` response.
- The response schemas do not forbid unknown keys (no `additionalProperties: false`). A later version can add fields to a response. A client must ignore fields that it does not know.
- The JSON schemas describe field types and constraints. The server also checks rules that use more than one field, normalization, authorization, and saved data. For example, the server checks the order of time entry timestamps, the uniqueness of IDs after normalization, and Herdr observation order. Clients must use the runtime rules in the API documentation.

<a name="v1-stability-and-deprecation-policy-implemented"></a>

## V1 stability and deprecation policy (Implemented, v1.0 preparation slice 1)

- Keep `/api/v1` compatible with existing clients. Add operations, optional request fields, and response fields. Do not remove fields, routes, methods, or accepted values. Do not make a request field mandatory, change a field type or meaning, or change the meaning of an existing status code. Use a new API version for an incompatible change.
- Clients must ignore new response fields. Keep the error envelope `error.code`, `error.message`, `error.requestId`, and optional `error.details`. Keep the meaning and HTTP status of each existing error code. Clients use the code for decisions. Message text can change.
- To announce a deprecation, mark the operation as deprecated in OpenAPI. Add the date, replacement, migration steps, and planned sunset date to `CHANGELOG.md`. Send `Deprecation` (a structured field date, for example `@1767225600`) and `Sunset` (an HTTP date) with each response of the affected operation. Use `deprecationHeaders` in `apps/web/src/lib/api/deprecation.ts`.
- Give at least 180 days of notice before sunset. Keep the deprecated operation available during that interval. Remove a public v1 operation only in a new API version. No operation has a deprecation at this time.
- CI generates the OpenAPI document from the base commit and from the candidate. It checks operation, authentication, parameter, request, response, header, media type, and schema compatibility. New success codes on existing operations and changes to union alternatives need review. Schema changes that the check cannot prove are compatible need review. The check cannot identify a change of meaning in prose or in a runtime refinement. Review these changes by hand.
- For an exception, add a line `<!-- api-breaking-change-approved: sha256:<digest> reason -->` to `CHANGELOG.md`. Use the digest from the check. Include the reason and migration plan, if applicable. The digest identifies the reported contract differences. The base changelog must not contain an approval with the same digest. The owner must review each reported change before merge. A marker permits the CI check to pass. It does not permit a breaking v1 runtime change.
- Run `node apps/web/scripts/check-openapi.ts --base origin/main` from the repository root before review. The unit test reads every route module, checks its methods and authentication, and compares the published JSON schemas with the route validators. Shared `HEAD`, `OPTIONS`, and fallback responses apply as described below.

## Contracts package (Implemented, v0.0.4)

`@devws/contracts` (`packages/contracts`) contains the shared Zod schemas, the error codes and the OpenAPI document builder.

- It contains only Zod schemas, types and constants. It contains no server-only code, no database client, no credentials and no Node.js APIs.
- `apps/web` uses it through `workspace:*`. Next.js compiles it from source (`transpilePackages`).
- It uses the same `zod` version as `apps/web` (4.6.7). There is only one copy of Zod.

## Methods and unknown paths (Implemented, v0.0.4)

Each route exports handlers for `OPTIONS` and for unsupported methods. The handlers are in `apps/web/src/lib/api/fallback.ts`.

| Request                                 | Response                                                               |
| --------------------------------------- | ---------------------------------------------------------------------- |
| `HEAD`                                  | Next.js runs the `GET` handler and sends no body                       |
| `OPTIONS`                               | `204`, no body, with an `Allow` header                                 |
| Unsupported methods                     | `405 METHOD_NOT_ALLOWED` in the error envelope, with an `Allow` header |
| Path that no route has, with any method | `404 NOT_FOUND` in the error envelope                                  |

- The route `apps/web/src/app/api/v1/[[...path]]/route.ts` gets each path under `/api/v1` that no other route has. Examples: `/api/v1`, `/api/v1/unknown`, `/api/v1/me/extra`, `/api/v1/workspaces/{id}/extra`. It gives `404 NOT_FOUND` for all methods, also for `OPTIONS` and `HEAD`. The other routes have priority over it.
- These responses have `x-request-id`, `Cache-Control: no-store` and one `api.request` log line, as the responses of the handler.
- The default fallback handlers return fixed responses without a session check or a database query. Under `/api/v1/admin`, the server checks the current session and platform role before it returns a fallback response. The fallback handlers do not refresh a session and do not send `set-cookie`. The log line has no `userId`.
- The `Allow` header lists the methods the route supports. A route with `GET` also supports `HEAD`. All routes with a known path support `OPTIONS`.
- Each route needs an explicit `OPTIONS` handler. The automatic `OPTIONS` answer of Next.js lists each exported method in `Allow`, also `POST`, `PUT`, `PATCH` and `DELETE`.

The proxy returns `308 Permanent Redirect` for paths with a trailing slash, except `/`. It sends the security headers and a `Location` without the trailing slash. The response has no `x-request-id`. The proxy checks access to admin pages on the request without the trailing slash, before the page validates input or renders.

Next.js also answers a method that is not a standard HTTP method (for example `PROPFIND`) itself, before a route runs. The answer is `400 Bad Request` with an empty body. It has no error envelope and no `x-request-id`. This is also true for `/api/auth`.

## Authentication endpoint format (Implemented, v0.0.3)

The `/api/auth` endpoints keep the Better Auth body format: `{ "code": "...", "message": "..." }`, without the `error` envelope. Their codes are Better Auth codes (for example `SIGNUP_NOT_ALLOWED`, `INVALID_EMAIL_OR_PASSWORD`). Their generic server error is `500 INTERNAL_SERVER_ERROR`, not `INTERNAL_ERROR`. Refer to [docs/security.md](security.md).

## Request bodies (Implemented, v0.1)

The write routes check the session and path parameters first. A missing or invalid session gives `401 UNAUTHENTICATED`. The request must have an `Origin` header that equals the configured `BETTER_AUTH_URL`. A missing or different origin gives `403 FORBIDDEN`.

Send UTF-8 JSON with `Content-Type: application/json`. The body limit is 4,096 bytes for project, rate, and time entry writes. The limit for task writes is 65,536 bytes. The task limit fits all valid field values when each character uses a JSON escape. Extra fields, an invalid body and a different media type give `400 VALIDATION_ERROR`. A body above the byte limit gives `413 PAYLOAD_TOO_LARGE`. The response and logs contain no body text.

## Deviations from the plan

| Plan                                         | v0.0.4                                                                                                                                                                                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts` in v0.0.1               | Made in v0.0.4, together with its first users.                                                                                                                                                                                                                  |
| `requireAuth()` without arguments            | `requireAuth(headers)`. Route handlers pass `request.headers`. Tests can call it without a Next.js request scope.                                                                                                                                               |
| Unknown exceptions are logged with the stack | No error message and no stack are logged for any error. The log line has the error class name and the safe code only. This keeps the v0.0.3 rule (see docs/security.md).                                                                                        |
| No catch-all route and no `405` envelope     | Approved by the user as a narrow change: an unknown path gets `404 NOT_FOUND` and a wrong method gets `405 METHOD_NOT_ALLOWED`, both in the error envelope with `x-request-id`. `METHOD_NOT_ALLOWED` is a new error code. Refer to "Methods and unknown paths". |

## Financial history and client totals (Implemented, F5a)

Use a browser session as the current Personal or Team Owner. Both GET operations include archived projects. Both return `timeZone`, `timeZoneFallback` and `clientBasis`. An unknown time zone gives UTC and a true fallback flag. The server sends `Cache-Control: no-store`.

The `clientBasis` field identifies the client for each amount. For `estimated`, `currentProject` means the current client of the project. For invoice amounts, payments, reversals and balances, `savedInvoice` means the client ID on the invoice. A project change can separate the estimate from the invoice. Each amount is a decimal string in one currency. The server rounds each amount once.

### Financial history

Use `GET /api/v1/workspaces/{id}/finance-history?from=2025-01-01&to=2025-03-31&interval=month`. Supply both local dates and an `interval` of `day`, `week` or `month`. Both dates count toward the limit of 92 days for `day` and 366 days for the other intervals. A reversed or long range gives `400 VALIDATION_ERROR` with `reversed_range` or `range_too_long` for `to`. You can combine `projectId`, `clientId` and `currency`. A foreign or unknown ID gives no amounts and zero seconds.

The response repeats `from`, `to` and `interval`. The `periods` array gives the actual first and last dates of each period in order. Weeks start on Monday. The range can cut the first and last periods. Each period includes `noRateSeconds` for billable work without a price. A currency filter keeps these seconds.

The `series` array contains one item per currency with activity, in currency code order. Each item contains `currency`, `periods` and `totals`. The amount at each index uses the dates at the same index in the main `periods` array. Empty periods have zero amounts. Range totals use the original values. The sum of rounded periods can differ.

- `estimated` uses saved billable prices. Each second counts on its local day.
- `invoiced` uses the full invoice total on the local date of `finalizedAt`. Drafts do not count.
- `received` adds payments on their saved calendar date. It subtracts reversals on the local date of `recordedAt`. It can be negative. A payment on an older invoice counts in the payment period. The cost report calculates `netPaid` through the end date only for invoices finalized in its range.

### Client totals

Use `GET /api/v1/workspaces/{id}/client-totals` for all time. You can filter by `currency`. More than 500 clients gives `400 CLIENT_TOTALS_LIMIT`, also with a filter.

The server sorts `rows` by current client name, client ID and currency code. Renames keep the saved invoice name intact. Projects without a client form the last group with `client: null`. Each row includes the current `projectCount` for that group and the finalized `invoiceCount` for that currency. Each currency row repeats the project count. A group without figures has null for `currency` and `amounts`.

The `amounts` object gives `estimated`, `invoiced`, `received`, `outstanding` and `overdue`. All-time receipts exclude reversed payments. The outstanding and overdue amounts use the [workspace invoice rules](#workspace-invoices-implemented-f3).

## Uninvoiced work and lifetime budgets (Implemented, F4)

Use a browser session as the current Personal or Team Owner. Both GET operations accept an optional `projectId`. Each returns `data.projects` in project name and ID order. Each project includes `projectId`, `projectName`, `projectColor`, `projectIcon`, `projectLabel`, `duplicateName`, `archived` and the current `client` (ID and name, or null). The label follows the development cost report rule. Both reports include archived projects. An unknown or foreign filter ID gives an empty list. More than 500 matching projects gives `400 DEVELOPMENT_COST_REPORT_LIMIT`. The server sends `Cache-Control: no-store`.

### Uninvoiced work

Use `GET /api/v1/workspaces/{id}/uninvoiced-work`. An optional `clientId` selects projects by their current client. A project without a client can have ready work.

Supply both `start` and `end` as local dates for up to 366 days inclusive. Invalid, incomplete, reversed or longer ranges give `400 VALIDATION_ERROR`. Omit both dates for all time. The response includes `start` and `end` (both null for all time), `timeZone` and `timeZoneFallback`. An unknown zone gives UTC and a true fallback flag. The period starts at local midnight and excludes the start of the next day after `end`.

Only projects with work to show appear. Each item in `currencies` has a `currency` and these totals.

- `ready` gives seconds and amount for unclaimed billable entries that pass the invoice price checks.
- `draft` gives seconds, amount and the number of distinct draft invoices. A saved line claims its entry until discard. Finalized lines stay out of both totals.

The server checks prices for the full entry. Under `blocked`, `noRate` counts entries with missing or incomplete prices. `mixedCurrency` counts fully priced entries with more than one currency. Both give `seconds` and `entries` only. The report excludes unclaimed entries with a false or unknown billable flag.

For all time, drafts use saved line amounts. For a period, the server counts only work inside the period. It splits saved prices at the two limits. For a draft it starts at the saved line start and advances by each saved segment duration in order. A later correction or deletion cannot change the draft. The server rounds each amount once in its currency and returns a decimal string.

### Lifetime budgets

Use `GET /api/v1/workspaces/{id}/project-budgets` without dates. Each project with a budget shows the current `budget` amount and currency. The `used` amount includes all saved billable prices in that currency, including invoiced work. The `remaining` amount can be negative. The server rounds `usagePercent` as in the development cost report. A zero budget gives null. Each project also shows `otherCurrencies` with amounts by currency and `unratedSeconds`.

### Invoice markers

Owner reads of project time entries, completed session intervals and work history rows include `invoice`. An unclaimed entry has null. A claim gives `id`, `number` (null for a draft), `state` (`draft` or `finalized`) and `changed`. A different source revision sets `changed` to true. A session row shows one invoice only if it claims all intervals. Any changed interval then sets the flag. Otherwise the row has null. Read the session intervals for individual claims. Other roles and the personal export omit the key.

## Workspace invoices (Implemented, F3)

Use `POST /api/v1/workspaces/{id}/invoices/search` as the Personal or Team Owner. Use a browser session and the exact Origin. Send `{}` or the filters in an `application/json` body of up to 4,096 bytes. Keep search text out of URLs. The server rejects unknown fields. The request only reads data.

- Set `state` to `draft`, `unpaid`, `partially_paid` or `paid`. Use `"overdue": true` to select only overdue invoices. All filters apply together.
- Use `clientId` for the client saved on the invoice. Use `projectId` or `currency` to restrict the result further. The search includes archived projects. Unknown and foreign IDs give empty results.
- Set both `from` and `to` to local dates for up to 366 days inclusive. The server uses `finalizedAt` for a finalized invoice and `createdAt` for a draft. Omit both dates for all time. Each page returns `from` and `to` (both null for all time), `timeZone` and `timeZoneFallback`. An unknown time zone gives UTC and a true fallback flag.
- Set `text` to 2 to 100 Unicode characters after trimming. The server searches the saved client and project names and the invoice number, for example `12` or `INV-12`. It ignores case. It treats `%`, `_` and `\` as literal characters.
- Set `sort` to `newest` (default) for descending order by the date above and then ID. Use `due` for ascending order by due date and then ID. Invoices without a due date come last. Set `limit` to an integer from 1 to 50 (default 50).
- Read `data.items`. Send `data.nextCursor` as `cursor` with the same filters and order. A null cursor indicates the last page. Each request reads a new snapshot. A change to a sort date can move an invoice across the cursor.
- Only the first page includes `data.allTimeTotals`. The server applies only `clientId`, `projectId` and `currency` to these totals. It ignores `state`, `overdue`, `from`, `to` and `text`. Each currency has a separate row in code order. Each of `outstanding`, `overdue` and `drafts` has a `count` and a decimal string `amount`. Outstanding and overdue amounts use the remaining balance. Drafts use the invoice total.

The workspace and project lists include `dueDate` and `payments` on each invoice. A draft has `payments: null`. Other rows include `netPaid`, `outstanding`, `status` and `overdue` as in the invoice detail. The lists omit invoice lines and payment history.

## Invoice preparation (Implemented, v0.6 fourth slice)

Use a browser session for every request. Only the current workspace owner with the Owner role can read or write invoice data. Writes require the permitted Origin. Each route starts with `/api/v1/workspaces/{id}/projects/{projectId}/invoices`.

| Method and suffix       | Request                                             | Result                                                                                   |
| ----------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET`                   | Optional `after` from `pagination.nextCursor`       | `200` with up to 20 saved invoices.                                                      |
| `GET /eligible-entries` | Optional `after` from `data.nextAfter`              | `200` with the project name, the assigned client, and up to 100 eligible source entries. |
| `POST`                  | `{ clientId, entryIds, dueDate? }`                  | `201` with the saved draft and its lines.                                                |
| `GET /{invoiceId}`      | None                                                | `200` with the saved invoice and its lines.                                              |
| `PATCH /{invoiceId}`    | `{ action: "update", dueDate?, lines?, expected? }` | `200` with the updated draft.                                                            |
| `PATCH /{invoiceId}`    | `{ action: "finalize", expected? }`                 | `200` with the finalized invoice. A retry returns the same saved invoice.                |
| `DELETE /{invoiceId}`   | `{ action: "discard" }`                             | `200` with the discarded draft ID.                                                       |

Each entry from `GET /eligible-entries` includes the proposed line `text`, the `rateParts` in work time order and the `amount` for that entry alone. The text uses the same task title or project name as a new draft. It never includes a private session description.

Each rate part has an `hourlyRate` string with four decimal places and an integer `billableSeconds`. To calculate the draft total, add the products of each rate and its seconds. Divide by 3,600 and round once to the currency precision. Do not add the rounded entry amounts. The server assigns differences in the rounded running total to the draft lines in ascending work order.

A create request must have 1 to 100 distinct source IDs and use at most 8,192 bytes. Duplicate IDs give `400 VALIDATION_ERROR`. Use the assigned client ID from the picker. A changed client, an ineligible or already claimed source, or entries in different currencies give `409 CONFLICT`. A conflicting discard of a finalized invoice also gives `409`. Reload the invoice list if the result of a draft write is unknown.

An entry must belong to the requested project in the authorized workspace. It must be saved and billable. Saved rates must cover the full duration of each entry. An invoice can include entries with different hourly rates in the same currency. An entry can also span a rate change in that currency.

Each saved line includes a `rateBreakdown` array in work time order. Each segment has an `hourlyRate` string with four decimal places, integer `billableSeconds`, and an `amount` string in the invoice currency. The segment amounts add to the line amount. A correction or deletion of the source entry cannot change the saved rate breakdown.

Invoice items and details include `text` on each line. At creation, the server copies the task title from the entry or its completed session. This includes archived tasks. The server replaces runs of line breaks and control characters with a space. It removes spaces at the ends. If the title is absent or contains only spaces and format characters, the server uses the saved project name. Older lines have `null`. Finalization keeps the exact draft values, including `null`.

To change a draft, send `dueDate`, `lines` or both. The PATCH body limit is 262,144 bytes. For example, send `{"action":"update","lines":[{"sourceEntryId":"00000000-0000-4000-8000-000000000001","text":"Design review"}]}`.

- Supply 1 to 100 lines. Use each source entry ID only once.
- Use one line of text with 1 to 200 Unicode code points. Do not use control characters or leading or trailing white space.
- Send `null` to copy the current task title again. If the task or entry is absent, the server uses the invoice's saved project name.
- An invalid input gives `400 VALIDATION_ERROR`. A source ID outside this invoice gives `409 CONFLICT`. A failed update saves no changes.

For an update or finalization, you can send `expected` with the saved `dueDate` and all saved `lines`. Include only `sourceEntryId` and `text` for each line. Include null values. The order of the lines has no effect. For example, send `{"action":"finalize","expected":{"dueDate":null,"lines":[{"sourceEntryId":"00000000-0000-4000-8000-000000000001","text":"Design review"}]}}`.

The server compares these values under the workspace lock before it makes a change. A different date, text or set of lines gives `409 CONFLICT` with detail code `invoice_changed` for `expected`. The server saves nothing. Read the invoice again. Check the changes before you send another request. If you omit `expected`, the server skips this comparison. An update still requires a new date or at least one line edit.

Invoice lists, items and details include `dueDate`. Use a calendar date in `YYYY-MM-DD` format with a year from 0001 to 9999. Omit the field on creation or use `null` for no due date. To remove a due date from a draft, send `{"action":"update","dueDate":null}`. An update to a finalized invoice gives `409 CONFLICT`.

A draft can have a past due date. The server compares the due date with the day of finalization in the signed-in Owner's time zone. A date before that day gives `409 CONFLICT` with detail code `due_date_past` for `dueDate`. The same day is valid. A retry of a completed finalization returns the saved invoice even after the due date.

An invoice number is a decimal string. Its value is null on a draft. See [Invoice records](database.md#invoice-records-implemented-v06-fourth-slice) for rounding, claims, and numbering.

## Manual invoice payments (Implemented, v0.6 fifth slice)

The invoice detail response has a `payments` field. It is null for a draft. For a finalized invoice, it contains `netPaid`, `outstanding`, `status`, `overdue` and `history`. The possible status values are `unpaid`, `partially_paid`, and `paid`. Each history record has a recording time in UTC. A payment includes its payment date. A reversal includes the original payment ID. The amount on each record is positive. Subtract reversals when you calculate the net amount paid.

The server sets `overdue` to `true` only if a balance remains and the due date precedes today in the reader's time zone. A reversal can make the invoice overdue again. Without a due date, `overdue` is always `false`. The payment and reversal routes return only the saved record.

Use a browser session as the current workspace owner with the Owner role. This rule applies to the invoice detail and both payment writes. Writes require the permitted Origin. These paths follow `/api/v1/workspaces/{id}/projects/{projectId}/invoices/{invoiceId}`.

| Method and path                       | Request body                         | Result                         |
| ------------------------------------- | ------------------------------------ | ------------------------------ |
| `POST /payments`                      | `{ requestId, amount, paymentDate }` | `201` with the saved payment.  |
| `POST /payments/{paymentId}/reversal` | `{ action: "reverse" }`              | `200` with the saved reversal. |

Send the amount as a positive decimal string with the precision of the saved invoice currency. Send the payment date as a valid calendar date in `YYYY-MM-DD` format. A draft or a payment greater than the outstanding balance gives `409 CONFLICT`.

Use a new UUID for the `requestId` of a new payment on the invoice. The database supplies the record IDs for payments and reversals. If the result is unknown, repeat the request with the same request ID, amount, and date. The server returns the original payment, also after a reversal. If you reuse a request ID for a different amount or date on the same invoice, the server gives `409 CONFLICT`. A reversal retry returns the saved reversal. A payment outside the requested invoice or a reversal ID in place of a payment ID gives `404 NOT_FOUND`.

## Development cost report (Implemented, v0.6 sixth slice)

Send `GET /api/v1/workspaces/{id}/development-cost-report?start=2025-01-01&end=2025-01-31`.
Use a browser session as the current Personal or Team workspace owner with the `OWNER` role. Requests without a session give `401 UNAUTHENTICATED`. A member without the Owner role gets `403 FORBIDDEN`. A user without membership gets `404 WORKSPACE_NOT_FOUND`. The response uses `Cache-Control: no-store`.

By default, the report uses the same UTC dates and saved-entry rule as the [timesheet export](#timesheet-csv-export-implemented-v06-first-slice). Both dates are included. Invalid dates, reversed dates, and ranges longer than 366 days give `400 VALIDATION_ERROR`. If more than 500 projects match, the response gives `400 DEVELOPMENT_COST_REPORT_LIMIT`. Select a shorter date range.

Add `&projectId=<uuid>` to select one project before the server checks the 500-project limit. The JSON and CSV reports use the same filter. An unknown ID, an ID from another workspace or a project without work or finalized invoices in the range gives no rows. The server labels only the projects in the result, so a single project has its plain name as `projectLabel` and `duplicateName` is `false`.

Add `&dates=local` to use the current Owner's time zone. The response then includes `timeZone` and `timeZoneFallback` in `data`. An unknown saved zone gives `UTC` and `true`. Without this option, the response omits both fields. The timesheet CSV keeps its UTC rule.

- The range includes the first instant of `start`. It excludes the first instant of the day after `end`. The limit counts calendar dates, including short and long days.
- Each entry and each saved price segment contribute only the seconds inside the range. Adjacent ranges count each second once. The server rounds each displayed total once per currency.
- The local date of `finalizedAt` selects an invoice. Payments count through the plain date `end`, without time zone conversion. A reversal removes a payment only if `recordedAt` precedes the exclusive end instant.
- The limit of 500 projects counts projects with work or finalized invoices in the selected range.

The response gives the dates and a `projects` array in `data`. An empty result gives an empty array. Each project has the current name, a unique `projectLabel`, a stable ID, an archive flag, a duplicate name flag, total tracked seconds, and unrated billable seconds. When project names match after normalization, the label includes a short ID suffix. Each currency row gives priced billable seconds, the billable amount, the finalized invoice total, net paid, and outstanding. Money and budget percentages are decimal strings. The `budget` field has the current amount and the period usage percentage for a matching currency. It is null for all other currencies. Refer to the [report rules](v0.6-closeout.md#report-rules-implemented).

## Platform administration (Implemented, v0.9 slice 1)

| Method and path                                        | Result                                                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/admin/users`                              | A page of users by ID. Each item contains `id`, `name`, `email`, `role`, `effectivePlan`, and `createdAt`.    |
| `GET /api/v1/admin/users/{userId}/grants`              | The user and a page of `ADMIN_GRANT` history, newest first.                                                   |
| `POST /api/v1/admin/users/{userId}/grants`             | The new admin grant or the identical active admin grant. A different active admin grant gives `409 CONFLICT`. |
| `DELETE /api/v1/admin/users/{userId}/grants/{grantId}` | The revoked grant. A repeat returns the same saved grant.                                                     |

The server checks the current platform role before it validates admin API input or renders an admin page. For a caller without a current platform admin session, the server uses the same response path as for an unknown URL. Each API method gives the same status, headers, and body as an unknown API route. The admin pages give the same 404 HTML and metadata as an unknown page. Admin writes use the exact Origin check.

Both lists accept `limit` (1 to 100, default 20) and the response `pagination.nextCursor`. Keep the same search prefix when you request the next page. The user list accepts `emailPrefix` (up to 254 characters). The search compares the start of the address without regard to case. Percent and underscore are ordinary characters. The history sorts by start time in descending order, then by grant ID in descending order. The history cursor contains both values.

The grant body is JSON with up to 4096 bytes. Set `plan` to `FREE` or `PRO`. Set `reason` to 1 to 240 characters after the server removes outer whitespace. If you set `endsAt`, use an ISO 8601 timestamp with an offset and a date and time in the future. The grant starts when the server saves it. To change an active grant, revoke it first. An expired grant stays in the history and does not prevent a new grant. Send the revocation request without a body. A request with a body gives `413 PAYLOAD_TOO_LARGE`.

## Beta feedback (Implemented, v0.9 slice 2)

| Method and path                             | Result                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------- |
| `POST /api/v1/feedback`                     | `201` for a new submission or `200` for a retry. Both return the saved feedback.      |
| `GET /api/v1/admin/feedback`                | A page with feedback IDs, message previews, categories, statuses, and creation times. |
| `GET /api/v1/admin/feedback/{feedbackId}`   | The feedback record with the submitter's ID, name, and email.                         |
| `PATCH /api/v1/admin/feedback/{feedbackId}` | The saved record after a change to the status, admin note, or both.                   |

Submission requires a browser session and the exact Origin. Send `category` as `BUG`, `IDEA`, or `OTHER`. Send a `message` with 1 to 2,000 Unicode code points after the server removes outer whitespace. You can also send `pagePath`. The server removes the query string and fragment and checks that the result is a local path of at most 2,048 characters. The body limit is 32,768 bytes.

To make a submission safe to retry, send a client-generated UUID as `submissionId`. Use the same UUID for retries of the same draft. If the signed-in user already saved feedback with that UUID, the server returns the saved record with `200`. Both success responses include the feedback ID, category, message, status, and creation time. Another user can use the same UUID for their own submission. The limit is five new submissions per user per UTC minute. Further new submissions give `429 RATE_LIMITED`. Replays of saved submissions do not count against this limit.

The admin routes use the platform administration access check and unknown-route response. Supply `status` and `category` to filter the list. The order is descending by creation time, then descending by ID. The list takes `limit` (1 to 100, default 20). To get the next page, send `pagination.nextCursor` as `cursor` with the same filters.

An admin write requires the exact Origin and a JSON body of up to 8,192 bytes. Set `status` to `NEW`, `TRIAGED`, or `CLOSED`. Set `adminNote` to text or to `null` to clear it. Supply at least one of these fields. Note text must contain at least one character other than whitespace. The server rejects the NUL character. The limit is 1,000 Unicode code points in the submitted text, including outer whitespace. After validation, the server removes outer whitespace before it stores the note.

For each PATCH, set the `X-Feedback-Updated-At` header to the saved record's `updatedAt` value. A missing or invalid header gives `400 VALIDATION_ERROR`. If the record changed, the server returns `409 CONFLICT`. Read the record again before you retry. A status change adds one audit event in the same transaction. A request that saves the current status adds no event.

## Team GitHub App connections (Implemented, G5 part 1)

Use the [Personal connection routes](#personal-github-app-connections-implemented-g2) with the Team workspace and project IDs. Use a browser session. Only the current Owner can start authorization, complete the callback, read the choices, choose a repository, check access manually or disconnect. Each project has one slot. Pilot setup remains Personal only. See [Team items](#team-github-items-implemented-g5-part-2).

1. Show the selected candidate name and the text of `GITHUB_TEAM_SHARING` from `@devws/contracts` to the Owner.
2. Get explicit confirmation for that repository.
3. Include `"sharing":{"confirmed":true,"version":1}` in the `choose` request. Omit this field for a Personal workspace. A missing Team confirmation, a false value, an unknown version or a Personal confirmation gives 400 before any GitHub call.
4. If the name changes before the choice, start again. The server returns 409 with `github_confirmation_changed`. It also refuses a different repository, account or visibility.

The required GitHub role is admin for private and internal repositories. Public repositories require write, maintain or admin. The server applies this rule to discovery, choice and each check. For Teams, the discovery fields `below_write` and `omittedBelowWrite` refer to this minimum. If a public repository becomes private, a connector below admin gets `role_lost` at the next check.

Every current Member who can read the project can read the state and the [four lists](#saved-repository-lists-implemented-g3-part-1). A Member other than the Owner gets `canCheck: false`. The only loss reasons for this Member are `owner_changed` and `access_denied`. The state omits the GitHub identity, role, installation and confirmation.

A successful access check is valid for ten minutes. When it expires, each of the four lists can start a check for the connector at the same time. The shared limit of 20 automatic checks per Team connection per UTC minute allows five Members to load all four lists at once. Additional checks give 429. A check for the [CI status](#github-ci-status-implemented-g6d) counts in the same limit. The per-user limits and the installation pause still apply.

An ownership transfer stops the lists immediately. The state gives `access_lost`, `owner_changed` and a null URL. The new Owner can disconnect and connect with their own GitHub account. If the original Owner gets the Team back, the next list requires a new check. If the connector leaves the Team, the database disconnects the repository.

GitHub cannot verify company policy. The Owner confirms permission to share the repository. Members can still read lists for up to ten minutes after the connector loses the required GitHub role.

## Team GitHub items (Implemented, G5 part 2)

Use a browser session and the [saved item routes](#saved-links-and-attachments-implemented-g3-part-2). A new item requires the connected repository. The pilot and manual URL writes remain Personal only.

| Parent                  | Read and open                             | Add and remove                   |
| ----------------------- | ----------------------------------------- | -------------------------------- |
| Task                    | All current Members with task access      | Owner or current assigned Member |
| Completed timer session | Owner or the Member who started the timer | Same as read                     |

Use `from-github` for task PRs. A task PR keeps its saved URL. Only attachments and session PRs have `canOpen` and verified redirects. The server checks the current assignment again under the save lock. An unassigned Member cannot change task items and gets 403. Task archive alone does not block item changes. Project archive permits reads, verified opens and exact creation retries only.

The completed session list filters by starter before pagination. A Member gets `404 NOT_FOUND` for a hidden or missing session, including a valid cursor for that session. Only the Owner can see sessions without a starter. The response includes no user, rate or amount. Only a visible session can show a merge marker.

The task PR list, both attachment lists and the completed session list include an optional `rights` object beside `data`. Team responses include it even on empty pages. `canRemove` indicates permission to change items on an active project. `canAdd` also requires a usable local App connection. The server still checks the target, permission and capacity on creation.

Transfer, disconnect and access loss preserve saved text and removal rights. They set `canOpen` to false. A new connection to the same repository and owner account can restore verified opens. The [Team access rules](#team-github-app-connections-implemented-g5-part-1) and the shared limit of 20 automatic checks per connection per UTC minute apply to creates and opens. Excess checks give 429. A manual Owner check uses its own limit.

## Personal GitHub App connections (Implemented, G2)

Use the Personal workspace Owner's browser session. Send the exact Origin and a JSON body of up to 512 bytes on POST. The base path is `/api/v1/workspaces/{id}/projects/{projectId}/github-repository`. The App requires [development configuration](github-app-development.md). Missing or invalid settings give `409 CONFLICT` with detail `github_binding_unavailable`. State and disconnect remain available.

1. Send `POST .../github-repository/flow` with `{"action":"start"}` for an active project with a free slot. Open `data.authorizeUrl` in the same browser. A new start replaces your previous flow for the project.
2. GitHub returns to `GET /api/v1/github/callback` with `state` and either `code` or `error`. The server consumes the state once. The browser receives a 303 redirect. A valid state, user and session can return to `/app/workspaces/{id}/projects/{projectId}/github` for the saved project if the Owner still has access. The only query field is `github`. Its value is `choose`, `install_required` or `failed`. An archived project or an occupied slot gives `failed`.
3. Read `GET .../github-repository/flow` in the original session. A flow expires ten minutes after start. After authorization, one final SQL statement checks ownership, membership, the project, the slot, the flow and the session. It compares both expiry times with the database time at the start of the statement. It takes no row locks and deletes no records. A sign-out that commits after the statement starts does not change this response. For writes, the server checks both expiry times after it locks the flow and before it completes the write.

| `data.status`      | Meaning                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pending`          | Authorization or lookup has no result. Start again if the callback was interrupted.                                                                              |
| `expired`          | This session has no current flow. Start again.                                                                                                                   |
| `failed`           | Authorization failed (`denied` or `authorization`), or discovery found no choices. See the discovery reasons below.                                              |
| `install_required` | Open `installUrl`. After installation, `GET /api/v1/github/setup` ignores all parameters and redirects to `/app`. Start again.                                   |
| `choose`           | Check `githubUserId` and `githubLogin`. Keep `flowId`. Each candidate has a repository ID, name, visibility, role, installation ID, account ID and account type. |

4. Send `POST .../github-repository/flow` with `action` set to `choose`, the flow UUID `flowId` and the numeric `repositoryId` of one candidate. The server checks the current installation, account, repository, visibility and user role. A successful save deletes the flow. Only one parallel choice can succeed. A repeated, replaced or expired choice gives `409 CONFLICT` with detail `github_connection_changed`. Read the connection again after a conflict or an uncertain result. Each workspace can have one connection to the same repository.
5. Read `GET .../github-repository` for the saved state. Send `POST .../github-repository` with the current `revision` and `action` set to `check` or `disconnect`. The response contains `data.state`. Disconnect also works on archived projects. It makes no GitHub request.

Both browser routes return 303 with `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. HEAD gives 405. A missing session, invalid parameters, foreign, spent or expired state, disabled App, rate limit or internal error redirects to `/app?github=failed`. Each user can make 10 starts, 10 callbacks, 10 choices and 10 App checks per minute. Excess JSON requests give 429.

### Discovery limits (Implemented, G2)

The server reads up to 10 installations and 8 repository pages of 100. It keeps up to 300 candidates with write, maintain or admin access. It excludes lower roles before storage and counting. If `omittedBelowWrite` is true, tell the user that some repositories require more access. This field can also occur on a failed lookup.

If GitHub reports more results after a page with fewer than 10 installations or 100 repositories, the reason is `provider`. The installation limit applies only if GitHub returns 10 installations and reports more.

A failed discovery and a partial choice list use the same `reason` values. If several causes apply, the first applicable row takes priority. The server keeps valid choices. It sets `incomplete` when an error, a limit or a skipped installation prevents a complete lookup. Lower roles alone do not set this flag. The independent `omittedBelowWrite` flag also applies when another reason takes priority.

| `reason`      | Cause and action                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `provider`    | GitHub returned an error or invalid data, or the time expired. Try again.                                                                                          |
| `limit`       | The lookup reached an installation, page or candidate limit. Select fewer repositories or installations. Check the effect on other connections first. Start again. |
| `permissions` | The App permissions do not meet the requirements. Check the installation permissions.                                                                              |
| `suspended`   | GitHub suspended an installation. Ask the installation owner to check it.                                                                                          |
| `below_write` | The omitted repositories require at least write access. Ask the repository owner to check your role.                                                               |

Only a complete empty result without omissions can suggest installation. Each list response has a 2 MiB limit. Other GitHub responses have a 64 KiB limit. Each operation allows six seconds for GitHub requests and one additional second for token cleanup. Search is planned.

### Saved connections (Implemented, G2)

A successful check updates the name, login, effective permission and `verifiedAt`. A confirmed loss clears the URL and sets `access_lost` and `lossReason`. A visibility change records the new visibility and requires another successful check. Recovery requires the same App, installation, account, repository and GitHub user. A temporary failure gives 503 and preserves the connection. This includes a different installation, App or user ID in a numeric lookup. A different user ID in the collaborator lookup by login gives `role_lost`. A repository scope denial can establish `repository_removed`. The code `repository_deleted` stays unused. See [saved links and attachments](#saved-links-and-attachments-implemented-g3-part-2).

### Access after a webhook (Implemented, G4 part 1)

A [matching event](github-merge-webhook.md#personal-app-access-events-implemented-in-the-repository-g4-part-1) makes a saved check stale if it started at or before the event time. The next repository list, new link, attachment creation or verified open must check access first. Only the GitHub check can confirm loss. An unavailable check returns no data or redirect. A local error takes precedence if access changed during the check.

The same rule applies before the data request and before the answer. A create checks again before and after the insert. The server discards a stale result and can repeat the operation within the existing limits. A second expiry gives 503. A saved receipt, a list of saved records and the `canOpen` hint need no new check. The event time is internal.

### Saved repository lists (Implemented, G3 part 1)

Use the Personal connector’s session or a [Team Member session](#team-github-app-connections-implemented-g5-part-1). Append `/pull-requests`, `/branches`, `/commits` or `/issues` to the repository path. Send a GET request with the current `revision` and an optional `page` from 1 to 50. The default is 1. See [pull request details](#github-pull-request-details-implemented-g6a) for the optional state filter and review fields. See [commit authors and branch details](#github-commit-authors-and-branch-details-implemented-g6b) for the optional branch. See [issue labels and assignees](#github-issue-labels-and-assignees-implemented-g6c) for the issue fields. The [pilot](github-repository-pilot.md) uses the same page limits. The issues list excludes pull requests. See [linked work](#github-list-items-and-linked-work-implemented-g7) for the local data in all four lists.

A new repository list request, a repository choice and a manual check require an active project. Archive does not cancel an automatic check after a denial. The server can also save an automatic check that started before archive. The check can update only the connection. If it confirms loss, the request returns the access loss code. If it confirms access after archive, the list request returns `github_archived`. If the project, session or connection changed during an unavailable check, the server returns the local error instead of 503.

For a choice, a manual check or an automatic check, `verifiedAt` records the database time before the first GitHub call. An automatic success updates the name, URL, login, role, permissions and verification time. It keeps the revision. A confirmed loss increases the revision and clears the URL. Use a manual check for recovery. A manual check increases the revision when the server saves its result.

The server checks access again at 9 minutes 50 seconds. This gives a margin of 10 seconds before the ten-minute limit. An event during the first repository choice can arrive before the server saves the connection. In this case the ten-minute limit still applies. An event during recovery sets the event time on the lost connection. Only a successful check can restore access. A database round trip of 10 seconds or more also requires a new check. If access expires during a list request, the server can check once more and repeat the read once. A second expiry gives 503. The server discards expired data.

The state request for the pilot or a saved connection uses one SQL statement. A saved list checks access in one statement immediately before each data request and again after token cleanup. Each data request includes the installation pause check. The final check of a pull request page, a branch page or a CI status also includes this pause. Each statement checks the session, caller membership, connector ownership, project and connection together. The final statement decides the response. A change that commits after that statement starts is a later event.

A list can use a successful check of the same connection that finishes during the request. This includes a manual check. If another check saves a visibility loss on the same connection, each list returns its access loss code. A disconnect and a new choice invalidate the old request even for the same repository and revision.

If a read fails because a required grant is missing, the server compares all saved grants with the installation response. If any saved grant is missing, the server runs one full access check. This includes grants that the read does not need. The check adds six REST calls to the installation lookup. A successful check saves the current grants and keeps the revision. If the required grant is still missing, the list gives the permission error.

This rule applies to lists, CI status, saved items and activity. With a recent check and no further loss, the next list or CI read for the missing grant costs one installation lookup. Activity uses the saved result if a required grant is missing. Each item create or open request repeats the full check while the required grant is missing.

If GitHub restores the grant during the check, the server saves the successful result. Activity gives `unavailable`. A list gives 503 if the previous access check was still valid. If that check expired during the installation lookup, the list can use its usual single retry. A temporary check failure gives 503 for a list or `unavailable` for activity. It leaves the saved check unchanged. See [connection status](#connection-status-implemented).

One list request can make at most four full access checks and two attempts to read the page. Each attempt makes one REST list request at most. A nonempty pull request or branch page can also use one GraphQL query within the same six seconds. The server can check at entry, after expiry and after a data denial or a newly missing grant. If an earlier or simultaneous denial conflicts with a saved success, the server can make one additional check per request. A second unresolved conflict gives 503.

A [CI status](#github-ci-status-implemented-g6d) request uses the same checks. Each attempt sends one GraphQL query and no REST list request.

The number of GitHub requests for one project page includes the installation, token, scope and token cleanup requests:

| Request                                            | GitHub requests | GraphQL queries among them |
| -------------------------------------------------- | --------------- | -------------------------- |
| Pull requests or branches                          | 6 each          | 1 each                     |
| Commits or issues                                  | 5 each          | 0                          |
| CI status for up to 20 commits                     | 5               | 1                          |
| One full access check                              | 6               | 0                          |
| All four lists with recent access                  | 22              | 2                          |
| The four lists and the CI status of all 60 commits | 37              | 5                          |
| The same after the access check expired            | 61              | 5                          |

The last row assumes that all four lists start a check at the same time and that the CI requests follow the lists. A CI request that also needs a check adds 6. With all repetitions, one CI request makes at most 34 GitHub requests: four checks and two attempts.

- A stale revision, a lost connection or a missing permission gives `409 CONFLICT`. A temporary failure gives `503 SERVICE_UNAVAILABLE`. The server returns no list in either case.
- A 401, 403 without a rate limit, 404 or 410 from the list endpoint causes one full access check. If access and permission still apply, the failed request gives 503. For commits of a selected branch it gives `github_branch_unavailable`.
- The four lists share a limit of 30 requests per user per UTC minute. The CI status has a separate limit of 30, so it cannot use the requests of the lists. Excess requests give `429 RATE_LIMITED`. A REST rate limit pauses requests for the installation across servers and gives 503. See [installation limits](database.md#github-list-permissions-implemented-g3-part-1).

A GraphQL refusal or error alone never starts a check or records access loss. The GraphQL hourly limit stops only the review, branch and CI queries until reset. A secondary limit or `Retry-After` on one of these queries permits the current answer and pauses later installation requests, including the lists. A separate installation pause before the query or final check blocks the answer with 503. A limit on the token cleanup of the same request does not block its finished page.

A failed query writes the server diagnostic `github.saved_operation_failed` with the stage `reviews`, `branch_details` or `ci_status`, the outcome and the HTTP status only.

The repository state can include `capabilities` on GET and manual check. The choice receipt keeps its G2 fields. Read the state after a choice. The pilot field `canVerify` stays false for saved connections.

| Field in `capabilities` | Meaning                                                              |
| ----------------------- | -------------------------------------------------------------------- |
| `canCheck`              | The current Owner can check this connection, including after a loss. |
| `pullRequests`          | Pull requests read permission                                        |
| `branches`, `commits`   | Contents read permission                                             |
| `issues`                | Issues read permission                                               |
| `ci`                    | Contents, Checks and Commit statuses read permissions                |

Each list value is `available` or `permission_missing` from the last successful check. It is `unknown` if the permission record is missing or its revision differs from the current revision. This includes a successful G2 check after rollback. It is also `unknown` after a loss or when the Owner cannot check. A list request always checks the current installation permissions.

For `ci`, the server repeats `permission_missing` only while the last check is valid (at most ten minutes, and no later access event). Then the value is `unknown` until the next check. A previous application version saves the permission record without the two CI permissions. This rule prevents a false claim that they are missing. A CI request always checks the current installation permissions, so it can succeed while the state still gives `permission_missing` or `unknown`.

### Saved links and attachments (Implemented, G3 part 2)

Use the existing [task PR link](#link-an-open-pull-request-to-a-task-implemented-v03), [session PR link](completed-timer-session-pr-links.md#api-implemented-v03) and [attachment](#github-attachments-implemented-in-the-repository) requests. Use the Personal Owner session of the connector or an authorized [Team session](#team-github-items-implemented-g5-part-2). Send the revision from the repository state. Each new PR link requires an open PR. A session link can still open after the PR closes. A task link keeps its original URL.

The two PR creation routes share a limit of 20 new verifications per user per UTC minute on saved connections. Excess requests give 429. Attachment creation and opening keep their separate shared limit. A confirmed retry requires the same parent, creation key, target and original revision. The retry needs no GitHub request or quota. The receipt keeps the request revision even if a successful check increased the current revision during creation. If verification fails, the server checks authorization and the receipt again. It returns an exact match without a failure event. A sign-out, a missing parent, a reused key or a removed record takes precedence over the original error. If a database error prevents the receipt check, the server returns the original error.

The [list access checks](#saved-repository-lists-implemented-g3-part-1) and installation pause apply. Each lookup needs Metadata and only Pull requests for a PR, Issues for an issue or Contents for a branch or commit. An item response of 401, 403 without a rate limit, 404 or 410 starts one full check. Confirmed loss, missing permission and an unavailable item give distinct conflict details. An inconclusive check gives 503.

Lists of saved records do not contact GitHub or change the connection, links or attachments. The task PR and completed session lists read the session without a refresh or a write to Personal records. For session links and attachments, `canOpen` requires the current Owner to be the connector. The configured App, repository and account must match. Loss or a missing permission in the snapshot sets `canOpen` to false.

A create or open starts one full check if the snapshot is old, unknown or lacks the required permission. One check covers all three conditions. If the permission is still missing, the server returns 409 with the permission code for that item. Archive permits verified opens, including this check, and confirmed retries. It blocks new links, attachments and removals.

After a denial, a full check that confirms loss gives the access loss code for all projects. If the check confirms access on an archived project, a repository list or create request gives `github_archived`. An open gives the same response on active and archived projects. It returns the permission code for a missing grant, the unavailable code for a missing item or 503 for an inconclusive result.

One item request can make at most four full checks and two item requests to GitHub. The server can check at entry, after expiry and after a denial. It can make one additional check to resolve a conflict between concurrent checks. A second expiry or unresolved conflict gives 503.

After loss or disconnect, keep the saved text. Removal on an active project still works. A connection to the same repository and account permits opening again. For a pilot session link without an account ID, the server needs a matching configured pilot to identify the account. The pilot can open a session link from the saved App only if the stored owner account ID matches the pilot account.

### Session merge status (Implemented, G4 part 2)

The completed session list reads the links and merge facts in one snapshot. It reads up to 20 sessions per page. For each link, the workspace, project, repository and PR number must match. A link with a connection ID uses only an [App fact](github-merge-webhook.md#personal-app-merges-implemented-g4-part-2) with the same account ID. It shows `mergeStatus` of `merged` and the saved `mergedAt` immediately. A link without a connection ID uses only pilot facts. Only the pilot can show `pending` or `delayed`.

Without a matching fact, both fields are null. Archive, disconnect and loss of access do not hide a saved merge. Removing the link hides its marker. Creating a link does not backfill a missing merge. A matching existing fact remains visible after reconnection.
