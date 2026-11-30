# Security

This document describes the security decisions for authentication, sessions, registration, rate limits, logs and secrets. The configuration is in `apps/web/src/lib/auth.ts`. Do not change these settings without approval (see `AGENTS.md`).

The main plan put this document in v0.0.7. It starts in v0.0.3 because v0.0.3 implements the authentication decisions.

## Authentication (Implemented, v0.0.3)

| Item            | Value                                                                                        |
| --------------- | -------------------------------------------------------------------------------------------- |
| Library         | Better Auth 1.7.25                                                                           |
| Sign-in methods | Email and password only (`emailAndPassword`). No social providers. No magic links.           |
| Password hash   | scrypt (Better Auth default). `Account.password` holds the hash.                             |
| Password length | 15 to 128 characters (`minPasswordLength: 15`, `maxPasswordLength: 128`)                     |
| Route           | `apps/web/src/app/api/auth/[...all]/route.ts` sends `GET` and `POST` requests to Better Auth |

The password length follows the single-factor password rules of NIST SP 800-63B revision 4. A password with 14 characters gets `400 PASSWORD_TOO_SHORT`. A password with 129 characters gets `400 PASSWORD_TOO_LONG`.

A wrong password and an unknown email get the same response: `401 INVALID_EMAIL_OR_PASSWORD`.

## Enabled endpoints (Implemented, v0.0.3)

Only these four Better Auth endpoints are enabled (`ENABLED_AUTH_PATHS` in `apps/web/src/lib/auth.ts`):

| Endpoint                      | Purpose                  |
| ----------------------------- | ------------------------ |
| `POST /sign-up/email`         | Registration             |
| `POST /sign-in/email`         | Sign-in                  |
| `POST /sign-out`              | Sign-out                 |
| `GET` and `POST /get-session` | Read the current session |

- All 26 other endpoints of Better Auth 1.7.25 return `404` (`DISABLED_AUTH_PATHS`). The static paths are in the Better Auth option `disabledPaths`. Better Auth compares `disabledPaths` with the exact path only. Thus a guard around the handler stops the two parameterized paths (`/callback/:id` and `/reset-password/:token`) before Better Auth runs.
- A disabled endpoint returns `404` before the rate limiter. It does not write a `RateLimit` row.
- `/get-session` accepts `GET` and `POST` (Better Auth design). It does not change user data. But it can write to the `Session` table: it extends the expiry of a session (see "Sessions") and it deletes an expired session. A `POST` request with a cookie must have a trusted `Origin` (see "Origin and CSRF checks").
- `apps/web/tests/unit/auth-endpoints.test.ts` compares the Better Auth router with the two lists. The test fails when a Better Auth upgrade adds an endpoint that is in neither list.
- `apps/web/tests/integration/auth-endpoints.test.ts` makes sure that the disabled endpoints return `404` and write no `RateLimit` row.

## Sessions (Implemented, v0.0.3)

| Item         | Value                                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Storage      | Database (`Session` table). The cookie contains the session token and a signature.                                                   |
| Expiry       | 7 days (`expiresIn`)                                                                                                                 |
| Refresh      | On a session check, Better Auth sets a new 7-day expiry when 1 day or more passed since it last set the expiry (`updateAge`)         |
| Cookie cache | Off. Each session check reads the database. Thus sign-out and expiry have an effect immediately.                                     |
| Cookie name  | `better-auth.session_token`                                                                                                          |
| Cookie flags | `HttpOnly`, `SameSite=Lax`. When `BETTER_AUTH_URL` starts with `https://`, the cookie also gets `Secure` and the `__Secure-` prefix. |

Sign-out deletes the `Session` row. After sign-out, the old cookie does not give a session. A changed (tampered) cookie or an expired session also gives no session.

Sign-up, sign-in and `/get-session` also return the session token in the JSON response body (`token`, `session.token`). This is the design of Better Auth. The token is the same as the token in the cookie. Clients must keep the token secret.

**Risk:** `HttpOnly` does not protect the token from a script on the same origin. A script that an attacker puts into the page (XSS) can read the token from `/get-session`. Content Security Policy and output encoding are thus important (Planned with the user interface, v0.0.5).

## Origin and CSRF checks (Implemented, v0.0.3)

