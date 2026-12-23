import "server-only";
import { createHash, createHmac, createPrivateKey } from "node:crypto";
import { ApiError } from "@/lib/api/errors";
import { getAuthEnv } from "@/lib/env/server";
import { parseGitHubAppConfig } from "./connection";

export function configuredApp() {
  const {
    GITHUB_APP_ID,
    GITHUB_APP_CLIENT_ID: clientId,
    GITHUB_APP_CLIENT_SECRET: secret,
    GITHUB_APP_SLUG: slug,
    GITHUB_APP_PRIVATE_KEY: pem,
  } = process.env;
  const id = parseGitHubAppConfig(GITHUB_APP_ID);
  if (
    process.env.DEVWS_DEPLOYMENT === "production" ||
    !id ||
    !clientId ||
    !/^(?:Iv1\.)?[A-Za-z0-9_]{10,64}$/.test(clientId) ||
    !secret ||
    !/^[A-Za-z0-9_-]{32,128}$/.test(secret) ||
    !slug ||
    !/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug) ||
    !pem ||
    pem.length > 16384
  )
    return null;
  try {
    const key = createPrivateKey(pem.replaceAll("\\n", "\n"));
    if (key.asymmetricKeyType !== "rsa" || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
      return null;
    return {
      ...id,
      clientId,
      secret,
      key,
      installUrl: `https://github.com/apps/${slug}/installations/new`,
      redirectUri: `${getAuthEnv().BETTER_AUTH_URL}/api/v1/github/callback`,
    };
  } catch {
    return null;
  }
}
export type App = NonNullable<ReturnType<typeof configuredApp>>;
export function requireApp() {
  const app = configuredApp();
  if (!app)
    throw new ApiError("CONFLICT", { details: [{ path: [], code: "github_binding_unavailable" }] });
  return app;
}
export function verifier(app: App, state: string) {
  return createHmac("sha256", app.secret)
    .update("github-pkce:" + state)
    .digest("base64url");
}
export function authorizeUrl(app: App, state: string) {
  const params = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier(app, state)).digest("base64url"),
    allow_signup: "false",
  });
  return `https://github.com/login/oauth/authorize?${params}`;
}
