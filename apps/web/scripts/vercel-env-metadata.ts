// Validate metadata from the Vercel environment variable API without reading secret values.
export function sensitiveProduction(
  value: unknown,
  allowOmittedTarget = false,
  key = "DATABASE_URL",
): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null) return;
  const row = value as Record<string, unknown>;
  const target = row.target;
  const productionOnly =
    (allowOmittedTarget && target === undefined) ||
    target === "production" ||
    (Array.isArray(target) && target.length === 1 && target[0] === "production");
  if (
    row.key !== key ||
    row.type !== "sensitive" ||
    (row.visibility !== undefined && row.visibility !== "secret") ||
    !productionOnly ||
    row.gitBranch ||
    row.configurationId ||
    row.system ||
    row.decrypted === true ||
    (row.customEnvironmentIds !== undefined &&
      (!Array.isArray(row.customEnvironmentIds) || row.customEnvironmentIds.length))
  ) {
    return;
  }
  return row;
}

export function completeSettings(response: unknown): unknown[] {
  if (
    typeof response !== "object" ||
    response === null ||
    !("envs" in response) ||
    !Array.isArray(response.envs) ||
    (!("pagination" in response) && !("hiddenProductionEnvCount" in response)) ||
    ("hiddenProductionEnvCount" in response && response.hiddenProductionEnvCount !== 0)
  ) {
    throw new Error("invalid_vercel_setting");
  }
  if ("pagination" in response) {
    const page = response.pagination as Record<string, unknown> | null;
    if (page?.count !== response.envs.length || page.next !== null || page.prev !== null) {
      throw new Error("invalid_vercel_setting");
    }
  }
  return response.envs;
}
