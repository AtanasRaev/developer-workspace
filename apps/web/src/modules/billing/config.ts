import "server-only";
import { ApiError } from "@/lib/api/errors";
import { BillingEnvValidationError, parseBillingEnv, type BillingEnv } from "@/lib/env/billing";

export type EnabledBillingEnv = Extract<BillingEnv, { enabled: true }>;

export function getBillingConfig(): BillingEnv {
  try {
    return parseBillingEnv(process.env);
  } catch (error) {
    if (!(error instanceof BillingEnvValidationError)) throw error;
    return { enabled: false };
  }
}

export function requireBillingConfig(): EnabledBillingEnv {
  const config = getBillingConfig();
  if (!config.enabled) {
    throw new ApiError("SERVICE_UNAVAILABLE", {
      details: [{ path: [], code: "billing_not_configured" }],
    });
  }
  return config;
}
