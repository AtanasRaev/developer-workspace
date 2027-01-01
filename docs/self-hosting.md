# Self-hosting with Docker Compose

## Requirements (Implemented, v0.8)

- Docker Engine 28 or later with the `docker compose` plugin and BuildKit, or a current Docker Desktop release. [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)
- OpenSSL to make secrets.
- Internet access to download the container images, dependencies and fonts for the build.
- A local checkout of the repository. Run the commands in the repository root.

The container images come from the Amazon ECR Public mirror of Docker Official Images (`public.ecr.aws/docker/library/`). Each image reference includes an exact tag and digest.

Compose publishes the web port on `127.0.0.1`. A reverse proxy on the same host can make the app available over HTTPS.

## Quick start (Implemented, v0.8)

1. Copy the example file.

   ```sh
   cp .env.selfhost.example .env
   chmod 600 .env
   ```

2. Run `openssl rand -hex 32` three times. Put the three values in `POSTGRES_PASSWORD`, `RUNTIME_DATABASE_PASSWORD`, and `BETTER_AUTH_SECRET` in `.env`. Use a different value for each variable.
3. Add the email address of the first user to `SIGNUP_ALLOWED_EMAILS`. Keep `.env` private.
4. Configure the mail transport as described below. Build and start the services.

   ```sh
   docker compose up --wait
   ```

5. If Compose runs on a server, open an SSH tunnel from your computer. Replace `USER` and `SERVER` with your SSH login and server address. If you changed the web port, replace both instances of `3000`.

   ```sh
   ssh -N -L 127.0.0.1:3000:127.0.0.1:3000 USER@SERVER
   ```

6. Open <http://127.0.0.1:3000/sign-up>. Enter your name and an email address from the list. Select **Create account**. Open the link in your email. Enter your name and a password with 15 to 128 characters. Select **Set password**. Sign in. The **Overview** page at `/app` lists your **Personal** workspace.

