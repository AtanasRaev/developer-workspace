/** Check for signs of Vercel Authentication without sending credentials or following redirects. */

function isSsoUrl(value: string | null, origin: string): boolean {
  const url = value === null ? null : URL.parse(value);
  if (
    url?.origin !== "https://vercel.com" ||
    url.pathname !== "/sso-api" ||
    url.username ||
    url.password
  ) {
    return false;
  }
  const callback = url.searchParams.get("url");
  const returnUrl = callback === null ? null : URL.parse(callback);
  return returnUrl?.protocol === "https:" && returnUrl.origin === origin;
}

export async function isVercelAuthChallenge(response: Response, origin: string): Promise<boolean> {
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    return isSsoUrl(response.headers.get("location"), origin);
  }
  if (response.status !== 401) return false;

  // Vercel's Eve client recognizes HTML and structured JSON challenges in addition to redirects.
  // Require a challenge that directs the visitor back to the origin that we requested.
  const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (type === "text/html") {
    const body = await response.text();
    if (!body.includes("<title>Authentication Required</title>")) return false;
    const links = body.match(/https:\/\/vercel\.com\/sso-api\?[^"'<>\s]+/g) ?? [];
    return links.some((link) => isSsoUrl(link.replaceAll("&amp;", "&"), origin));
  }
  if (type !== "application/json") return false;

  const body: {
    error?: { code?: number | string; message?: string };
    protection?: { vercel_auth_callback?: string };
  } | null = await response.json().catch(() => null);
  const callback = body?.protection?.vercel_auth_callback;
  return (
    (body?.error?.code === 401 || body?.error?.code === "401") &&
    body.error.message === "Protected deployment" &&
    typeof callback === "string" &&
    isSsoUrl(callback, origin)
  );
}

export async function checkDeploymentProtection(
  env: Readonly<Record<string, string | undefined>>,
  request: typeof fetch = fetch,
  log: (message: string) => void = console.log,
): Promise<number> {
  const targets = [
    { label: "deployment", url: env.DEPLOYMENT_URL },
    { label: "origin", url: env.DEVELOPMENT_ORIGIN },
  ];
  let passed = true;
  for (const { label, url } of targets) {
    const base = URL.parse(url ?? "");
    if (base?.protocol !== "https:" || base.origin !== url) {
      log(`::error::The ${label} URL must be an HTTPS origin.`);
      passed = false;
      continue;
    }
    try {
      const response = await request(new URL("/api/v1/health", base), {
        credentials: "omit",
        redirect: "manual",
        headers: { Accept: "text/html, application/json" },
        signal: AbortSignal.timeout(30_000),
      });
      const protectedByVercel = await isVercelAuthChallenge(response, base.origin);
      await response.body?.cancel().catch(() => undefined);
      if (protectedByVercel) {
        log(
          `${label}: Vercel Authentication challenge without the bypass header (HTTP ${response.status}).`,
        );
        continue;
      }
      log(
        `::error::The ${label} returned HTTP ${response.status} without a recognized Vercel Authentication challenge. Check Deployment Protection.`,
      );
    } catch {
      log(`::error::Could not check the ${label} without the bypass header.`);
    }
    passed = false;
  }
  return passed ? 0 : 1;
}

if (import.meta.main) {
  process.exitCode = await checkDeploymentProtection(process.env);
}
