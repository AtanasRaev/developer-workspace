# Security

This document describes the security decisions for authentication, sessions, registration, rate limits, workspace authorization, logs and secrets. The configuration is in `apps/web/src/lib/auth.ts`. Do not change these settings without approval (see `AGENTS.md`).

The main plan put this document in v0.0.7. It starts in v0.0.3 because v0.0.3 implements the authentication decisions.

## Authentication (Implemented, v0.0.3)

| Item            | Value                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------- |
| Library         | Better Auth 1.7.32                                                                           |
| Sign-in methods | Email and password only (`emailAndPassword`). No social providers. No magic links.           |
| Password hash   | scrypt (Better Auth default). `Account.password` holds the hash.                             |
| Password length | 15 to 128 characters (`minPasswordLength: 15`, `maxPasswordLength: 128`)                     |
| Route           | `apps/web/src/app/api/auth/[...all]/route.ts` sends `GET` and `POST` requests to the handler |

The password length follows the single-factor password rules of NIST SP 800-63B revision 4. A password with 14 characters gets `400 PASSWORD_TOO_SHORT`. A password with 129 characters gets `400 PASSWORD_TOO_LONG`.

A wrong password and an unknown email get the same response: `401 INVALID_EMAIL_OR_PASSWORD`.

### Verify an account email (Implemented, v0.4)

**Account** and **Incoming invitations** can request a 128-bit random code for the signed-in account's current address. The code goes in the email body and the confirmation request body. It does not go in URLs, log messages or API responses. The database keeps one SHA-256 digest and the address version for each account. An unused code expires after 15 minutes. A request can replace it after one minute. A delivery failure also keeps the cooldown.

The server locks the account before it checks the code. The first successful confirmation saves the verification time. A repeat returns `verified` only if the saved proof is complete and matches the account, address, address version and code digest. The repeat leaves the proof unchanged, even after the time limit. An address change clears the verification flag and the challenge, even if the account later returns to its former address. Invitations require both the verification flag and the completed proof for the current address.

### Registration email and password recovery (Implemented, v0.8)

- Registration collects the name and email address. It saves the address and sends a link. The user sets the saved name and password after opening the link. The first sign-in creates the Personal workspace. Team invitations require the separate address proof described above.
- Activation links expire after 24 hours. Reset links expire after 30 minutes. The database stores the token digest, account ID, and address version. A new link replaces the prior link of the same type. One transaction consumes a valid token and sets the password. Activation also verifies the address in this transaction.
- An address change increases the address version, clears verification, invalidates the tokens, removes all sessions, and revokes terminal tokens and Herdr devices. A password reset also removes all sessions and revokes terminal tokens and Herdr devices for that account.
- The email links store tokens in URL fragments. Browsers omit fragments from HTTP requests. The browser sends the token in a POST body. Treat links and captured mail as credentials.
- Registration, resend and reset requests use a fixed success body. The application schedules mail after the response. Successful registration, resend and reset requests take at least 500 ms.
- The Resend transport uses a configured sender, a fixed endpoint and a three-second timeout. Delivery errors omit the address, link, code, sender, and API key. Startup requires Resend unless the app uses explicit capture with a loopback origin and zero trusted proxy hops outside Vercel.

## Enabled endpoints (Implemented, v0.0.3 and v0.8)

The auth handler accepts these endpoints (`ENABLED_AUTH_ROUTES` in `apps/web/src/lib/auth.ts`):

| Endpoint                        | Purpose                     |
| ------------------------------- | --------------------------- |
| `POST /sign-up/email`           | Registration                |
| `POST /sign-in/email`           | Sign-in                     |
| `POST /sign-out`                | Sign-out                    |
| `GET /get-session`              | Read the current session    |
| `POST /send-verification-email` | Request a verification link |
| `POST /verify-email`            | Verify a registration email |
| `POST /request-password-reset`  | Request a reset link        |
| `POST /reset-password`          | Set a new password          |

The handler checks each request before Better Auth runs (`rejectUnlistedAuthRequest`):

| Request                                                                   | Response                              |
| ------------------------------------------------------------------------- | ------------------------------------- |
| Path and method are in the table above                                    | Sent to Better Auth                   |
| Path is in the table, but the method is not (for example `GET /sign-out`) | `405 Method Not Allowed` with `Allow` |
| `HEAD /get-session`                                                       | `405` with `Allow: GET`               |
| All other paths: disabled endpoints, unknown paths, different spellings   | `404 Not Found`                       |

Next.js answers some requests before the route handler runs:

| Request                                                                                                               | Response from Next.js                                                              |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Trailing `/` (`/api/auth/sign-in/email/`), double `/` (`/api/auth//sign-in/email`, `//api/auth/...`) and `/api/auth/` | `308 Permanent Redirect` to the path without the extra `/`                         |
| `OPTIONS` on an auth path                                                                                             | `204 No Content` with `Allow: GET, HEAD, OPTIONS, POST`. The handler does not run. |

- The path must be exactly the same as in the table. A query string is permitted. Upper case, percent-encoded characters and other spellings give `404` from the handler.
- The proxy removes a trailing slash with a `308` response and applies the security headers. Next.js handles repeated slashes before the proxy. The auth handler checks the new request as usual. If the path is enabled, Better Auth counts it.
- The `OPTIONS` response from Next.js and the `405` response for `HEAD /get-session` do not write a `RateLimit` row.
- A request that gets `404` or `405` from this check does not go to Better Auth. Thus it does not go through the rate limiter, and it does not write a `RateLimit` row. The server does not log these requests.
- The other endpoints of Better Auth 1.7.32 are in `DISABLED_AUTH_PATHS`. The static paths are also in the Better Auth option `disabledPaths`. This is a second check.
- `/get-session` accepts `GET` and `POST` in Better Auth. But Better Auth 1.7.32 rejects `POST` with `405 METHOD_NOT_ALLOWED_DEFER_SESSION_REQUIRED` when `session.deferSessionRefresh` is off. Thus only `GET` is enabled. `GET /get-session` does not change user data. But it can write to the `Session` table: it extends the expiry of a session (see "Sessions") and it deletes an expired session.
- `apps/web/tests/unit/auth-endpoints.test.ts` compares the Better Auth router with the two lists. The test fails when a Better Auth upgrade adds an endpoint that is in neither list. It also makes sure that each enabled method is a method of the Better Auth endpoint.
- `apps/web/tests/integration/auth-endpoints.test.ts` makes sure that disabled endpoints and 40 different unknown paths return `404`, that wrong methods return `405`, and that these requests write no `RateLimit` row.

## Sessions (Implemented, v0.0.3)

| Item         | Value                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Storage      | Database (`Session` table). The cookie contains the session token and a signature.                                                 |
| Expiry       | 7 days (`expiresIn`)                                                                                                               |
| Refresh      | Better Auth sets a new 7-day expiry when 1 day or more passed since it last set the expiry (`updateAge`). Refer to the list below. |
| Cookie cache | Off. Each session check reads the database, also in `requireAuth`. Thus sign-out and expiry have an effect immediately.            |
| Cookie name  | `__Host-better-auth.session_token` on HTTPS. `better-auth.session_token` on loopback HTTP.                                         |
| Cookie flags | `HttpOnly`, `SameSite=Lax`, and `Path=/`, with no `Domain` attribute. HTTPS also sets `Secure`.                                    |

After an HTTPS upgrade from the previous cookie name, users must sign in again.

Another tab can change the session before the server receives a request. The signed-in web app sends the account ID from the rendered layout in `x-expected-user-id` on all API reads and writes. Account checks, searches, retries and downloads through `apiFetch` use the same ID. Plain links open a page or file with the current session. The rule does not apply to public pages or `/api/auth`.

The optional header only checks consistency. It cannot authenticate a user, select an account or grant access. Without it, the same session, role, membership and ownership checks apply. After authentication and any initial role check, `apiHandler` compares the header with the session or bearer user ID. The handler does not log or return the header value. A mismatch gives `401 UNAUTHENTICATED` with detail code `account_changed`. The response contains no account ID or `Set-Cookie` header.

With the header, the server checks the session before renewal or Personal setup repair. It uses the account from that session. When renewal is due, it checks the session again and rejects a different ID.

The signed-in layouts also check the account on focus, when the tab becomes visible and when the browser restores the document. A session change sends a null message on the `devaxis-session` channel. Each receiver checks its own session. The message contains no account ID and grants no access. Without BroadcastChannel, the checks on return still operate.

A session message starts one account check in each open app and admin window. Only a `401` response to the latest check can signal expiry from that message. The guard uses the existing expiry handler or sends the user to **Sign in**. The Tasks recovery panel can use the same response. The guard ignores an older response, a network error or a server error.

If a view cancels `SESSION_EXPIRED`, the frame removes account and workspace details, links, badges, menus and open controls. This also applies when a request on the page detects expiry. The account guard stays active. Security can keep action results and a sign-in link. Tasks can keep a draft and the status of a change. The feedback dialog stays available for a refused message. After a successful retry, the dialog keeps the confirmation until you close it. The frame then removes the feedback control. The frame discards other unsent feedback.

For client navigation, the browser adds the same header to the server component request. The proxy reads the session without renewal or repair. It sets `x-account-changed` on a response for another account. The frame discards that response before the router can use it. The server still checks access to the requested page with the current session.

`apiFetch` uses the caller's cancellation signal. Escape, Cancel and the request deadline can stop a pending write. Leaving the document also stops the browser request. This includes a reload after an account change. A request that already reached the server can complete under its original session. The frame does not retry the write.

When the account changes, React removes the frame. The guard removes inline scripts and pending streamed blocks outside the frame. The new document has a new router cache. When Back or Forward restores a cached session, time entry, task, invoice or print page, the page checks the account and workspace rights. It also checks the project archive status if this affects the page. The old content stays visible until a response confirms the change. The check stops after 30 seconds. A timeout or connection failure leaves the page visible. The server checks rights on each request.

