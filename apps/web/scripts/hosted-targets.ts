export function isDnsHostname(hostname: string): boolean {
  const labels = hostname.split(".");
  return (
    hostname.length <= 253 &&
    labels.length >= 2 &&
    labels.every(
      (label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label) && !/\s/.test(label),
    )
  );
}

export function developmentNeonIds() {
  const projectId = process.env.WEBHOOK_NEON_PROJECT_ID;
  const branchId = process.env.WEBHOOK_NEON_BRANCH_ID;
  if (
    !projectId ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(projectId) ||
    !branchId ||
    !/^br-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(branchId)
  ) {
    throw new Error("invalid_target");
  }
  return { projectId, branchId };
}
