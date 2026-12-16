# Self-hosting with Docker Compose

## Requirements (Implemented, v0.8)

- Docker Engine 28 or later with the `docker compose` plugin and BuildKit, or a current Docker Desktop release. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)
- OpenSSL to make secrets.
- Internet access to download the container images, dependencies and fonts for the build.
- A local checkout of the repository. Run the commands in the repository root.

The container images come from the Amazon ECR Public mirror of Docker Official Images (`public.ecr.aws/docker/library/`). Each image reference includes an exact tag and digest.

The web port is available on IPv4 loopback only. Reverse-proxy support is planned for a later v0.8 slice.

## Quick start (Implemented, v0.8)

1. Copy the example file.

   ```sh
   cp .env.selfhost.example .env
   chmod 600 .env
   ```

2. Run `openssl rand -hex 32` three times. Put the three values in `POSTGRES_PASSWORD`, `RUNTIME_DATABASE_PASSWORD`, and `BETTER_AUTH_SECRET` in `.env`. Use a different value for each variable.
3. Add the email address of the first user to `SIGNUP_ALLOWED_EMAILS`. Keep `.env` private.
4. Build and start the services.

   ```sh
   docker compose up --wait
   ```

5. If Compose runs on a server, open an SSH tunnel from your computer. Replace `USER` and `SERVER` with your SSH login and server address. If you changed the web port, replace both instances of `3000`.

   ```sh
   ssh -N -L 127.0.0.1:3000:127.0.0.1:3000 USER@SERVER
   ```

6. Open <http://127.0.0.1:3000/sign-up>. Enter your name in the required **Name** field. Use an email address from the list and a password with 15 to 128 characters. After registration, the **Overview** page at `/app` lists your **Personal** workspace. To sign in again, open <http://127.0.0.1:3000/sign-in>.

An empty list prevents registration. Sign-up uses the allowlist. It does not send an email. See [Registration restriction](security.md#registration-restriction-implemented-v003).

## Configuration (Implemented, v0.8)

Set values in the root `.env` file. Compose reports a missing database password or authentication secret before it starts a service. The web container checks its database and authentication settings before it starts the server. If a value fails a check, the container reports the variable and its rule, then exits.

| Variable                                                                       | Value                                                                                                                       |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`                                                            | Required. Use the hex output of `openssl rand -hex 32`. PostgreSQL and the migration service use it for the database owner. |
| `RUNTIME_DATABASE_PASSWORD`                                                    | Required. Use a separate hex output of `openssl rand -hex 32`. The web app uses it for `devws_app_runtime`.                 |
| `BETTER_AUTH_SECRET`                                                           | Required. Use a different secret with at least 32 characters. Keep the same value between starts and upgrades.              |
| `SIGNUP_ALLOWED_EMAILS`                                                        | Comma-separated list of email addresses that can register. An empty value prevents registration.                            |
| `WEB_PORT`                                                                     | Host port. The default is `3000`. Use the selected port in your browser.                                                    |
| `BETTER_AUTH_URL`                                                              | Browser origin with no path. The default is `http://127.0.0.1` with the selected host port. Use this origin exactly.        |
| `AUTH_TRUSTED_PROXY`                                                           | Compose sets this to `none`. All clients share the authentication rate-limit counter for each path.                         |
| `GITHUB_PILOT_BINDING` and `GITHUB_PILOT_PRIVATE_KEY`                          | Optional. Enable the [GitHub App repository connection](github-repository-pilot.md).                                        |
| `EMAIL_VERIFICATION_TRANSPORT`, `EMAIL_VERIFICATION_FROM` and `RESEND_API_KEY` | Optional. Set the transport to `resend`. Set the sender address and API key to enable verification mail.                    |

With the optional values empty, the app starts. GitHub App repository selection and metadata refresh are unavailable. Manual repository and pull-request links are available. Email verification and Team invitations are unavailable until you configure the mail transport and verify the applicable account addresses. This Compose project has no GitHub webhook receiver. Automatic merge ingestion is unavailable.

The migration service connects as the database owner through `DIRECT_URL`. The web app connects as `devws_app_runtime` through `DATABASE_URL`. This role has the table and column permissions that the app needs. It cannot change table definitions or read the migration ledger. PostgreSQL uses a named volume. It has no published host port.

## Upgrade (Implemented, v0.8)

1. Make a database backup.
2. If `RUNTIME_DATABASE_PASSWORD` is missing from `.env`, make it as described in the configuration table.
3. Pull the new source and rebuild the images.

   ```sh
   git pull --ff-only
   docker compose up --build --wait
   ```

Compose starts the migration service after PostgreSQL is healthy. The migration service runs `prisma migrate deploy`. It then creates or updates `devws_app_runtime` and sets its password. Compose starts the new web container after a successful exit.

## Rotate the runtime password (Implemented, v0.8)

1. Run `docker compose stop web`.
2. Run `openssl rand -hex 32`. Set `RUNTIME_DATABASE_PASSWORD` in `.env` to the new value.
3. Run `docker compose up --wait`. The migration service sets the new password. Compose replaces the web container with one that uses the new value.
4. Sign in to check the connection.

## Backups (Planned, v0.8)

Backup and restore procedures come in a later v0.8 slice. Until then, use your PostgreSQL backup procedure before an upgrade or volume removal. Keep a separate copy of the configuration in a secure location.

## Stop or remove (Implemented, v0.8)

- Run `docker compose stop` to stop the services and keep the containers and data.
- Run `docker compose down` to remove the containers and network and keep the database volume.
- Run `docker compose down -v` only when you want to delete the database. This removes the named volume and all its data.

## Troubleshooting (Implemented, v0.8)

| Symptom                                                      | Action                                                                                                                                                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Compose reports a missing value                              | Set the named variable in `.env`. Run `docker compose config --quiet` to check the configuration without printing it.                                                                      |
| The build fails to download files                            | Check access to `public.ecr.aws`, the package registry and Google Fonts. Run `docker compose build` again.                                                                                 |
| The web port is in use                                       | Set `WEB_PORT` to a free port. If you set `BETTER_AUTH_URL`, update its port too. Run `docker compose up --wait`.                                                                          |
| The web service is unhealthy or does not start               | Run `docker compose ps -a`. Run `docker compose logs postgres migrate web`. A migration failure prevents the web service from starting.                                                    |
| PostgreSQL rejects the password after a configuration change | Restore the previous value in `.env`. The owner password in an existing volume stays the same when you edit `POSTGRES_PASSWORD`.                                                           |
| Registration or sign-in fails                                | Check the email allowlist for registration. Use the exact origin in `BETTER_AUTH_URL` or the default from the configuration table. Run `docker compose up --wait` after you change `.env`. |

Open `/api/v1/health` on the web origin to check the process. Open `/api/v1/ready` to check the database connection.