The frame hides a document that the browser restores from its cache. A successful account check lets the same account use that page or start its usual reload. A different account or a signed-out session clears the page and starts a new document load. A timeout, network error or server error keeps the content hidden and shows **Could not check the account.** Select **Try again** to repeat the check.

The Tasks recovery panel, time and session forms, feedback and agent names keep recovery text in memory. They check `GET /api/v1/me` before they show the text and each time you return. Only the original account or a signed-out browser can see the text. A different account causes the frame to discard the draft. A failed check keeps it hidden. Closing **Send feedback** keeps a refused message in recovery. Each time you open the dialog again, the app checks the account before it shows the message.

The refresh occurs only on requests that can send the new cookie (from v0.0.5):

- `GET /api/v1/workspaces/{id}/herdr-history` requires the Personal owner's web session. It excludes machine credentials. The server disables request logging and caching. It can save up to two finished days per device from existing receipts. It reads at most 20 devices in the owner's workspace.
- `/api/v1` requests with authentication use `requireAuth` with the default `refresh: true`. The handler sends the new cookie. The two [account controls](#password-and-session-controls-implemented-p5), Herdr GET routes, `PATCH /api/v1/account/herdr-alerts` and `PUT /api/v1/workspaces/{id}/herdr-alerts/read` use a read-only session check. They do not refresh the session or repair the Personal setup.
- `GET /api/auth/get-session`.
- In the browser: the signed-in pages send one `GET /api/v1/me` request after they load (refer to "Page sessions").

Server components read the session with `refresh: false`. They never extend the session in the database.

The browser disables **Sign out** until JavaScript is ready. The button sends a JSON request to `POST /api/auth/sign-out`. The authentication route checks the origin and the rate limit. On success, the browser opens `/sign-in`.

Better Auth 1.7.32 can report success after a database error during sign-out. The server reads the signed session cookie with the same function as Better Auth. After Better Auth reports success, the server checks the `Session` table for that token. An absent or expired session permits success. A missing cookie or an invalid signature gives the same success response. On success, the browser clears the cookie.

If the session is still active or the server cannot check it, the server returns `500 INTERNAL_SERVER_ERROR`. It discards the cookie headers from Better Auth. The old cookie can still give access. The browser stays on the page and shows an error. Select **Sign out** again to retry with the same cookie. The same action is available on the frame error page.

Sign-in and `/get-session` also return the session token in the JSON response body (`token`, `session.token`). This is the design of Better Auth. The token is the same as the token in the cookie. Clients must keep the token secret.

**Risk:** `HttpOnly` does not protect the token from a script on the same origin. A script that an attacker puts into the page (XSS) can read the token from `/get-session`. Content Security Policy and output encoding are thus important. Both are implemented from v0.0.5 (refer to "Content Security Policy").

### Sidebar preference (Implemented, U1)

The first-party session cookie `devaxis-sidebar` contains only `collapsed` or `expanded`. The server uses the expanded sidebar for a missing or invalid value. The cookie has `Path=/` and `SameSite=Lax`. HTTPS also sets `Secure`. The browser sets the cookie without a domain or a user identifier. The setting controls only the sidebar width. It gives no access rights.

## Password and session controls (Implemented, P5)

The [account routes](api.md#password-and-other-sessions-implemented-p5) use the signed web session and an exact Origin check. The Better Auth password change and session management endpoints stay disabled.

The server checks the current password and hashes the new password before it starts a transaction. It locks the account, then checks the session ID, owner, token and expiry under a row lock. It checks the address version and updates only the credential with the verified hash. Sign-in, password reset and password change use the same account lock. A sign-in with the old password cannot create a session after the change.

The transaction replaces the current session token and keeps the expiry. It deletes other sessions and open reset links. It can also revoke terminal tokens and Herdr devices. A failed write rolls back all these changes. The server sends the new cookie only after commit. It needs no further database read. If the response is lost, sign in again with the new password. A late response from another tab or a concurrent request, including an automatic session refresh, can replace the new cookie with the old one or clear it after the password change. The separate session revocation request checks the same locks and keeps the current token.

Only a response that sets or clears the same session cookie can cause this loss. A refresh can set the old value. Even a read-only API request can clear a stale cookie. Server components cannot set cookies.

The replacement session stays valid on the server until it expires or the server revokes it. A new sign-in creates another session. A late response can arrive after a successful `GET /api/v1/me`. If the next request gives `401`, keep the password change confirmation visible. Ask the user to sign in with the new password.

Each route uses separate database counters for the account and the trusted client address. The server uses an HMAC for each identifier. IPv4 addresses and IPv6 /64 networks have separate counters. The password route allows five requests per account and five per address in 60 seconds. The session route allows 30 per account and 30 per address in 60 seconds. In private mode, each route uses a shared limit of 30 in place of the address limit. The account limits still apply. The server counts attempts before password verification. Sign-in and recovery have independent counters.

Both routes omit request logs. Errors and validation details exclude credential values. The existing runtime database grants cover both operations.

## Origin and CSRF checks (Implemented, v0.0.3)

The trusted origin is `BETTER_AUTH_URL` (`trustedOrigins`). The configuration sets `disableOriginCheck: false` and `disableCSRFCheck: false` explicitly. Better Auth turns these checks off in the test environment by default, so the explicit values keep the checks on in tests too.

Better Auth checks `POST` requests. It does not check `GET`, `HEAD` or `OPTIONS` requests.

| Request                                                                                                                               | Result                                    |
| ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| With a cookie, `Origin` is not trusted                                                                                                | `403 INVALID_ORIGIN`                      |
| With a cookie, no `Origin` or `Referer`, or `Origin: null` without `Sec-Fetch-Site: same-origin`                                      | `403 MISSING_OR_NULL_ORIGIN`              |
| Sign-in or sign-up without a cookie, `Origin` is not trusted                                                                          | `403 INVALID_ORIGIN`                      |
| Sign-in or sign-up without a cookie, `Sec-Fetch-Site: cross-site` and `Sec-Fetch-Mode: navigate`                                      | `403 CROSS_SITE_NAVIGATION_LOGIN_BLOCKED` |
| Sign-in or sign-up without a cookie, without `Origin` and `Referer`, with a `Sec-Fetch-*` header (for example `Sec-Fetch-Mode: cors`) | `403 MISSING_OR_NULL_ORIGIN`              |
| Without a cookie and without `Origin`, `Referer` and `Sec-Fetch-*` headers                                                            | Permitted (non-browser client)            |
| `callbackURL` that is not on the trusted origin                                                                                       | `403 INVALID_CALLBACK_URL`                |

The integration tests cover all rows except the two `Sec-Fetch-*` rows (`apps/web/tests/integration/auth-origin.test.ts`). The independent v0.0.4 verification saw the `Sec-Fetch-Mode: cors` row against `next start`: the Node.js `fetch` function sends this header. The rule is in `validateFormCsrf` of Better Auth 1.7.32 (`api/middlewares/origin-check.mjs`).

For `Origin: null` with `Sec-Fetch-Site: same-origin`, Better Auth can read the origin from the request URL. It checks that origin against the same trusted origin list.

### Project write routes (Implemented, v0.1 first slice)

The project routes under `/api/v1` check the session first. Then they require an `Origin` that equals `BETTER_AUTH_URL` before they read the request body. A missing, null, or different origin gives `403 FORBIDDEN`. The routes use the configured origin. They do not use a Host, Referer, or forwarded header to set the trusted origin. The JSON body limit is 4096 bytes.

## Registration restriction (Implemented, v0.0.3)

Only the email addresses in `SIGNUP_ALLOWED_EMAILS` can register.

- The value is a comma-separated list. The server removes spaces at the start and end of each entry and changes it to lower case. It removes empty entries.
- An empty or missing value rejects all registrations.
- A rejected registration gets `403 SIGNUP_NOT_ALLOWED`. The message does not contain the email address.

The server checks the list at two points:

1. A request hook (`hooks.before`) on `/sign-up/email`. It runs before the account lookup. Thus an email that is not on the list gets the same response when an account for it exists and when no account exists. An attacker cannot use sign-up to find which emails have accounts.
2. A user-creation hook (`databaseHooks.user.create.before`). It checks user creation through the Better Auth adapter.

Registration returns the same success response for a new or existing allowed address. A new account requires activation by email.

## Rate limits (Implemented, v0.0.3)

Better Auth selects a limit from the request path. It checks the default rule, then its built-in rules, then the exact path in `customRules`. The last rule that matches applies. The table shows the limits in proxy modes. See [Client IP](#client-ip-implemented-v08) for the private-access limits.

| Path (after `/api/auth`)                                     | Rule source                           | Limit                     |
| ------------------------------------------------------------ | ------------------------------------- | ------------------------- |
| `/sign-in/email`                                             | `customRules`                         | 5 requests in 60 seconds  |
| `/sign-up/email`                                             | `customRules`                         | 3 requests in 60 seconds  |
| `/send-verification-email`, `/request-password-reset`        | `customRules`                         | 3 requests in 60 seconds  |
| `/reset-password`                                            | `customRules`                         | 5 requests in 60 seconds  |
| `/sign-out`, `/get-session`, `/verify-email`                 | Default rule                          | 30 requests in 60 seconds |
| All other paths, and wrong methods (see "Enabled endpoints") | None. `404` or `405` before the limit | Not counted               |

- The counters are in the database (`RateLimit` table, `storage: "database"`). All server instances use the same counters.
- In proxy modes, the counter key is `<ip>|<path>`. In private mode, Better Auth uses `no-trusted-ip|<path>` in production. Address counters use an HMAC of the normalized email address. The key also contains the request path or the shared activation scope.
- Requests that reach the rate limiter count even if authentication later rejects them. Password reset requests also have a limit of 3 requests per email address per 60 seconds. In private mode, the resend and reset paths each have a shared limit of 30 requests per 60 seconds.
- Registration and resend share a limit of 3 activation requests per email address per 60 seconds. The server applies this limit before it looks up the account. When a request exceeds this limit, the server gives the usual success response, sends no mail, and keeps any current activation link valid.
- When a client exceeds an HTTP request limit, the server returns `429` with the header `X-Retry-After` (seconds).
- The window starts again 60 seconds after the last permitted request. Requests that get `429` do not move the window.
- The Better Auth IP limits apply to HTTP requests to `/api/auth`.

**Concurrency:** one guarded `UPDATE` decides if a request is permitted. The integration test sends 20 concurrent sign-in requests from one IP, five times. Each time, exactly 5 requests are permitted.

**Risk:** the first request for a key inserts a row. After that, each counted request for the key uses an interactive database transaction. A large burst of requests to the enabled endpoints can use all connections in the pool. Prisma then cannot start the transaction in time and stops the request with `P2028`. The server then returns the generic `500` response (see "Logging"). Unknown paths no longer add rows or transactions. Mitigation: Vercel Deployment Protection (v0.0.7, refer to "Deployment Protection").

### Client IP (Implemented, v0.8)

The authentication handler removes `x-devws-client-ip` from each incoming request. It sets this internal header only when it gets a valid address from the configured proxy. Better Auth uses only the internal header for HTTP rate limits and `Session.ipAddress`. Better Auth keeps the first 64 bits of IPv6 addresses and converts IPv4-mapped IPv6 addresses to IPv4.

| Settings                                                        | Address selection                                                                                         |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `AUTH_TRUSTED_PROXY=none` and `TRUSTED_PROXY_HOPS=0` (defaults) | Ignore all client IP headers.                                                                             |
| `AUTH_TRUSTED_PROXY=none` and `TRUSTED_PROXY_HOPS=N`            | Use the Nth address from the right of `X-Forwarded-For`. Each entry must be a plain IPv4 or IPv6 address. |
| `AUTH_TRUSTED_PROXY=vercel` and `TRUSTED_PROXY_HOPS=0`          | Require one plain IP address in `X-Forwarded-For`. Use this setting only on Vercel.                       |

- Keep all requests on the same trusted path before you set a positive hop count. The app cannot verify the proxy path from a request header. [Self-hosting reverse proxy configuration](self-hosting.md#reverse-proxy-implemented-v08)
- In proxy modes, an authentication request with a missing, short, or malformed chain receives HTTP 400 before it changes a rate-limit counter.
- Use zero hops without Vercel for private single-user access only. Sign-in and registration for addresses outside the allowlist use a counter for each path and normalized email. Each credential path also has a shared cap of 1,000 requests per 60 seconds. Production stores an empty session IP. Development and tests use `127.0.0.1`.
- Vercel sets `X-Forwarded-For` at its edge. The earlier hosted check covers the deployment tested that day. [Vercel request headers](https://vercel.com/docs/headers/request-headers#x-forwarded-for), [Deployment record and check procedure](deployment.md#auth_trusted_proxyvercel-implemented-v007)
- `auth-client-ip.test.ts` checks the counters and session IPs for the default, Vercel, and two-hop modes.
- The Herdr intake limits use a shared ingress counter and one counter for each authenticated device. They do not use IP addresses. Application logs do not include client IP headers.
- `BETTER_AUTH_URL` sets the public origin for cookies, authentication, browser mutations, and the early sign-in redirect. The app does not set this origin from `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto`, or `Forwarded`.

## API authorization (Implemented, v0.0.4)

The functions are in `apps/web/src/modules/workspaces/authorization.ts`. The `/api/v1` handler and the route functions use them. Refer to [docs/api.md](api.md) for the responses.

| Function                                                     | Rule                                                                                                                             |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `requireAuth(headers)`                                       | Checks the session on the server. No session, an expired session or a changed session gives `401 UNAUTHENTICATED`.               |
| `requireWorkspaceMember(principal, workspaceId)`             | Reads the membership from the database. A non-member and a workspace that does not exist get the same `404 WORKSPACE_NOT_FOUND`. |
| `requireWorkspaceRole(principal, workspaceId, allowedRoles)` | A member without an allowed role gets `403 FORBIDDEN`. A non-member gets `404`.                                                  |

- A workspace ID from the client is input. It is not authorization. Each workspace-scoped query uses the `workspaceId` that `requireWorkspaceMember` or `requireWorkspaceRole` returns.
- The `Principal` (`userId`, `authMethod`, `sessionId`) does not contain the session token.
- `requireAuth` forwards the refreshed session cookie and the cleared session cookie to the response.
- By default, `requireAuth` repairs an incomplete Personal setup with the idempotent bootstrap. When the repair fails, the request fails with `500` (fail closed). With `readOnly: true`, it checks the verified session without a refresh or setup repair. It always uses the internal read-only Better Auth instance and ignores `options.auth`. This instance uses `deferSessionRefresh` to prevent expired-session deletion during this GET check. The check still rejects expired sessions. The public authentication routes use the default instance. The workspace access checks still apply.
- The Better Auth rate limits apply to `/api/auth`. Herdr intake and ZIP exports have their own request limits. See [Herdr intake limits](#client-ip-implemented-v08) and [Data export quotas](api.md#data-export-implemented-v08).

**Risk (dependency on better-call internals):** `requireAuth` finds a Better Auth error by `error.name === "APIError"` and `statusCode`. It reads the cookie headers of the error from the `better-call` header symbol (`Symbol.for("better-call:api-error-headers")`). These are internal details of `better-call` 1.4.6. A Better Auth upgrade can change them. Then a `401` can become a `500`, or a cleared cookie is not forwarded. `apps/web/tests/integration/api-v1.test.ts` finds such a change. The test makes Better Auth throw its `401` `APIError` (a session that is deleted during a refresh). It then makes sure that the response is `401 UNAUTHENTICATED` with exactly one cleared session cookie. `requireAuth` copies only the header symbol, because Better Auth puts the merge of the context headers and `error.headers` into the symbol. A copy of both would send the same cookie two times.

### Display names and Team names (Implemented, P4a and P7)

Both name changes require a web session and the exact Origin. The server rejects bearer tokens and extra fields. For `PATCH /api/v1/me`, the session supplies the user ID. Registration, activation and the display name change use the same name check.

For `PATCH /api/v1/workspaces/{id}`, the server checks the Owner role. It locks the Team row and checks the owner ID and the membership again. Removal and ownership transfer use the same lock order. If a transfer finishes first, the former Owner cannot rename the Team. A name gives no access rights.

### Account preferences and cost reports (Implemented, F1)

`PATCH /api/v1/me/preferences` requires a web session and the exact Origin. The server uses the user ID from the session. It accepts only the time zone, currency and appearance. It checks the zone with the calendar library and PostgreSQL. Validation errors omit the input.

Only the current Personal or Team Owner can read the development cost report. The transaction checks ownership and reads the Owner's time zone and report data from one snapshot. A transfer gives this access to the new Owner. The report does not identify workers.

### Tracked time per project (Implemented, P3)

Only the current Personal or Team Owner can read `GET /api/v1/workspaces/{id}/project-figures`. The server requires a live web session. It does not refresh the session. A read-only transaction checks ownership and reads the time zone, projects and saved entries from one snapshot. The response excludes worker identities, timers and prices. It uses `Cache-Control: no-store`.

### Team management and invitations (Implemented)

The server checks current Team membership for **Management**. Only the Owner can open **Invitations** or use the old members address. A transfer, removal or departure requires the membership version from the confirmation. The Team overview does not contain membership versions. Before submission, a change to the displayed roster triggers a version check for an open transfer or removal dialog. The server rejects a different version even if the overview did not change. The last successful rename sets the Team name.

If **Members** or **Management** detects a change to the user's role before the app sends a request to change the Team, the app cancels the action. This includes the account check before submission. After the app sends the request, a roster or role change cannot replace the submitted version or determine the result.

**My teams** lists memberships for the signed-in account. **Incoming invitations** requires proof of the current email address to list invitations. The app gives the same answer for an unknown account, an unverified account, a current member or a pending invitation. After acceptance, the server matches the invitation to the account and a current membership before the browser opens **Members**. The invitation ID stays out of the address.

### Team member overview (Implemented, T1)

On 2026-12-24 the owner approved access to the names and roles of all current Team members for each current member. This includes Admins and Viewers. The overview identifies each member by user ID. Only the Owner can read the roster with membership versions.

The overview requires a browser session. It uses the same sharing rules as the online list and the shared work status list. These rules also apply to the Owner and to the caller's own row. The server does not send sharing settings, email addresses, timestamps, tasks or session descriptions. It prevents caching and skips the routine request log and session refresh.

### Team last active (Implemented, T2)

Only a current Team member can read or change their own last active preference. The server checks the browser session and Team membership. Writes require the exact permitted Origin and the current membership version. The preference routes and activity signal omit the request log. The server sends no saved hour in responses, headers, errors or logs.

Consent starts off for each membership. Online presence and work status give no consent for last active reporting. Only a page activity signal for the same Team can set the hour. A visible Team page with focus checks consent before it sends a signal. Online presence or last active must be on. The server checks the membership version and updates only the fields with consent. The overview shows only a [relative range](api.md#last-active-implemented-t2). The personal export includes the preference. The workspace export excludes both fields.

### Authorization matrix (Implemented, v1.0 preparation slice 2)

- `apps/web/tests/setup/authorization-matrix.ts` contains one access rule for each OpenAPI operation. The session columns refer to membership of the requested workspace. A platform admin has no workspace access unless the account has the necessary workspace membership. A removed member keeps access to their own account.
- `apps/web/tests/unit/authorization-matrix.test.ts` compares the operation IDs, credential schemes, and denial status codes with OpenAPI. It also checks the list of pages in `apps/web/tests/setup/page-authorization-matrix.ts`. A new API operation or app or admin page must have a matrix entry.
- `apps/web/tests/integration/authorization-matrix.test.ts` uses the real route handlers and the guarded test database. It checks anonymous requests, the current platform role, and the missing and cross-site Origin cases for each cookie write. It checks access to the current account, a workspace, and the Team roster with the session principals in the matrix. The tests use synthetic records. Each group has its own records for writes.
- The integration suite also checks successful calls to 39 additional operations with the applicable signed-in accounts. It uses saved Personal and Team workspace records, including a project, task, client, rate, time entry and invoice. The tests check the saved record IDs in the API responses. They also check account writes, export downloads, Team preferences and platform admin reads.
- The matrix checks terminal token purpose, timer control permission, token revocation, project binding and task access. It checks active and revoked Herdr devices in two Personal workspaces and verifies the workspace of saved submissions. It checks signed report intake and status requests, invalid signatures and exact retries. The tests in `authorization-matrix-controls.test.ts` check 152 operations. For each operation, they send the machine credential types outside its access rule. The six types are timer read and start, timer control, task read, Herdr device, report signature, and report status signature. The tests check success with the permitted session or machine credential and check continued public access. The seven operations with a machine access rule skip the matching credential types in this loop. Separate positive cases check timer read and start with a read and start token, timer read, pause and stop with a control token, task list and detail with a task-read token, device intake, and signed report intake and status.
- The operation controls check all 118 workspace operations with saved records. They check the response and effect of a permitted request. For writes, the permitted control and the denial cases use separate records. The tests change the principal or one path ID for the denial. They compare an ID from another workspace with an ID that does not exist. For 104 parent path fields in 64 operations, the tests also use related child records from the other workspace. Both requests use the same child IDs. Where applicable, the requests also use related body IDs from the same workspace. A count check makes sure that the matrix includes these 104 pairs, 222 single-field pairs and eight related body pairs. The tests check both errors against the expected status, code, message and request ID. They also compare the response bodies and stable headers. For each denied write, the tests compare database snapshots of the business records and related events. The snapshots include all columns of the business and event tables. The `Session`, `Account`, `Verification` and `RateLimit` tables are outside the snapshots. Additional cases check project, client, entry, member, invitation, association, and Herdr agent IDs in request bodies, and project and device IDs in queries. A monitor filter returns an empty result for both a foreign and an absent device. The matrix also checks saved and absent admin IDs with the current platform role, and access to workspace export with a workspace Admin role.
- Slice 3 adds `apps/web/tests/integration/authorization-matrix-sessions.test.ts`. The tests generate 1,520 cases from the 152 OpenAPI operations and the ten session principals. These are anonymous, unrelated signed-in user, Personal Owner, Team Owner, Team Admin, Team Member, Team Viewer, removed member, platform Admin, and demoted platform Admin. Each case calls the route handler with the guarded test database. The tests check the status and error code for each denial. They check the published response schema for successful JSON responses and check the download or redirect for other successful responses. A permitted invitation request has a pending invitation for that account. A permitted Team Member status request has a task assignment for that member. The tests use shared read fixtures and separate records for permitted writes. They compare business and event table snapshots for each denied write. The count check and the inventory unit test require an entry for each operation and session principal. The role coverage test reads the workspace types and roles from the contract and checks the corresponding memberships and columns. A Personal workspace has only its Owner. The invitation test checks that the Owner cannot invite another account to a Personal workspace and that no membership or invitation is added. Personal Admin, Member, and Viewer roles cannot be created through the membership flows.
- `apps/web/tests/e2e/authorization-pages.spec.ts` uses the loopback test server. It checks access to the app and admin pages with anonymous and signed-in accounts. It uses saved workspace, project, task, entry, invoice and feedback records. Admin pages return the not-found page for anonymous and demoted accounts. App pages redirect anonymous accounts to sign-in. An account page permits a signed-in account to read its own information.
- The browser test checks Team owner and member access, owner-page denials for members, workspace Admin access to settings, and the loss of Team access after removal. It checks incorrect workspace types, unrelated platform roles, and nested IDs from a different workspace with valid parent IDs.
- The domain tests check project token scopes and revocation, Herdr device access and revocation, and signed report access and repeat requests. See `integration/terminal-start.test.ts`, `integration/terminal-tasks.test.ts`, `integration/herdr-intake.test.ts`, and `integration/report-intake.test.ts`. Exact report replays can receive a successful duplicate response. A Herdr device sends observations to its own workspace binding.

To add an API operation, add its `operationId` and access rule to the API matrix. Add domain tests with valid inputs for each newly permitted credential or role. Add checks for the documented denials. To add a page, add its file-system path and access rule to the page matrix. If it has new path parameters, add synthetic records for those parameters to the browser test. Run the unit, integration and browser tests in [docs/testing.md](testing.md).

<a name="authorization-coverage-limits-planned"></a>

### Authorization coverage limits (Implemented, v1.0 preparation slice 3)

The matrix lists all published operations and app pages. The session tests execute one request for each operation and session principal in the inventory. They use the operation input and resource state for that case. The domain tests check other inputs, resource states and workspace role conditions. The matching machine cases do not cover every permitted action and input. For example, they do not check a start with a control token. The permitted timer transitions have response checks. The device and report positive cases also check saved records. The checks of denied writes cover saved business records and events. Changes to the four excluded tables, mail delivery and external side effects remain outside these snapshot checks. Domain tests cover additional business conditions, including invitation state, task assignment, archived projects, pagination cursors, timer transitions, and report binding, changed content and stale requests. Keep the domain-specific authorization tests.

## Work session privacy (Implemented, S2)

Only the caller's browser timer and personal export expose the caller's running task selection and description. Project sharing gives no access to these details. Terminal credentials cannot set or read them. Timer receipts exclude both fields.

A current Team member can read and correct their own completed sessions. The Team Owner can read all completed sessions but cannot change another person's task selection or description. Removal closes unfinished work and ends access to the Team's session routes. The recorder retains their own session description, task ID and project ID in the personal export. The export excludes the former Team's task titles and project names, even after a task rename or ownership transfer.

Only the Team Owner can set details on Team time entries. For each Team where the caller has no billing rights, the personal export omits `taskId`, `description` and `billable` from all time entries. This protects Owner notes on entries that predate session links. The same rule applies to current and former members. See [export scope](data-export.md#work-session-details-implemented-s2).

## Finance CSV access (Implemented, F6)

Only the current Personal or Team Owner can download the cost report or invoice list. Both routes require a browser session and reject tokens. Each route checks ownership and reads the data in the same repeatable read transaction as its JSON route. The invoice POST requires the exact Origin. It reads the filters from the body and does not refresh the session. Search text stays out of URLs, logs, file names and errors.

Both responses use `Cache-Control: no-store`. The server protects text cells with `csvTextCell`. The files exclude worker identities and invoice lines. A request can select up to 500 projects for the cost report or 10,000 invoices for the list.

## Financial history and client totals access (Implemented, F5a)

Both GET operations require a browser session and the current Personal or Team Owner role. The server rejects tokens. It checks the session and the Owner role in the same read-only repeatable read transaction as the report. Both reports omit worker identities. They use the database transaction time and send `Cache-Control: no-store`. They do not refresh sessions. The time entry list and detail GET operations refresh active sessions before the read-only data transaction.

## Uninvoiced work and budget access (Implemented, F4)

The two reports require a browser session and the current Personal or Team Owner role. Machine credentials cannot grant access. The server checks the session and ownership in the same read-only repeatable read transaction as the report. It scopes entries, prices, invoice lines and project filters to the workspace. A foreign filter ID gives the same empty result as an absent record. The server sends `Cache-Control: no-store`.

Only the Owner can see invoice details on time entries, completed session intervals and work history rows. The server checks ownership before it reads invoice lines. A Team Admin, Member or Viewer can read permitted work without an `invoice` field. The personal export also omits that field.

## Workspace invoice access (Implemented, F3)

Only the current Personal or Team Owner can search invoices. The server requires a browser session and the exact Origin. It rejects tokens. The request does not refresh the session or repair account records. Each page uses a read-only repeatable read transaction. A Team transfer changes access on the next request. The cursor binds the position to the workspace, reader, filters, date range and sort order. The response has `Cache-Control: no-store`. Neither invoice list includes line text, payment history or worker identity.

## Invoice line access (Implemented, F2b)

Only the current Owner can read or edit invoice line text. The Owner can read all project tasks, including tasks linked to work by current and former Team members. Invoice queries use the task in the same workspace and project. They exclude session descriptions and recorder identities. Only draft lines permit edits. The invoice document displays the saved text as plain text.

## Daily work access (Implemented, F5b)

`GET /api/v1/workspaces/{id}/daily-work` requires a live web session. The server skips session refresh and sets `Cache-Control: no-store`. One read-only transaction at `REPEATABLE READ` checks the session, membership and ownership. It reads the time zone, projects and saved work in the same snapshot.

Daily work uses the work history access checks. Only the current Owner with the Owner role can read all work, including work of former members. For other Team members, the query checks the entry recorder and the start receipt of each linked session. It excludes billing fields from the query and the response. No response contains amounts or recorder IDs.

## Personal workspace Overview

The server selects the signed-in user's Personal workspace. The page uses the shared `AccountMarker` check on return. Its `apiFetch` requests wait for a pending `returnCheck`. The workspace routes check access to the requested data. The page does not read Team reports or send requests to GitHub. The project search can return a saved repository name. Overview reads work history, session intervals and agent history through the same account check. The selected dates and report contents stay out of the page address. Each chart uses SVG without inline styles. On a document restore, the browser reloads the page.

## Project pages (Implemented)

The server checks project membership before it opens a project or redirects a project task list. Only the current Owner can open project **Settings** or **All entries**. The server checks ownership before it loads client choices, rates, repository links or CLI token records for Settings. The Team project header and project response omit the client and budget for other members.

Overview, GitHub and Reports check the account and workspace role when the tab regains focus or becomes visible. They repeat this check each minute while visible. Each return cancels an earlier check. A timer waits for the current check to finish. A change of account, role or membership clears the page before it reloads. The page checks access again after the reload. If access is denied again before a successful check, the page shows **Retry**.

Overview uses the project access check before it starts a group of reads. Only Owners request the billing split, rates, financial history and budgets. Only Personal Owners request agent readings. A Team member without ownership receives only their own work history. The shared status list requires both a shared state and a matching shared project. The page keeps results and drafts in memory. It does not save them in browser storage or the address.

Settings checks the account, access and archive state on return and before a write. While visible, it checks each minute. With unsaved input or an open dialog, it checks every five seconds. A return cancels a background read and starts a new check of the account. If some values are missing, Settings reads the full set again. If you return during an action, Settings checks once when the action ends, even after cancellation. The timer starts no check during an action or a read. A new action can interrupt a background read. Settings ignores canceled replies. Settings accepts a complete set of values only for the same account and project. It ignores older revisions. After archive or restore, the page uses a status word in browser history to announce the result once. This word contains no project data. An error page can remove it. In this case the next load shows the saved state without the result message. If the Owner loses access during a save, Settings clears the private data and shows the access message. The API checks authorization on each request. Project changes include the saved revision. A returned token is available only in the current document. The page clears it when you leave. If you save a copy of the page while the token is visible, the copy can contain the token.

## Project search access (Implemented, P2)

`POST /api/v1/workspaces/{id}/projects/search` requires a browser session and the exact Origin. The server rejects tokens and skips session refresh. It accepts filters only in a strict JSON body. Responses use `Cache-Control: no-store`. Logs and errors omit the search text.

The project list and search check the live session and workspace membership in a read-only repeatable read transaction. Personal access requires the Owner role and the matching owner ID. The project query joins the current Team membership for all roles. The same snapshot supplies project rows, saved connections and task counts. The server uses the project page rules for the repository name and status. It omits the URL, verification time and reason for loss of access. It excludes clients from the search for all roles.

## Task search access (Implemented, T3)

`POST /api/v1/tasks/search` requires a browser session and the exact Origin. The server rejects terminal tokens. The session check does not refresh the session. A read-only repeatable read transaction checks the session again. Both the count query and the page query join tasks to the caller's current membership. Personal access also requires the Owner role and the matching workspace owner ID. All Team roles can read the same tasks, assignees and saved task links.

The cursor binds the position to the user, filters, sort and page size. Each request checks access again. The server reads no timer, session history, billing or presence data for a task. It accepts search text in the JSON body only. Request logs and errors omit the text. Responses use `Cache-Control: no-store`.

## Work history access (Implemented, S3)

Work history search requires a read-only browser session check and the exact Origin. The server accepts a JSON body of up to 4,096 bytes. One database snapshot supplies membership, workspace ownership, the caller's time zone, rows and totals. Only the actual Owner with the Owner role can read billing fields or use billing filters. A Team member must own the timer entry and the start receipt for a linked session. An older entry must identify the caller in `timerUserId`. A member cannot read or search Owner notes on a separate entry.

Send the search text in the POST body. This keeps it out of URL logs and traces. The application logs only the fixed route path for the address. Logs and validation errors exclude the search text. The cursor contains a digest of the filters, caller, role scope and dates. The server checks access on each page.

## Logging (Implemented, v0.0.3; pino from v0.0.4)

Rule: logs contain only fixed messages, fixed event names, status numbers, durations, error class names, safe error codes, the request ID and the opaque user ID. They do not contain request data (URLs with a query string, emails, names, passwords, tokens, cookies, IP addresses, headers, bodies), error messages or stacks.

### Logger (Implemented, v0.0.4)

- All server logs go through `getLogger()` in `apps/web/src/lib/logger.ts` (pino 10.4.0). The logger writes one JSON line per entry to `stdout`, synchronously through `process.stdout.write`. There is no transport and no `pino-pretty`.
- Each line has `level`, `time` and `msg`. It has no process ID and no host name. In a request, each line also has `requestId` and, after authentication, `userId`.
- `userId` is the opaque user UUID. The user decided to permit it in request logs, so that the logs of one request can be traced. Emails and names are never logged.
- The `/api/v1` handler writes one line per request: `event: "api.request"`, `method`, `route` (the route pattern, for example `/api/v1/workspaces/[id]`, never the URL with the query), `status` and `durationMs`.
- Errors: for each error, the log has only `error: { name, code }` (`reduceLogArg`). The log never contains an error message or a stack. A hook in the logger reduces each `Error` argument in the same way. The logger also reduces each value under the keys `err` and `error` to `{ name, code }` (pino `serializers`). Thus the key `err` or `error` can occur in a line, but only with this reduced value. A later call such as `getLogger().error({ err })` cannot write a message, a stack, a body or headers. This rule applies to all errors, also to unknown errors (`event: "api.unhandled_error"`). The plan said "logged with stack". The implementation does not log the stack, because a message or a stack can contain values, hosts or SQL (v0.0.3 rule).
- Redaction: pino replaces these keys with `[Redacted]` (`REDACT_PATHS`): `authorization`, `cookie`, `set-cookie`, `password`, `token`, `secret`, and the same keys one level deep. This is a second layer only. The code does not log headers, bodies, passwords, tokens, cookies or secrets.
- `apps/web/tests/unit/logger.test.ts` checks the redaction and the error reduction. `apps/web/tests/integration/api-logging.test.ts` and `apps/web/tests/integration/auth-logging.test.ts` parse the JSON lines. They make sure that the lines contain no password, email, name, session token, cookie value, secret, IP address, error message or stack, also when errors are forced.

### Authentication logs (Implemented, v0.0.3)

- Better Auth logs go through `safeAuthLog` in `apps/web/src/lib/auth.ts`. The log level is `warn`. Debug and info messages are not written. `safeAuthLog` is the filter. From v0.0.4, it writes through the pino logger (`component: "better-auth"`). The pino redaction is a second layer.
- `safeAuthLog` writes a message only when it is in a list of fixed Better Auth messages (`FIXED_LOG_MESSAGES`). For the messages `Invalid <label>: <value>` (for example `Invalid callbackURL: <URL>`), it writes only `Invalid <label>`. It writes all other messages as `Unlisted log message`.
- `safeAuthLog` reduces each extra argument to the error class name and the error code. A name or a code with another format (for example with `-`, `@` or lower case in a code) is not written.
- Each response with a status of 400 or more is logged as `API error <status>`, with the error code from the JSON body when the code has a safe format. Client errors (4xx) are warnings. Server errors (5xx) are errors.
- Unexpected errors (for example a database error): Better Auth throws them out of the handler (`onAPIError: { throw: true }`). The handler logs `Unexpected error` with the class name and the code only. The response is `500` with the fixed body `{"code":"INTERNAL_SERVER_ERROR","message":"Internal server error."}`. Better Auth `5xx` responses get the same fixed body.
- Errors that occur before the handler runs (for example an `EnvValidationError` from `getAuth()` when a `BETTER_AUTH_*` value is missing or not valid): the route `apps/web/src/app/api/auth/[...all]/route.ts` catches them. It logs the event `auth.unhandled_error` with the class name and the code only. The response is `500` with the same fixed body and `x-request-id`. Thus Next.js does not log the message or the stack.
- Without `throw: true`, `better-call` (a Better Auth dependency) writes `# SERVER_ERROR` and the full error to the console. An error in the rate limiter went to the Next.js error log with the message and the stack. The handler now stops both.
- A failed sign-in writes `Invalid password` or `User not found`. The server logs can show the difference between the two cases. The response to the client does not show the difference.
- A failed personal workspace bootstrap writes one fixed message (`event: "bootstrap_failed"`) with the error code only. Only the `/api/auth` hooks write this line. That route sets the request ID but not the user ID, so the line has `requestId` and no `userId`.
- Telemetry is off (`telemetry: { enabled: false }`).
- From v0.0.4, the `/api/auth` route runs in a request context. Its log lines have the `requestId` of the response.
- `apps/web/tests/integration/auth-logging.test.ts` captures `console`, `stdout` and `stderr`. It makes sure that a callback URL with a synthetic token, and forced database errors in an endpoint and in the rate limiter, write no token, URL, email, password, error message or stack.

**Limit:** a Better Auth upgrade can add or change messages. Changed messages are written as `Unlisted log message` until the list is updated.

### Server component errors (Implemented, v0.0.5)

Next.js writes an error that a server component throws to stderr. That output contains the error message, the `cause` chain and the stack. A database error message can contain the database host. Thus:

- `toPageFailure` and `withPageErrors` in `apps/web/src/lib/page-errors.ts` catch errors when the page loads. This includes the session, Personal workspace, time zone and checklist reads on Overview.
- They log `page.unhandled_error` with `error: { name, code }` only. Then they throw a new error with the fixed message `Page request failed` and no `cause`.
- They throw the Next.js control-flow errors (`redirect()`, `notFound()`, dynamic rendering signals) again without a change (`unstable_rethrow`).
- `apps/web/tests/unit/page-errors.test.ts` and `apps/web/tests/integration/page-session.test.ts` cover this.

**Limit:** Next.js still writes its own line for the new error. The v0.0.5 browser check (database not available) shows this output:

```
⨯ Error: Page request failed
    at d (.next/server/chunks/ssr/<chunk>.js:1:50992)
    at k (.next/server/chunks/ssr/<chunk>.js:1:51395) {
  digest: '<number>'
```

The line has the fixed message, two stack frames of the compiled framework code and a digest. It has no database host, no database message and no `cause`.

**Limit:** the router of Next.js can log text from a request target that is not valid, before the route handler runs. An example is `TypeError: Invalid URL` with `input: 'http://[ANYTEXT]/...'`. This can occur on all paths, not only on auth paths. The text comes from the request of the attacker. Thus it does not contain secrets of users. But an attacker can add text to the log. v0.0.4 examined this again: no change. Next.js writes this text through the console before application code runs, so the pino logger cannot filter it.

## Content Security Policy (Implemented, v0.8)

- Next.js sets a restrictive `Content-Security-Policy` by default. This policy denies resource loads, forms and framing. It applies to API responses and proxy redirects. An unmatched API path returns a JSON 404.
- The proxy replaces that policy for paths outside the API because a missing page or asset can return an HTML 404. It puts a new random nonce in the request and response policies. Next.js uses the request policy to add the nonce to its scripts and styles. The root layout calls `connection()` to render each page on request.
- The production policy blocks inline scripts that have no matching nonce. Scripts and fonts can load from the application origin. Development permits `unsafe-eval` for React and inline styles for development tools.
- Requests with prefetch headers also get the policy and the optimistic session check. Client headers cannot supply the nonce or disable the policy.
- The proxy adds the policy to trailing-slash redirects. Next.js normalizes repeated slashes before it calls the proxy. Those early redirects and host-generated errors are outside the application header rules.

## Security headers (Implemented, v0.8)

| Header                       | Value                                                 |
| ---------------------------- | ----------------------------------------------------- |
| `Content-Security-Policy`    | Enforced policy with `frame-ancestors 'none'`         |
| `Strict-Transport-Security`  | `max-age=31536000` on public HTTPS in production mode |
| `Referrer-Policy`            | `strict-origin-when-cross-origin`                     |
| `Permissions-Policy`         | `camera=(), microphone=(), geolocation=()`            |
| `X-Content-Type-Options`     | `nosniff`                                             |
| `Cross-Origin-Opener-Policy` | `same-origin`                                         |
| `X-Frame-Options`            | `DENY`                                                |

The separate GitHub receiver uses the restrictive policy and the same browser security headers. On Vercel, the web app uses the scheme from the Vercel forwarding header and the receiver uses the Vercel request URL. For self-hosting, the configured proxy supplies the public scheme. Browser tests check these headers on pages, API responses and the invoice print view. The browser fixture checks for CSP violations during the test.

## Request limits and error bodies (Implemented, v0.8)

The API checks both the declared length and the bytes it reads. The default JSON limit is 4,096 bytes. Individual routes can set a different limit. The bounded reader also stops after 2.5 seconds. Valid requests above the byte limit receive `413 PAYLOAD_TOO_LARGE`. A malformed body or a read timeout receives `400`. A failed authentication or Origin check can stop a request before the body check.

The authentication handler also limits POST bodies to 4,096 bytes. The GitHub receiver keeps its separate 1 MiB limit. Unexpected server errors use fixed response messages. Error bodies contain no stack trace or internal error message.

## Dependency and secret controls (Implemented, v0.8)

CI checks all workspace dependencies for high and critical audit findings. The reviewed entry for `GHSA-7589-6fvf-x4pw` covers Effect 3.20.0 through the Prisma CLI. The finding concerns a schema regular expression. The deployed request handlers do not use that CLI dependency. Remove the entry when the lockfile resolves Effect 3.22.1 or later. Review the entry by its recorded date.

The ESLint team [ended support for ESLint 9](https://eslint.org/version-support/) on 6 August 2026. It no longer provides security fixes for ESLint 9. The project uses ESLint only for development and CI. The project accepts this risk until the [Next.js lint plugins support ESLint 10](maintenance.md#major-versions-on-hold-implemented).

CI verifies the checksum of its secret scanner and checks changed lines before tests. The scanner uses fixed patterns and a path-specific allow-list of synthetic values. It cannot detect every possible credential. See [CI checks](deployment.md#dependency-and-secret-checks-implemented-v08).

The [threat model](threat-model.md) lists the write routes, their controls and the remaining production checks. Use the [private reporting procedure](../SECURITY.md) for suspected vulnerabilities.

## Appearance cookie (Implemented, P4b)

The server uses `devws-appearance` on HTTP. On HTTPS, it uses `__Host-devws-appearance` and sets `Secure`. The server uses the configured `BETTER_AUTH_URL` for both the appearance cookie and the session cookie. The appearance cookie has `Path=/`, `HttpOnly`, `SameSite=Lax` and no Domain attribute. Its life is 365 days.

Only a successful PATCH that includes `appearance` or a successful sign-in writes this cookie. The value is `light` or `dark`. For `SYSTEM`, the server clears the cookie with `Max-Age=0`. It contains no account or session data. The server never uses it for authorization.

The server reads the saved appearance in the transaction that creates the session. If the preferences row is missing, the server uses `SYSTEM`. If the read fails, the server rolls back the transaction and returns HTTP 500 without cookies.

A failed sign-in leaves the cookie unchanged. Sign-out keeps the theme visible on the sign-in page. The next successful sign-in applies the saved choice of that user. A session refresh does not change the theme.

## Page sessions (Implemented, v0.0.5)

Server components cannot set cookies. A session refresh in a server component would extend the session in the database, but the browser would not get the new cookie. Thus:

- Server components read the session through `getPageSession` and `requirePageSession` in `apps/web/src/lib/page-session.ts`. These functions call `requireAuth(headers, { refresh: false })`. Better Auth then reads the session without a refresh (`disableRefresh`). Personal setup repair runs by default. The shared app and workspace layouts and both Herdr pages use `requirePageSession({ readOnly: true })` to skip repair. The app layout reads the account ID for the page guard.
- On a page load or a refresh, a valid session can create missing Personal setup for its own account, but an API request with a different account ID cannot repair that setup.
- On `router.refresh()`, the app and admin layouts give `AccountMarker` the account ID from the server session. If the ID matches the original account, the page keeps its local state. If the ID changes, the guard renders neither account's content. It clears the entire document body, including inline scripts and hidden blocks that React has not yet moved into the frame. The browser reloads the document once. It removes the current query, fragment and history data. It sets the workspace access flag to prevent a second reload for a workspace denial.
- `getPageSession` returns `null` when there is no valid session. `requirePageSession` redirects to `/sign-in`. Other errors go to the error page (`500`). The log has only the class name and the code of the error (refer to "Server component errors").
- The layout for `/app` (`apps/web/src/app/(app)/app/layout.tsx`) has the component `SessionKeepAlive`. It sends one `GET /api/v1/me` request after the page loads and reads the response body to its end, so that the request finishes. This route refreshes the session when `updateAge` has passed and sends the new cookie. A `401` response normally sends the browser to `/sign-in`. After a password change, the Security tab keeps the confirmation and shows a sign-in link.
- The project does not use the Better Auth plugin `nextCookies`. On a full page load (a document request without the `RSC` header), this plugin lets Better Auth extend the session in the database. It then cannot set the cookie, and it ignores the error. The database expiry and the cookie expiry would then be different.
- `apps/web/tests/integration/authorization.test.ts` makes sure that `refresh: false` does not change `expiresAt` and gives no `set-cookie` header. `apps/web/tests/integration/page-session.test.ts` makes sure that `readPageSession` does not change `expiresAt`, and that it returns `null` for a missing, changed, expired or deleted session.

**Limit:** a signed-in user who only loads pages, with scripts off, does not extend the session. The session then expires 7 days after the last refresh.

### Proxy session check (Implemented, v0.0.5)

- The proxy checks for the session cookie name that matches the configured origin on `/app` and `/app/*`. Without the cookie, it redirects to `/sign-in` on `BETTER_AUTH_URL` (`307`). It does not read the database.
- The layout for `/app` checks the session with `requirePageSession`. A cookie that is not valid (for example, the session is deleted) gets a redirect to `/sign-in` from the layout.
- The proxy does not send `/sign-in` or `/sign-up` to `/app` when a cookie exists. A stale cookie would then cause a redirect loop. The sign-in page, the sign-up page and the landing page show a link to `/app` when the session is valid. They do not redirect.

## Browser authentication client (Implemented, v0.0.5)

- The browser uses `postAuth` in `apps/web/src/modules/identity/auth-client.ts` to send JSON to the auth handler.
- The project does not use the Better Auth client (`better-auth/react`). That client can call disabled endpoints, and it reads `/get-session` each time the window gets the focus. That puts the session token into page scripts more frequently. It also writes to `localStorage`.
- The browser sends `Origin` and `Sec-Fetch-Site: same-origin` with these requests. Thus the Origin and CSRF checks pass.
- The forms do not send `callbackURL` or `rememberMe`.
- After sign-up, the browser goes to `/check-your-email`. After sign-in, it goes to `/app`. The forms use fixed destinations.
- `readAuthError` in `apps/web/src/modules/identity/auth-errors.ts` changes each failed response to a fixed message. The forms never show a message from the server.

  | Response                                                                              | Message                                                            |
  | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
  | `403 SIGNUP_NOT_ALLOWED`                                                              | Registration is not available for this email address.              |
  | `403 EMAIL_NOT_VERIFIED`                                                              | Verify your email before you sign in.                              |
  | `400 PASSWORD_TOO_SHORT`, `400 PASSWORD_TOO_LONG`                                     | Use a password with 15 to 128 characters.                          |
  | `400 INVALID_EMAIL`                                                                   | Enter a valid email address.                                       |
  | `401 INVALID_EMAIL_OR_PASSWORD`                                                       | The email or password is not correct.                              |
  | `403 INVALID_ORIGIN`, `MISSING_OR_NULL_ORIGIN`, `CROSS_SITE_NAVIGATION_LOGIN_BLOCKED` | Reload the page and try again.                                     |
  | `429`                                                                                 | Too many attempts. Try again in N seconds. (`X-Retry-After`)       |
  | `400 VALIDATION_ERROR`, `5xx`, unknown code, body that is not JSON                    | Something went wrong. Try again.                                   |
  | Network error                                                                         | Cannot connect to the server. Check your connection and try again. |

- `VALIDATION_ERROR` means that any part of the request body is not correct. Thus it gets the generic message, not the email message.
- The browser code does not write to `localStorage` or `sessionStorage`. The v0.0.5 browser check confirmed that both stay empty.
- Client components import only client-safe modules. The v0.0.5 build check found no `DATABASE_URL`, `BETTER_AUTH_SECRET`, Prisma or pino text in `.next/static`.

### Forms without JavaScript (Implemented, v0.0.6)

The forms send the credentials only with `fetch` (refer to "Browser authentication client"). Without JavaScript, the browser submits the form natively. This occurs when scripts are off, and when a user submits the form before React hydrates the page. A `<form>` without `method` uses `GET`, and the browser then puts the email and the password in the query string of the URL. Thus:

- The form has `method="post"`, `action` set to the path of its own page (`/sign-in` or `/sign-up`) and `encType="application/x-www-form-urlencoded"` (`apps/web/src/components/auth/auth-form.tsx`).
- The form has a `<noscript>` notice with a fixed text: "This form needs JavaScript. Turn on JavaScript in your browser, then reload the page." The notice has no script. The CSP does not change.

Result of a native submission (Next.js 16.4.6, verified with `next start`):

| Item                     | Result                                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Request                  | `POST /sign-in` or `POST /sign-up`. The values are only in the request body. The URL has no query string.                                                                                                                                                                                                                                           |
| Server action            | None. Next.js treats a URL-encoded `POST` without `Next-Action` as a possible form action. The sign-in and sign-up forms have no server actions. Next.js does not support URL-encoded actions. Thus `handleAction` returns without a read of the body (`next/dist/server/app-render/action-handler.js`), and Next.js renders the page as for `GET`. |
| Response                 | `200` with the page HTML, without a redirect and without a `Location` header. The proxy runs: the response has the CSP with a new nonce.                                                                                                                                                                                                            |
| Form fields              | Empty. The page does not put the submitted values into the HTML.                                                                                                                                                                                                                                                                                    |
| Account, session, cookie | None. No application code reads or parses the body. `/api/auth` gets no request.                                                                                                                                                                                                                                                                    |
| Logs                     | Next.js and the app write no line for a body of 10 MB or less. Refer to "Request body in memory" for a larger body.                                                                                                                                                                                                                                 |
| What the user sees       | Scripts off: the empty form and the notice. Before hydration: the empty form. When the scripts load, the form works normally.                                                                                                                                                                                                                       |

- Do not change the `encType` to `multipart/form-data`. Next.js then tries to find a server action. A test with `next start` gave `409` ("Server Action unavailable.") and an error with a stack in the server output (without the submitted values).
- With JavaScript, the `submit` handler calls `preventDefault()`. The browser does not send the native request, and the forms work as before.
- **Limit:** Chromium does not show `<noscript>` content when Playwright turns off scripts. The E2E test thus checks the text of the `<noscript>` element, not its visibility.
- `apps/web/tests/e2e/no-javascript.spec.ts` covers both forms with scripts off and before hydration. It makes sure that each request URL, all response headers (names and values, from v0.0.7), the response body and the server output contain neither the email nor the password. When a form does not send a native `POST` within 15 seconds, the test fails with a clear message (from v0.0.7). It also makes sure that no account and no session are created.

#### Request body in memory (Implemented, v0.0.7)

The sentence "No code reads the body" in v0.0.6 was not correct. Next.js reads the body, but the application does not. These facts are from the Next.js 16.4.6 source:

- The proxy (`src/proxy.ts`) runs for `/sign-in` and `/sign-up`. Before Next.js runs a proxy for a request with a body, it makes a copy of the body stream for the proxy (`getCloneableBody` in `next/dist/server/body-streams.js`, called from `next/dist/server/next-server.js`). Next.js keeps the body in memory, up to the limit `experimental.proxyClientMaxBodySize`. The default limit is 10 MB (10485760 bytes, `next/dist/server/config-shared.js`). The project does not change this limit. The proxy does not read the body.
- Thus the email and the password of a native form submission are in the memory of the server process until the request is complete. They are not written to a log, a file or the database.
- When a body is larger than 10 MB, Next.js keeps only the first 10 MB and writes one warning line: `Request body exceeded 10MB for /sign-in. Only the first 10MB will be available unless configured. ...`. The line contains the path of the request and the limit. It does not contain form values, because the form `action` has no query string. Next.js reads the remaining part of the body and discards it.
- On Vercel, a function accepts a request body of up to 4.5 MB by default. A larger body gets `413 FUNCTION_PAYLOAD_TOO_LARGE` (https://vercel.com/docs/functions/limitations). Thus the 10 MB warning is not expected there. This is not verified on a deployment.

## Secrets (Implemented, v0.0.3)

- `BETTER_AUTH_SECRET` must have at least 32 characters.
- The server validates the authentication variables when authentication starts for the first time (`getAuthEnv()`). `next build` does not need them.
- The error message names the variable. It does not show the value.
- Better Auth also reads some variables directly from `process.env`. These variables can go around the checks above. Thus the validation rejects them, and authentication does not start when one of them is set (`parseAuthEnv` in `apps/web/src/lib/env/server.ts`):

  | Variable                         | Rejected value                          | Reason                                                                               |
  | -------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ |
  | `BETTER_AUTH_TRUSTED_ORIGINS`    | Any value that is not empty             | Better Auth adds these origins to `trustedOrigins`.                                  |
  | `BETTER_AUTH_SECRETS`            | Any value that is not empty             | Better Auth uses these secrets in place of `secret`, without the 32-character check. |
  | `BETTER_AUTH_TELEMETRY`          | Any value except empty, `0` and `false` | Better Auth turns telemetry on, also when the configuration turns it off.            |
  | `BETTER_AUTH_TELEMETRY_ENDPOINT` | Any value that is not empty             | It sets the destination of telemetry uploads.                                        |

  `apps/web/tests/unit/env.test.ts` covers these rules.

- Do not commit the secret. Commit only example environment files with placeholder values.
- To make a secret, run this command:

  ```sh
  node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  ```

<a name="deployment-protection-implemented-v007"></a>

## Deployment Protection (Implemented, v0.4)

- The original development setup used **All Deployments** protection with **Vercel Authentication**. The owner later approved Standard Protection. The development workflow checks that the generated deployment URL requires Vercel Authentication. The stable origin requires app authentication for private operations. Refer to [Stable origin and Deployment Protection](deployment.md#stable-origin-and-deployment-protection-implemented-v007).
- The deploy workflow uses Protection Bypass for Automation (header `x-vercel-protection-bypass`) for the smoke tests. Store this value as a GitHub repository secret. The workflow writes the header to a file with mode 600, not to the command line or the log.
- Each deployment checks the generated URL without the bypass header. It checks that an unauthenticated workspace request on the stable origin returns HTTP 401. The recorded development deployment checks are historical evidence. The owner must approve each settings change.
- The deploy workflow hides the Vercel CLI output, the deployment URL, the development origin and the Vercel IDs from the Actions logs (refer to "Logs" in [docs/deployment.md](deployment.md)). The repository is public.
- The development deployment is manual (`workflow_dispatch`). The workflow refuses a run that is not on `main`, a commit that is not the tip of `main`, and a commit without a successful CI `Verify` run on a push to `main`. These checks protect against mistakes, not against a person with write access: repository secrets are available to runs on each branch. Do not add collaborators with write access (refer to "Residual risk" in [docs/deployment.md](deployment.md)).
- CI uses `permissions: contents: read`. The deploy job uses `contents: read` and `actions: read` (to read the CI runs). Each third-party action has a full commit SHA. Secrets go to steps only through environment variables, never through `${{ }}` in a script.

## Database credentials (Implemented, v0.0.2)

The integration tests use only a separate test database and a test-only role (`devws_test_owner`). This role exists only on the Neon `test` branch. A guard stops the tests before they change data in a database that is not a test database. Refer to [docs/database.md](database.md) for the full rules.

## Runtime database role with minimum permissions (Implemented for self-hosting, v0.8)

Compose gives the database owner URL to the migration service. The web app receives only the runtime URL. The runtime role has no superuser access, role memberships, or ownership of database objects. It has access to the application tables and columns that its operations need. See [Self-hosting with Docker Compose](self-hosting.md).

### Hosted production (Implemented)

Production uses a restricted runtime login and a separate migration login. The [owner production checks](threat-model.md#owner-production-checks-planned-owner) remain open. Verify the login that the serving app uses. Check representative operations with that login.

## Agent profile access (Implemented, B3)

Only the verified Personal owner web session can read and change profiles. The server checks membership, workspace type and owner ID. A Team workspace or another owner gives the same 404 as a missing workspace. A write requires the permitted Origin. Terminal tokens and device credentials give no profile access. A role on a profile gives no permission. The browser routes use the existing Herdr request limits. The intake counters apply only to intake.

Only the API supports profile writes. The owner supplies the name. The API rejects control characters and names without a visible character. Request logging is off for these routes. Conflict details contain fixed codes and, for an occupied profile, the device and session IDs. Never log names. The session history cursor contains only the sort fields. The server checks workspace and profile access independently of the cursor. The installed monitor client does not request the optional profile fields. Intake accepts no profile selection.

The runtime can read and delete profiles. It can insert only the owner keys, name and role. It can update only the name, role, archive time and revision. On a durable session it can update only the assignment, release time, assignment revision and dismissal flag. The runtime cannot change either first baseline time. Only the intake trigger can close a session. The backup role has read access. The Personal workspace export contains profiles and counts by device and profile. It excludes individual session records.

## Agent monitoring boundary (Implemented, v0.7)

### Durable agent sessions (Implemented, B2 part 2)

An existing login permits only legacy uploads. The [durable login](v0.7-herdr.md#durable-connector-mode-implemented-b2-part-2) adds a keyed identifier per terminal place, a random ID per run and confirmed ends. The server can correlate a place across streams on the same enrollment. The connector checks the public API description without the device credential. It sends the credential only to intake.

To change the mode with a saved credential, type `AGREE` in a terminal after you read the notice. The CLI hides the input. It never prints the credential. Without a terminal or with a different answer, the CLI makes no change.

The connector checks container command arguments in memory only. It never hashes, stores, sends or logs them. Only an attached `exec` client can supply container proof for a direct agent command. An image can use a `run` argument for another purpose. The proof includes the level and an allowed program or client name. Without proof, the connector keeps the evidence for continuous observation only in memory. A gap or restart ends this continuity. The connector saves a single report owner and time per keyed source on the current boot. This local record is independent of receipt recovery. The journal also keeps confirmed exits for accepted and pending IDs. It compares unknown program names only in memory. A random local value identifies each such owner in the journal. A new report is necessary after a restart for these programs.

The enrollment key, boot evidence and process proof stay on the device. The connector binds the key to the keyring login. The private directory uses mode 0700. State files use mode 0600. The connector saves the exact pending body without credentials. The file `sessions.pin` holds a key fingerprint. A local integrity check detects damage. A complete restore of old files can pass this check. Never copy or restore the state directory from a backup or snapshot. After a restore, revoke the device and enroll again in a new directory. It cannot protect against a process with the owner's access. Revoke the device and enroll again in a new directory after key or map loss.

### Local access (Implemented)

The local connector reads only the approved Herdr methods and sends only the separately approved metadata fields. The Herdr socket stays local and can control agents if another process has access to it. The connector uses outbound HTTPS and accepts no remote instructions. The developer authorizes collection and can stop it on the device. Read the [connector threat model](v0.7-herdr.md#threat-model-planned) for the implemented controls, planned requirements and their limits under a compromised Devaxis account or backend.

Team invitations were implemented in v0.4. See [Team invitation routes](api.md#team-invitation-routes-implemented-v04).

## Hosted production controls (Implemented in the repository, v0.8)

- The production deployment sets `DEVWS_DEPLOYMENT=production`. The app requires HTTPS, `AUTH_TRUSTED_PROXY=vercel`, and a non-empty `SIGNUP_ALLOWED_EMAILS` list of valid addresses. The app rejects `ALLOW_OPEN_REGISTRATION`. New users verify mailbox access before sign-in.
- The production app requires a pooled Neon URL for `devws_app_runtime`. The app rejects `DIRECT_URL`. The GitHub `production` environment holds the direct migration URL for `devws_prod_migrate`. The migration role owns the database. The runtime role receives only the app's table, column and function grants.
- The `production-backup` environment holds the direct URL for `devws_prod_backup`. This role has read grants and starts transactions in read-only mode. The repository holds only the public age recipient. The backup artifact contains encrypted files. The owner keeps the private age identity offline.
- Check that the `production` environment permits only `release/v1.0`. Check that `production-backup` permits only `main`. Keep write access to the repository and changes to the deployment and backup configuration with trusted owners. Review the environment, database role and domain checks after deployment. [Production runbook](deployment.md#production-implemented-in-the-repository-v08)

## Data export (Implemented, v0.8)

The export API requires a verified session. The workspace route checks membership and role again in the same database snapshot as the export. An Owner must also be the workspace owner. An Admin can export the workspace records available to its Owner. The account route uses the signed-in user ID to select records.

The export queries select approved fields. Workspace member records contain names, user IDs, and roles. They exclude email addresses, account details, and presence settings. Workspace Herdr links are limited to links of the caller. Exports exclude credential records, hashes, tokens, GitHub bindings, webhook records, and raw Herdr activity. The runtime database role uses its existing grants.

The server writes the bounded archive to a private temporary file. It removes the file name before it writes export data. The operating system releases the file when its descriptor closes. The response sets `Cache-Control: no-store`.

The application log records `data_export.prepared` after the archive is ready. This event includes the caller ID, scope, UTC time, request ID, and workspace ID if applicable. It contains no archive contents, filenames derived from user input, or credentials. The event records that the server prepared the download.

## GitHub activity and connection status (Implemented)

Both reads require a browser session. They use the read-only session check and accept the expected account header. The activity read requires the current Personal Owner. Each repository uses the saved list checks and a separate installation token with Metadata, Contents and Pull requests read access. The server checks the session, Owner, active project, connector, connection ID, revision, pause and check age again after the last read. A changed connection cannot return events or counts. The server saves no activity data. It can update the existing access checks, pauses and rate limits. Logs exclude provider text and identifiers.

Before each activity token request and query, the server checks the shared installation reserve and the GraphQL budget. A client disconnect or the eight-second limit stops new reads and token requests. A token request in progress keeps the six-second operation limit for the full response. After a stop, the server skips the scope check and immediately tries to revoke the token. Revocation has its own one-second limit.

The status read checks current membership and session expiry with the saved data. A workspace filter also requires membership before the query. The server uses the repository state rules for each role. A Team member without ownership can see only the loss reasons `owner_changed` and `access_denied`. The response excludes repository names, GitHub identities, roles, installation IDs and credentials. The status read excludes revoked devices from the Personal Owner's list and totals. It makes no external request or database change.

When a required grant is missing, the server compares all saved grants with the installation response. It runs the full access check if the installation lost any saved grant. Only that check can update the saved grants. It verifies the connection again before the update. A temporary failure leaves the saved check unchanged.

The status read uses the last successful check for up to 24 hours. An event that requires a new check invalidates the saved grants. Confirmed loss and binding changes still give a problem. The status does not authorize a repository read. The ten-minute access rule still applies to reads. The server gets `canCheck` from the repository state for the caller. The count of unknown connections that the caller can check uses the same value. The existing **Check access** action still checks authorization.

## GitHub attachment access (Implemented in the repository)

The [attachment service](github-attachments.md) requires a session and checks [access to the parent](api.md#team-github-items-implemented-g5-part-2). It checks the current connection and binding for each new record. The service accepts verified server data only. It stores no URL, issue title, body, commit message, author, source code or credential.

The eight API operations accept only a session cookie. They do not repair missing membership. The server checks access to the parent again after the GitHub request. The server checks the saved issue node ID on open. It builds each redirect from the verified repository name and target. It sends `Referrer-Policy: no-referrer`. A branch name can refer to a different commit after deletion and reuse.

The installation token permits Metadata read and either Issues read or Contents read on one repository. The server rejects redirects from the GitHub API. It checks the token permissions and expiry. It keeps credentials in memory and attempts token revocation after use. Creation and opening share a limit of 20 new verifications per user per UTC minute. A provider failure does not clear the binding.

The owner can read and export saved text after GitHub access ends. The export checks the workspace type, membership and owner ID in the same snapshot. Team and account exports exclude attachments. Removal clears the target and repository data. The row keeps the request fingerprint, creation key, connection revision, kind, actor IDs and timestamps. Do not log repository names, targets or provider responses.

## Platform administration (Implemented, v0.9 slice 1)

Each admin page and API request reads the current platform role from the database. Session data identifies the caller. A demotion applies to the next admin request, including requests from existing sessions. Grant and revoke transactions also check and lock the actor role through the write. The API returns the unknown-route error to a caller without the platform role.

The runtime database role can read the platform role. It cannot add it to a new account or update it. Use the [database operator procedure](deployment.md#platform-admin-bootstrap-implemented-v09-slice-1) to change a role. Admin API writes use the app Origin and the standard JSON body limit. Admin pages use the same nonce policy as other pages.

The audit event records actor and target IDs, action, timestamp, and the grant ID or role change. A null actor ID identifies the database operator. The reserved Stripe service UUID identifies automated `STRIPE` grants and revocations. Keep personal information out of grant reasons. Request logs omit the query, body, and reason.

## Stripe test-mode billing (Implemented in the repository, v1.0)

- The checkout and billing portal routes require an account session and the configured app Origin. The account ID comes from the session. Each route permits five requests per account per UTC minute. The server builds return URLs from `BETTER_AUTH_URL`.
- The public `POST /api/stripe/webhook` route uses the Stripe signature as its credential. It is exempt from the browser Origin and CSRF check. It requires no session and rejects requests with cookies. The server verifies the original request body with `STRIPE_WEBHOOK_SECRET` and the Stripe SDK's default signature tolerance before it uses the event. An invalid, missing, or expired signature gives a generic `400`. Live-mode events are rejected. Disabled billing gives `503`.
- The webhook limits each body to 1 MiB and applies a shared ingress limit of 600 requests per UTC minute. The event ledger has a unique event ID. The server records the ID and applies the subscription and grant changes in one transaction. Duplicate, unknown, and unhandled events give `200` with no additional grant changes. A failed transaction records no receipt, so Stripe can retry.
- The server checks the signed customer and user references against the saved customer mapping. The server reads the current subscription state for Checkout completion and subscription updates. A subscription must have the configured Pro price and an active or trialing status to give Pro. Redirects only display notices.
- Stripe and admin changes share the per-account advisory lock. The webhook can revoke only `STRIPE` grants, and an active `ADMIN_GRANT` continues to apply. The effective plan is Pro while any active Pro grant exists. Automated grant and revocation events use the reserved `STRIPE_SYSTEM_ACTOR_ID` (`00000000-0000-4000-8000-000000000000`). This is the service identity for audit records. Account IDs use UUID version 7. The admin page identifies this actor as Stripe.
- Keep the API key and signing secret on the server. Configuration checks reject live-key prefixes. Logs omit Stripe keys, signatures, payloads, complete objects and customer email addresses. For ignored references, the log includes only the verified event ID and type in addition to the fixed log metadata. The runtime can insert and read processed event records. It cannot update or delete these records.
- CI uses synthetic values, fake Stripe clients and local signature tests. The browser test intercepts the billing session requests and the returned URL navigations. The enabled-browser configuration uses a value that the app rejects as an API key before constructing the SDK. No CI test sends a Stripe API request.

## Feedback access and retention (Implemented, v0.9 slice 2)

The submitting user can read their submissions and status in **My feedback** and the personal export. Platform admins can read all submissions, see submitter account details, and save internal notes. The app sends no email for feedback.

The database keeps submissions until the submitter's account record is deleted. This applies to all feedback statuses. Account deletion removes the feedback rows and admin notes. The application has no scheduled feedback purge. The append-only status audit events stay in the database with IDs, status values, and timestamps.

The form sends the page path only when the user selects the checkbox. The API removes the query string and fragment before storage. Application logs contain no feedback messages, admin notes, submitted paths, or email addresses.
