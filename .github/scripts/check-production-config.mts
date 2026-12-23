import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import {
  completeSettings,
  sensitiveProduction,
} from "../../apps/web/scripts/vercel-env-metadata.ts";
import { productionDatabaseUrl } from "../../apps/web/src/lib/env/production.ts";
import { BillingEnvValidationError, parseBillingEnv } from "../../apps/web/src/lib/env/billing.ts";

const githubSettings = [
  "GITHUB_PILOT_BINDING",
  "GITHUB_PILOT_PRIVATE_KEY",
  "GITHUB_APP_ID",
  "GITHUB_APP_SLUG",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_WEBHOOK_SECRET",
];

export async function checkProductionConfig(
  env: Readonly<Record<string, string | undefined>>,
  mode: string | undefined,
  request: typeof fetch = fetch,
  readSettings = () => readFileSync(".vercel/.env.production.local", "utf8"),
) {
  const settings = mode === "vercel" ? parseEnv(readSettings()) : undefined;
  for (const name of githubSettings) {
    if (Object.hasOwn(env, name) || (settings && Object.hasOwn(settings, name))) {
      return `Remove ${name} from production. GitHub connections are disabled.`;
    }
  }
  try {
    parseBillingEnv(env);
    if (settings) parseBillingEnv(settings);
  } catch (error) {
    if (error instanceof BillingEnvValidationError) return error.message;
    throw error;
  }
  if (settings) {
    const { mailSender } = await import("../../apps/web/src/lib/env/mail.ts");
    // Pull exposes Config values. Vercel supplies Secret values to the app at runtime.
    if (settings.DEVWS_DEPLOYMENT !== "production")
      return "Set DEVWS_DEPLOYMENT=production in Vercel.";
    if (
      !env.PRODUCTION_DB_ENDPOINT ||
      settings.PRODUCTION_DB_ENDPOINT !== env.PRODUCTION_DB_ENDPOINT
    )
      return "Set PRODUCTION_DB_ENDPOINT in Vercel to the approved direct Neon hostname.";
    if (settings.BETTER_AUTH_URL !== env.PRODUCTION_ORIGIN)
      return "Set BETTER_AUTH_URL to PRODUCTION_ORIGIN in Vercel.";
    if (settings.AUTH_TRUSTED_PROXY !== "vercel" || (settings.TRUSTED_PROXY_HOPS ?? "0") !== "0") {
      return "Set AUTH_TRUSTED_PROXY=vercel and TRUSTED_PROXY_HOPS=0 in Vercel.";
    }
    if (settings.EMAIL_VERIFICATION_TRANSPORT !== "resend")
      return "Set EMAIL_VERIFICATION_TRANSPORT to resend in Vercel.";
    if (!mailSender.safeParse(settings.EMAIL_VERIFICATION_FROM).success)
      return "Set EMAIL_VERIFICATION_FROM to a valid sender address in Vercel.";
    const url = new URL(
      `https://api.vercel.com/v10/projects/${encodeURIComponent(env.VERCEL_PROJECT_ID ?? "")}/env`,
    );
    url.searchParams.set("teamId", env.VERCEL_ORG_ID ?? "");
    url.searchParams.set("decrypt", "false");
    const response = await request(url, {
      headers: { Authorization: `Bearer ${env.VERCEL_TOKEN}` },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status !== 200 || response.headers.has("content-range")) {
      await response.body?.cancel();
      return "Could not check the Vercel production variables. Check the project and token.";
    }
    const variables = completeSettings(await response.json()).map((value) => {
      if (
        typeof value !== "object" ||
        value === null ||
        !("key" in value) ||
        typeof value.key !== "string"
      ) {
        throw new Error("invalid_vercel_setting");
      }
      return value as Record<string, unknown>;
    });
    for (const name of githubSettings) {
      if (
        variables.some(
          ({ key, target }) =>
            key === name && (target === undefined || [target].flat().includes("production")),
        )
      ) {
        return `Remove ${name} from production. GitHub connections are disabled.`;
      }
    }
    for (const name of [
      "DATABASE_URL",
      "BETTER_AUTH_SECRET",
      "SIGNUP_ALLOWED_EMAILS",
      "RESEND_API_KEY",
    ]) {
      const rows = variables.filter(({ key }) => key === name);
      if (rows.length !== 1 || !sensitiveProduction(rows[0], false, name)) {
        return `Set exactly one ${name} Secret for Production only in Vercel.`;
      }
    }
    // Vercel never returns Secret values to this check, so a live Stripe key stored as a
    // Secret could only be detected at runtime, after migrations. Production billing is not
    // enabled in v1.0 (test mode only), so refuse the release while Stripe Secrets exist.
    for (const name of ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]) {
      if (
        variables.some(
          ({ key, target }) => key === name && [target].flat().includes("production"),
        ) ||
        Object.hasOwn(settings, name)
      )
        return `Remove ${name} from the Vercel production settings. Its Secret value cannot be checked before migration, and production billing is not enabled.`;
    }
    for (const name of [
      "ALLOW_OPEN_REGISTRATION",
      "EMAIL_CAPTURE_DIR",
      "MAIL_TRANSPORT",
      "DIRECT_URL",
      "TEST_DATABASE_URL",
      "BETTER_AUTH_TRUSTED_ORIGINS",
      "BETTER_AUTH_SECRETS",
    ]) {
      if (
        variables.some(
          ({ key, target }) => key === name && [target].flat().includes("production"),
        ) ||
        Object.hasOwn(settings, name)
      )
        return `Remove ${name} from the Vercel production settings.`;
    }
    return;
  }
  const inputs = {
    PRODUCTION_ENABLED: env.PRODUCTION_ENABLED,
    PRODUCTION_ORIGIN: env.PRODUCTION_ORIGIN,
    PRODUCTION_DB_ENDPOINT: env.PRODUCTION_DB_ENDPOINT,
    VERCEL_PRODUCTION_BYPASS_SECRET: env.VERCEL_AUTOMATION_BYPASS_SECRET,
    NEON_PRODUCTION_DIRECT_URL: env.DIRECT_URL,
    VERCEL_PRODUCTION_TOKEN: env.VERCEL_TOKEN,
    VERCEL_PRODUCTION_ORG_ID: env.VERCEL_ORG_ID,
    VERCEL_PRODUCTION_PROJECT_ID: env.VERCEL_PROJECT_ID,
  };
  const missing = Object.entries(inputs)
    .filter(([, value]) => !value?.trim())
    .map(([name]) => name);
  if (missing.length)
    return `Configure the production environment. Missing workflow inputs: ${missing.join(", ")}.`;
  if (env.PRODUCTION_ENABLED !== "true")
    return "Set PRODUCTION_ENABLED=true in the production environment after setup.";
  const db = productionDatabaseUrl(env.DIRECT_URL, "migration", env.PRODUCTION_DB_ENDPOINT);
  if (!db)
    return "NEON_PRODUCTION_DIRECT_URL must use the direct Neon production migration role, PRODUCTION_DB_ENDPOINT and verify-full TLS.";
  const origin = URL.parse(env.PRODUCTION_ORIGIN!);
  if (origin?.protocol !== "https:" || origin.origin !== env.PRODUCTION_ORIGIN || origin.port) {
    return "PRODUCTION_ORIGIN must be an HTTPS origin without a path or port.";
  }
  if (
    !/^team_[A-Za-z0-9]+$/.test(env.VERCEL_ORG_ID!) ||
    !/^prj_[A-Za-z0-9]+$/.test(env.VERCEL_PROJECT_ID!)
  ) {
    return "Configure the production Vercel team and project IDs.";
  }
  if (
    env.VERCEL_PROJECT_ID === env.DEVELOPMENT_PROJECT_ID ||
    env.PRODUCTION_ORIGIN === env.DEVELOPMENT_ORIGIN
  ) {
    return "Use a separate Vercel project and origin for production.";
  }
  if (env.GITHUB_ACTIONS !== "true") return;
  for (const value of [
    origin.host,
    db.hostname,
    db.username,
    db.password,
    decodeURIComponent(db.password),
    db.pathname.slice(1),
  ]) {
    console.log(
      `::add-mask::${value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`,
    );
  }
}

if (import.meta.main) {
  let error: string | undefined;
  try {
    error = await checkProductionConfig(process.env, process.argv[2]);
  } catch {
    error =
      "Could not read the production configuration. Check the settings in docs/deployment.md.";
  }
  if (error) {
    console.error(`::error::${error}`);
    process.exitCode = 1;
  } else {
    console.log("Production configuration check passed.");
  }
}