The trusted origin is `BETTER_AUTH_URL` (`trustedOrigins`). The configuration sets `disableOriginCheck: false` and `disableCSRFCheck: false` explicitly. Better Auth turns these checks off in the test environment by default, so the explicit values keep the checks on in tests too.

Better Auth checks `POST` requests. It does not check `GET`, `HEAD` or `OPTIONS` requests.

| Request                                                                                          | Result                                    |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| With a cookie, `Origin` is not trusted                                                           | `403 INVALID_ORIGIN`                      |
| With a cookie, no `Origin` (and no `Referer`), or `Origin: null`                                 | `403 MISSING_OR_NULL_ORIGIN`              |
| Sign-in or sign-up without a cookie, `Origin` is not trusted                                     | `403 INVALID_ORIGIN`                      |
| Sign-in or sign-up without a cookie, `Sec-Fetch-Site: cross-site` and `Sec-Fetch-Mode: navigate` | `403 CROSS_SITE_NAVIGATION_LOGIN_BLOCKED` |
| Without a cookie and without `Origin`, `Referer` and `Sec-Fetch-*` headers                       | Permitted (non-browser client)            |
| `callbackURL` that is not on the trusted origin                                                  | `403 INVALID_CALLBACK_URL`                |

The integration tests cover all rows except the `Sec-Fetch-*` row (`apps/web/tests/integration/auth-origin.test.ts`).

## Registration restriction (Implemented, v0.0.3)

Only the email addresses in `SIGNUP_ALLOWED_EMAILS` can register.

- The value is a comma-separated list. The server removes spaces at the start and end of each entry and changes it to lower case. It removes empty entries.
- An empty or missing value rejects all registrations.
- A rejected registration gets `403 SIGNUP_NOT_ALLOWED`. The message does not contain the email address.

The server checks the list at two points:

1. A request hook (`hooks.before`) on `/sign-up/email`. It runs before the duplicate-email check and before the password length check. Thus an email that is not on the list gets the same response when an account for it exists and when no account exists. An attacker cannot use sign-up to find which emails have accounts.
2. A user-creation hook (`databaseHooks.user.create.before`). It runs for each path that creates a user, also for server-side calls.

An email that is on the list and has an account gets `422 USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL` (Better Auth default). Thus a person can find out if a listed email has an account.

Two concurrent sign-up requests for the same listed email: one request creates the user. The other request fails at the unique `email` index and gets `422 FAILED_TO_CREATE_USER` (Better Auth `sign-up` route). No HTTP test covers this case.

**Limit:** the list does not prove that the person owns the email address. There is no email verification in v0.0. Mitigation in v0.0: the deployed development environment is behind Vercel Deployment Protection (Planned, v0.0.7). Public registration stays off until email verification and password recovery exist (Planned, v0.8).

## Rate limits (Implemented, v0.0.3)

Better Auth selects the rule for each request from the path only (not from the method). The order is: the default rule (`window: 60`, `max: 30`), then the built-in special rules of Better Auth, then `customRules` (exact path). The last rule that matches is used.

| Path (after `/api/auth`)                                                                                                      | Rule source                  | Limit                     |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------- |
| `/sign-in/email`                                                                                                              | `customRules`                | 5 requests in 60 seconds  |
| `/sign-up/email`                                                                                                              | `customRules`                | 3 requests in 60 seconds  |
| `/sign-out`, `/get-session`                                                                                                   | Default rule                 | 30 requests in 60 seconds |
| Disabled endpoints (see "Enabled endpoints")                                                                                  | None. `404` before the limit | Not counted               |
| Unknown paths that start with `/sign-in`, `/sign-up`, `/change-password` or `/change-email` (for example `/sign-in/x`)        | Better Auth special rule     | 3 requests in 10 seconds  |
| Unknown paths that start with `/forget-password`, and `/email-otp/send-verification-otp`, `/email-otp/request-password-reset` | Better Auth special rule     | 3 requests in 60 seconds  |
| All other unknown paths                                                                                                       | Default rule                 | 30 requests in 60 seconds |

Unknown paths go through the rate limiter first. Then the router returns `404`. A request with a wrong method to an enabled path (for example `GET /sign-out`) also goes through the rate limiter of that path, then gets `404`.

