export const productionDatabase = "devws_prod";
export const productionRoles = {
  runtime: "devws_app_runtime",
  migration: "devws_prod_migrate",
  backup: "devws_prod_backup",
} as const;

export function productionDatabaseUrl(
  value: string | undefined,
  role: keyof typeof productionRoles,
): URL | null {
  const url = URL.parse(value ?? "");
  if (
    !url ||
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !/^ep-[a-z0-9-]+\.(?:[a-z0-9-]+\.)+neon\.tech$/.test(url.hostname) ||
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
