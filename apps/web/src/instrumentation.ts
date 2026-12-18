export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    const { validateMailEnv } = await import("./lib/env/mail");
    const { parseBillingEnv } = await import("./lib/env/billing");
    validateMailEnv(process.env);
    parseBillingEnv(process.env);
  }
}