- The counters are in the database (`RateLimit` table, `storage: "database"`). All server instances use the same counters.
- Each counter is for one client IP and one path. The key is `<ip>|<path>`.
- Each request counts. Successful requests and rejected requests (for example `403 SIGNUP_NOT_ALLOWED`) count too.
- When a client is over the limit, the server returns `429` with the header `X-Retry-After` (seconds).
- The window starts again 60 seconds after the last permitted request. Requests that get `429` do not move the window.
- The limits apply only to HTTP requests to `/api/auth`. They do not apply to server-side calls to `auth.api.*`.

**Concurrency:** one guarded `UPDATE` decides if a request is permitted. The integration test sends 20 concurrent sign-in requests from one IP, five times. Each time, exactly 5 requests are permitted.

**Risk:** the first request for a key inserts a row. After that, each counted request for the key uses an interactive database transaction. A large burst of requests can use all connections in the pool. Prisma then cannot start the transaction in time and stops the request with `P2028`.

**Risk:** a request to an unknown path also writes a `RateLimit` row (one row for each IP and path) before the router returns `404`. Thus requests to many different unknown paths add rows and transactions. Better Auth deletes old rows only when a counter starts a new window. Mitigation: Vercel Deployment Protection (Planned, v0.0.7). A path filter before Better Auth is possible later (not planned for a version yet).

### Client IP

- Better Auth reads the client IP only from an `X-Forwarded-For` header with one value. No `trustedProxies` are set.
- A proxy in front of the application must replace this header with the real client IP. Vercel does this. Verify this behavior in v0.0.7.
- **Risk:** do not expose `next start` directly without a proxy. Next.js sets `X-Forwarded-For` only when the request does not have the header. Thus a client can send a different single value in each request. Each value gets a new counter, and the limits have no effect.
- When the header has more than one value, or when there is no header:
  - In development and test, Better Auth uses `127.0.0.1`.
  - In production, Better Auth uses one shared counter per path (`no-trusted-ip`). **Risk:** all such clients share one limit. One client can lock out all other such clients.
- Self-hosting behind a proxy that adds values to `X-Forwarded-For` needs `trustedProxies` (Planned, v0.8).

## Logging (Implemented, v0.0.3)

- Better Auth logs go through `safeAuthLog` in `apps/web/src/lib/auth.ts`. The log level is `warn`. Debug and info messages are not written.
- The filter replaces email addresses in the message with `[email]`. It reduces each extra argument to the error name and code. It does not write error messages, stacks or data of these arguments.
- API errors go through `logAuthApiError`. Client errors (4xx) are warnings. Server errors and unexpected errors are errors.
- A failed sign-in writes `Invalid password` or `User not found`. The email is not in the log. The server logs can show the difference between the two cases. The response to the client does not show the difference.
- A failed personal workspace bootstrap writes one fixed message with the error code only.
- Telemetry is off (`telemetry: { enabled: false }`).

**Known gap:** Better Auth error messages can contain text from the request, for example `Invalid origin: <value>`. The filter removes email addresses, but it does not remove line breaks (CR and LF). Thus an attacker can add false lines to the log. Fix: pino JSON logs encode these characters (Planned, v0.0.4).

**Known gap:** for an unexpected error, `better-call` (a Better Auth dependency) writes `# SERVER_ERROR` and the full error to the console. The filter does not stop this output. Fix: pino redaction (Planned, v0.0.4).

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

- Do not commit the secret. Only `apps/web/.env.example` with placeholder values goes into Git.
- To make a secret, run this command:

  ```sh
  node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  ```

## Database credentials (Implemented, v0.0.2)

The integration tests use only a separate test database and a test-only role (`devws_test_owner`). This role exists only on the Neon `test` branch. A guard stops the tests before they change data in a database that is not a test database. Refer to [docs/database.md](database.md) for the full rules.

## Planned

| Item                                                                           | Version |
| ------------------------------------------------------------------------------ | ------- |
| pino logger with redaction and JSON encoding of log text                       | v0.0.4  |
| `requireAuth()` runs the personal workspace bootstrap when records are missing | v0.0.4  |
| Content Security Policy and output encoding in the user interface              | v0.0.5  |
| Vercel Deployment Protection, `X-Forwarded-For` check on Vercel                | v0.0.7  |
| Invitations                                                                    | v0.4    |
| Email verification and password recovery                                       | v0.8    |
| `trustedProxies` for self-hosting                                              | v0.8    |
| Runtime database role with minimum permissions                                 | v0.8    |
