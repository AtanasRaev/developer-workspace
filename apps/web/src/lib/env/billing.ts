export class BillingEnvValidationError extends Error {}

export type BillingEnv =
  | { enabled: false }
  | {
      enabled: true;
      STRIPE_SECRET_KEY: string;
      STRIPE_WEBHOOK_SECRET: string;
      STRIPE_PRO_PRICE_ID: string;
    };

export function parseBillingEnv(source: Readonly<Record<string, string | undefined>>): BillingEnv {
  const values = {
    STRIPE_SECRET_KEY: source.STRIPE_SECRET_KEY?.trim(),
    STRIPE_WEBHOOK_SECRET: source.STRIPE_WEBHOOK_SECRET?.trim(),
    STRIPE_PRO_PRICE_ID: source.STRIPE_PRO_PRICE_ID?.trim(),
  };
  for (const [name, value] of Object.entries(values)) {
    if (value && /^(sk|rk|pk)_live_/.test(value)) {
      throw new BillingEnvValidationError(`${name} must not contain a Stripe live-mode key.`);
    }
  }

  const { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRO_PRICE_ID } = values;
  if (!STRIPE_SECRET_KEY || !STRIPE_WEBHOOK_SECRET || !STRIPE_PRO_PRICE_ID) {
    return { enabled: false };
  }
  return { enabled: true, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRO_PRICE_ID };
}
