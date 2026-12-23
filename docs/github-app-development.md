# GitHub App for development

## Owner setup (Planned)

Use a separate public GitHub App. Leave the pilot and production unchanged. Use only a development repository that you can administer.

1. Get the stable development origin from the repository variable `DEVELOPMENT_ORIGIN`. Check that it equals `BETTER_AUTH_URL` in the development Vercel project. Run these commands in the repository to print the exact URLs without publishing the hostname.

   ```sh
   origin=$(gh api 'repos/{owner}/{repo}/actions/variables/DEVELOPMENT_ORIGIN' --jq .value)
   printf 'Callback URL  %s/api/v1/github/callback\nSetup URL     %s/api/v1/github/setup\n' "${origin%/}" "${origin%/}"
   ```

2. Select **Settings → Developer settings → GitHub Apps → New GitHub App**. Give the App a unique development name. Set **Homepage URL** to the stable origin.
3. Copy the first URL to **Callback URL**. Copy the second URL to **Setup URL**. Use exact matching. Turn on **Expire user authorization tokens**. Turn off **Request user authorization (OAuth) during installation** and **Enable Device Flow**. Leave **Redirect on update** off.
4. Clear **Active** under **Webhook**. Leave the webhook URL and secret empty.
5. Set **Metadata**, **Pull requests**, **Contents**, **Issues**, **Checks** and **Commit statuses** to **Read-only**. Leave all other repository, organization and account permissions at **No access**.
6. Select **Any account**. Create the App. Generate a client secret and a private key.
7. In the **Production** environment of the separate **development** Vercel project, set `GITHUB_APP_ID`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_APP_SLUG`. Use the full RSA PEM for the key. Use the last path segment of the public App URL for the slug. Keep secrets in the server settings.
8. Check that logs exclude callback query strings. After an approved development deployment, install the App on one selected test repository. Use the [Personal connection API](api.md#personal-github-app-connections-implemented-g2). Check connection, access loss, recovery and disconnect. Disconnect does not uninstall the App.
