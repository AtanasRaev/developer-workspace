/** Verify the production alias through the Vercel API without account-wide token access. */

function origin(value: string | undefined): URL | null {
  const parsed = URL.parse(value ?? "");
  return parsed?.protocol === "https:" && parsed.port === "" && parsed.origin === value
    ? parsed
    : null;
}

export async function checkDeploymentAlias(
  env: Readonly<Record<string, string | undefined>>,
  request: typeof fetch = fetch,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log: (message: string) => void = console.log,
): Promise<number> {
  const deployment = origin(env.DEPLOYMENT_URL);
  const production = env.PRODUCTION_ORIGIN !== undefined;
  const label = production ? "production" : "development";
  const stable = origin(production ? env.PRODUCTION_ORIGIN : env.DEVELOPMENT_ORIGIN);
  const { VERCEL_TOKEN: token, VERCEL_ORG_ID: team, VERCEL_PROJECT_ID: project } = env;
  if (
    !deployment ||
    !stable ||
    !token ||
    !/^team_[A-Za-z0-9]+$/.test(team ?? "") ||
    !/^prj_[A-Za-z0-9]+$/.test(project ?? "")
  ) {
    log("::error::Deployment alias check configuration is invalid.");
    return 1;
  }

  async function deploymentId(host: string): Promise<string | null> {
    // Both lookups go only to this fixed API origin. Never send the token to an app URL.
    const url = new URL(`https://api.vercel.com/v13/deployments/${encodeURIComponent(host)}`);
    url.searchParams.set("teamId", team!);
    try {
      const response = await request(url, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      try {
        if (!response.ok) return null;
        const data: unknown = await response.json();
        if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
        const record = data as Record<string, unknown>;
        return typeof record.id === "string" &&
          /^dpl_[A-Za-z0-9]+$/.test(record.id) &&
          record.projectId === project &&
          record.readyState === "READY"
          ? record.id
          : null;
      } finally {
        await response.body?.cancel().catch(() => undefined);
      }
    } catch {
      // API errors and payloads can contain URLs, IDs or credentials. Do not print them.
      return null;
    }
  }

  for (let attempt = 1; attempt <= 6; attempt += 1) {
    const [newId, originId] = await Promise.all([
      deploymentId(deployment.hostname),
      deploymentId(stable.hostname),
    ]);
    if (newId !== null && originId === newId) {
      log(`The ${label} origin points to the new deployment.`);
      return 0;
    }
    if (attempt < 6) {
      log(`Deployment alias check is not ready (attempt ${attempt}). Wait 10 seconds.`);
      await pause(10_000);
    }
  }
  log(
    `::error::Could not verify the ${label} origin against the new deployment. Check the project alias, token permissions and rollback state.`,
  );
  return 1;
}

if (import.meta.main) {
  process.exitCode = await checkDeploymentAlias({
    ...process.env,
    PRODUCTION_ORIGIN:
      process.argv[2] === "production" ? (process.env.PRODUCTION_ORIGIN ?? "") : undefined,
  });
}
