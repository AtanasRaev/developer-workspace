export const productionDatabase = "devws_prod";
export const productionRoles = {
  runtime: "devws_app_runtime",
  migration: "devws_prod_migrate",
  backup: "devws_prod_backup",
} as const;

const neonHost = /^ep-[a-z0-9-]+\.(?:[a-z0-9-]+\.)+neon\.tech$/;

export function productionDatabaseEndpoint(value: string | undefined): value is string {
  return !!value && neonHost.test(value) && !value.split(".")[0]?.endsWith("-pooler");
}

export function productionDatabaseUrl(
  value: string | undefined,
  role: keyof typeof productionRoles,
  endpoint: string | undefined,
): URL | null {
  const url = URL.parse(value ?? "");
  if (
    !url ||
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !productionDatabaseEndpoint(endpoint) ||
    url.hostname.replace(/^(ep-[^.]+)-pooler\./, "$1.") !== endpoint ||
    (url.port && url.port !== "5432") ||
    url.hostname.split(".")[0]?.endsWith("-pooler") !== (role === "runtime") ||
    url.username !== productionRoles[role] ||
    !url.password ||
    url.pathname !== `/${productionDatabase}` ||
    url.searchParams.get("sslmode") !== "verify-full" ||
    [...url.searchParams.keys()].some(
      (key) =>
        !["sslmode", "channel_binding"].includes(key) || url.searchParams.getAll(key).length !== 1,
    ) ||
    url.hash
  ) {
    return null;
  }
  try {
    if (/^endpoint=/i.test(decodeURIComponent(url.password))) return null;
  } catch {
    return null;
  }
  const channelBinding = url.searchParams.get("channel_binding");
  if (channelBinding !== null && !["prefer", "require"].includes(channelBinding)) return null;
  return url;
}

export function matchesProductionMigrationEndpoint(value: string, endpoint: string | undefined) {
  const url = URL.parse(value);
  if (
    !url ||
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !url.hostname ||
    !url.username ||
    !/^\/[^/]+$/.test(url.pathname) ||
    url.hash ||
    [...url.searchParams.keys()].some(
      // Prisma uses schema for isolated development and test schemas. pg ignores it.
      (key) =>
        !["sslmode", "channel_binding", "schema"].includes(key) ||
        url.searchParams.getAll(key).length !== 1,
    )
  ) {
    return false;
  }
  try {
    const user = decodeURIComponent(url.username);
    const database = decodeURIComponent(url.pathname.slice(1));
    if (database.includes("/") || /^endpoint=/i.test(decodeURIComponent(url.password)))
      return false;
    // Development URLs must have an explicit identity before they can skip the endpoint check.
    if (
      endpoint === undefined &&
      user !== productionRoles.migration &&
      user !== productionRoles.backup &&
      database !== productionDatabase
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return productionDatabaseUrl(value, "migration", endpoint) !== null;
}
