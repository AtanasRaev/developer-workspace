# Get started

## Register on a hosted instance (Implemented, v0.8)

1. Open the start page at the address from your administrator. Select **Create account**.
2. Enter your name and email address. Select **Create account**. If the instance uses an allowlist, ask your administrator to add your address.
3. Open the latest verification link in your email. Enter your name and a password of 15 to 128 characters. Select **Set password**.
4. Select **Sign in**. Enter your email address and password. Select **Sign in**. The overview shows **Get started** in your Personal workspace.

## Install with Docker Compose (Implemented, v0.8)

Use Docker with the Compose plugin, OpenSSL, and a local checkout of this repository. Run these commands in the repository root.

```sh
cp .env.selfhost.example .env
chmod 600 .env
```

1. Run `openssl rand -hex 32` three times. Put a different value in each of these variables in `.env`: `POSTGRES_PASSWORD`, `RUNTIME_DATABASE_PASSWORD`, and `BETTER_AUTH_SECRET`.
2. Set `SIGNUP_ALLOWED_EMAILS` to your registration address.
3. Set `EMAIL_VERIFICATION_TRANSPORT=resend`, `EMAIL_VERIFICATION_FROM` to a sender on your verified domain, and `RESEND_API_KEY` to your sending key. For local mail capture or a reverse proxy, see [Self-hosting with Docker Compose](https://github.com/AtanasRaev/developer-workspace/blob/main/docs/self-hosting.md).
4. Start the services.

   ```sh
   docker compose up --wait
   ```

5. Open `http://127.0.0.1:3000` for the default local configuration. Complete the same registration steps.

## Start work (Implemented, v0.1 to v0.8)

1. In **Get started**, select **Enter a project name**.
2. Enter a name in **Project name**. Select **Create project**.
3. Select **Open project**. Select **Tasks**. Select **New task**.
4. Enter a **Title**. Select a **Type**. Select **Create task**.
5. Use the browser’s Back button to return to the project. Select **Time**.
6. Under **Your timer**, select your project in **Timer project**. Select **Start timer**.
7. Work for at least one second. Select **Stop** to save the entry.
8. Select **DevAxis** to return to the overview. **Get started** shows the completed steps. Select **Hide checklist** to hide it. Select **Get started** in **Help & feedback** to show it again.

## Check finances (Implemented)

If you own the workspace, open **Finances**. **Overview** shows estimates for billable work with a rate, invoices and payments. Select **Clients** to manage clients. Select **Reports** to check project costs. Select **Download CSV** to get the workspace report for the same account dates.

## Use the CLI on Linux (Implemented, v0.2 to v0.8, optional)

You need Node.js 24 and pnpm. Run these commands in your DevAxis source checkout. Keep this checkout to use the installed command.

```sh
corepack enable pnpm
pnpm install --frozen-lockfile
export DEVWS_CHECKOUT="$PWD"
workspace() { node "$DEVWS_CHECKOUT/apps/cli/src/workspace.ts" "$@"; }
```

For saved sign-in, unlock your Linux keyring. Make sure that `/usr/bin/secret-tool` is available. Use a configured HTTPS origin for CLI access. For self-hosted HTTPS, see the [reverse proxy guide](https://github.com/AtanasRaev/developer-workspace/blob/main/docs/self-hosting.md#reverse-proxy-implemented-v08).

You can also create a timer token in **Settings**. Open **Integrations**. Select **Create token**. Select your Personal project in **Project**. Select **Timer start** in **Permission**. Select **Create token** again. Select **Copy token** before you close the dialog. Continue at step 2.

1. Open your active Personal project. Select **Settings**. In **Terminal tokens**, select **Create terminal token**. Copy the value from **New terminal token**.
2. In the Git worktree for that project, run the commands below. Replace each placeholder with the matching value. The workspace and project IDs are in the project page URL.
3. Enter the token at each hidden prompt. Keep it available until setup and sign-in finish.

```sh
workspace setup --server 'https://app.example.test' --workspace 'WORKSPACE_ID' --project 'PROJECT_ID'
workspace login --kind timer
workspace start --saved
```

The start records CLI use for **Get started**. Stop this timer in the browser.

## Connect a repository or device (Implemented, v0.3 and v0.7, optional)

- To save a GitHub repository link, open **Repository links** in project **Settings**. Enter the repository URL in **GitHub URL**. Select **Add link**.
- In your Personal workspace, open **AI agents**. Select **Devices**. Read the consent statement. Select **Enroll device**. Copy the credential into the hidden prompt during [Herdr connector setup](https://github.com/AtanasRaev/developer-workspace/blob/main/docs/v0.7-herdr.md).