An empty list prevents registration. Sign-up sends a verification link to an allowed address. See [Registration restriction](security.md#registration-restriction-implemented-v003).

## Configuration (Implemented, v0.8)

Set values in the root `.env` file. Compose reports a missing database password or authentication secret before it starts a service. The web container checks its database and authentication settings before it starts the server. If a value fails a check, the container reports the variable and its rule, then exits.

| Variable                                                                       | Value                                                                                                                          |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `POSTGRES_PASSWORD`                                                            | Required. Use the hex output of `openssl rand -hex 32`. PostgreSQL and the migration service use it for the database owner.    |
| `RUNTIME_DATABASE_PASSWORD`                                                    | Required. Use a separate hex output of `openssl rand -hex 32`. The web app uses it for `devws_app_runtime`.                    |
| `BETTER_AUTH_SECRET`                                                           | Required. Use a different secret with at least 32 characters. Keep the same value between starts and upgrades.                 |
| `SIGNUP_ALLOWED_EMAILS`                                                        | Comma-separated list of email addresses that can register. An empty value prevents registration.                               |
| `WEB_PORT`                                                                     | Host port. The default is `3000`. Use the selected port in your browser.                                                       |
| `BETTER_AUTH_URL`                                                              | Browser origin with no path. The default is `http://127.0.0.1` with the selected host port. Use this origin exactly.           |
| `TRUSTED_PROXY_HOPS`                                                           | Number of trusted reverse proxies in every request path. Use the default of `0` for private single-user access only.           |
| `GITHUB_PILOT_BINDING` and `GITHUB_PILOT_PRIVATE_KEY`                          | Optional. Enable the [GitHub App repository connection](github-repository-pilot.md).                                           |
| `EMAIL_VERIFICATION_TRANSPORT`, `EMAIL_VERIFICATION_FROM` and `RESEND_API_KEY` | Set the transport to `resend`. Set the approved sender address and API key.                                                    |
| `MAIL_TRANSPORT`                                                               | Set to `capture` for local tests with a loopback origin and zero trusted proxy hops. Leave the Resend transport setting empty. |

With the optional values empty, the app starts. GitHub App repository selection and metadata refresh are unavailable. Manual repository and pull-request links are available. The [GitHub attachment API](github-attachments.md) requires a verified connection for creation and opening. Saved text remains available without the App. The app requires a mail transport to start. Team invitations require an email verification code. This Compose project has no GitHub webhook receiver. Automatic merge ingestion is unavailable.

The migration service connects as the database owner through `DIRECT_URL`. The web app connects as `devws_app_runtime` through `DATABASE_URL`. This role has the table and column permissions that the app needs. It cannot change table definitions or read the migration ledger. PostgreSQL uses a named volume. It has no published host port.

### Capture mail without network access (Implemented, v0.8)

Set `MAIL_TRANSPORT=capture` for local tests. Leave `EMAIL_VERIFICATION_TRANSPORT` empty. Use synthetic addresses. Set a loopback origin and `TRUSTED_PROXY_HOPS=0`. The app writes mail to `/tmp/devws-mail-<uid>-<port>`. The value of `<uid>` is the user ID of the app process. The value of `<port>` is the port in `BETTER_AUTH_URL`. If the URL has no port, the app uses 80 for HTTP and 443 for HTTPS. In Compose, this directory is inside the web container. Public and reverse proxy configurations require Resend.

The directory contains the latest message per address and purpose. The file name has the prefix `verify-`, `reset-`, or `invitation-` and the SHA-256 hash of the lower-case address. Each file contains a link or code. Read it inside the container with `docker compose exec -T web cat <CAPTURE_FILE>`. Use the link in a browser at the configured origin. Delete capture files after the test. Production rejects the capture setting at startup.

## Reverse proxy (Implemented, v0.8)

Shared access requires a fixed path through trusted reverse proxies. Set `TRUSTED_PROXY_HOPS` to the number of proxies on that path. Use zero hops only when one user has private access.

Run the reverse proxy on the Compose host. Keep the web port bound to `127.0.0.1`. Restrict access to the web port to trusted local processes. Allow public traffic to reach only the reverse proxy.

For one proxy, set these values in `.env`. Replace `app.example.com` with your public DNS name. Include the port in `BETTER_AUTH_URL` if HTTPS uses a non-default port.

```dotenv
BETTER_AUTH_URL=https://app.example.com
TRUSTED_PROXY_HOPS=1
```

Use the public HTTPS origin in your browser. The app uses this origin for authentication, secure cookies, and the sign-in redirect. If you change `WEB_PORT`, change the upstream port in the proxy configuration.

### Caddy (Implemented, v0.8)

This Caddyfile uses Caddy's automatic HTTPS. For a single public proxy, use the default Caddy forwarding rules. Caddy sets `X-Forwarded-For` from the client connection and ignores the value from the client. [Caddy reverse proxy headers](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults)

The web app uses `X-Forwarded-Proto` to send HSTS for HTTPS. If you use a different proxy, make sure that it replaces this header with the public request scheme.

```caddyfile
app.example.com {
    reverse_proxy 127.0.0.1:3000 {
        header_up -Forwarded
        header_up -X-Real-IP
    }
}
```

### nginx (Implemented, v0.8)

Replace the TLS certificate and key paths. Use `$remote_addr` to replace the client's `X-Forwarded-For` value. Keep nginx's client address tied to its direct peer. [nginx proxy headers](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header)

```nginx
server {
    listen 443 ssl;
    server_name app.example.com;
    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Forwarded "";
        proxy_set_header X-Real-IP "";
    }
}
```

Run `docker compose up --wait` after you set the variables. Open `/app` on the public HTTPS origin in a private browser window. Check that the browser goes to `/sign-in` on the same HTTPS origin. Sign in to check the proxy configuration.

### More than one proxy (Implemented, v0.8)

Use a positive hop count only when every request goes through the same number of trusted proxies. Prevent routes that bypass any of these proxies. At the public edge, replace the incoming `X-Forwarded-For` with the IP address of the connection. Each subsequent proxy must add its peer address to the right of that header. For two proxies, the header has the client address followed by the edge proxy address. Set `TRUSTED_PROXY_HOPS=2` for that layout. Authentication requests with a missing, short, or malformed chain receive HTTP 400 before the rate-limit counters change.

## Upgrade (Implemented, v0.8)

The migration `20261217150000_onboarding_timer_evidence` backfills `CompletedTimerSession`. It locks `CompletedTimerSession` and `ProjectTimerRequest` until the transaction ends. For large installations, run the upgrade when database activity is low.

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

## Backups (Implemented part, v0.8, operator responsibilities)

Use your own PostgreSQL backup procedure before an upgrade or volume removal. Keep a separate copy of the configuration in a secure location. Test a restore in a separate database. Compose has no automatic backup service. The [encrypted backup workflow](deployment.md#5-check-the-encrypted-backup-and-restore-implemented-in-the-repository-v08) is for hosted production.

### Project Compose backup and restore procedure (Planned part)

The project still needs a procedure to make and restore a backup of the Compose database.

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
