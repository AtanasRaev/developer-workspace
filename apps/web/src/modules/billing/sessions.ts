import "server-only";
import {
  BILLING_PROVIDER_ERROR_MESSAGE,
  BillingProviderErrorResponse,
  BillingSession,
} from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { lockPlanGrants, planDatabaseTime } from "@/modules/plans/grant-lock";
import { findActiveGrant, resolveCurrentPlan } from "@/modules/plans/resolver";
import { requireBillingConfig } from "./config";
import { createStripeBillingClient, type StripeBillingClient } from "./stripe-client";

export const BILLING_REQUESTS_PER_MINUTE = 5;

class BillingProviderError extends Error {
  constructor() {
    super(BILLING_PROVIDER_ERROR_MESSAGE);
  }
}

async function callStripe<T>(operation: () => T | Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    // Stripe exceptions can contain credentials and request or response data.
    throw new BillingProviderError();
  }
}

function sessionUrl(session: { url: string | null; livemode: boolean }): BillingSession {
  const result = BillingSession.safeParse({ url: session.url });
  if (session.livemode !== false || !result.success) throw new BillingProviderError();
  return result.data;
}

async function findOrCreateCustomer(userId: string, stripe: StripeBillingClient) {
  const db = getDb();
  const existing = await db.billingCustomer.findUnique({
    where: { userId },
    select: { stripeCustomerId: true },
  });
  if (existing) return existing.stripeCustomerId;

  const customer = await callStripe(() =>
    stripe.createCustomer({ metadata: { userId } }, { idempotencyKey: `devws-customer:${userId}` }),
  );
  if (
    customer.livemode !== false ||
    typeof customer.id !== "string" ||
    !customer.id.startsWith("cus_")
  ) {
    throw new BillingProviderError();
  }
  try {
    await db.billingCustomer.create({ data: { userId, stripeCustomerId: customer.id } });
    return customer.id;
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
      throw error;
    }
    // Another request can save its customer before this request saves its result.
    const saved = await db.billingCustomer.findUnique({
      where: { userId },
      select: { stripeCustomerId: true },
    });
    if (!saved) throw new BillingProviderError();
    return saved.stripeCustomerId;
  }
}

export async function createCheckoutSession(
  userId: string,
  requestId: string,
): Promise<BillingSession> {
  const config = requireBillingConfig();
  await limitRequestsPerMinute(`billing-checkout|${userId}`, BILLING_REQUESTS_PER_MINUTE);
  if ((await resolveCurrentPlan(userId)).plan === "PRO") {
    throw new ApiError("CONFLICT", { details: [{ path: [], code: "already_pro" }] });
  }
  const stripe = await callStripe(() => createStripeBillingClient(config));
  const customer = await findOrCreateCustomer(userId, stripe);
  return getDb().$transaction(
    async (tx) => {
      await lockPlanGrants(tx, userId);
      const grant = await findActiveGrant(userId, await planDatabaseTime(tx), tx);
      if (grant?.plan === "PRO") {
        throw new ApiError("CONFLICT", { details: [{ path: [], code: "already_pro" }] });
      }
      const origin = getAuthEnv().BETTER_AUTH_URL;
      const successUrl = new URL("/app/settings?billing=success", origin).href;
      const cancelUrl = new URL("/app/settings?billing=cancelled", origin).href;
      // Reuse only a session that matches this account, the current price and the current
      // return URLs. A session with an older price can leave the account on Free after payment.
      // A session with an older origin still grants Pro, but returns the browser to the wrong site.
      const open = (await callStripe(() => stripe.listOpenCheckoutSessions(customer))).find(
        (candidate) =>
          candidate.clientReferenceId === userId &&
          candidate.successUrl === successUrl &&
          candidate.cancelUrl === cancelUrl &&
          candidate.lineItems.length === 1 &&
          candidate.lineItems[0]?.price === config.STRIPE_PRO_PRICE_ID &&
          candidate.lineItems[0]?.quantity === 1,
      );
      if (open) return sessionUrl(open);
      const session = await callStripe(() =>
        stripe.createCheckoutSession(
          {
            mode: "subscription",
            customer,
            line_items: [{ price: config.STRIPE_PRO_PRICE_ID, quantity: 1 }],
            client_reference_id: userId,
            metadata: { userId },
            subscription_data: { metadata: { userId } },
            success_url: successUrl,
            cancel_url: cancelUrl,
          },
          { idempotencyKey: `devws-checkout:${userId}:${requestId}` },
        ),
      );
      return sessionUrl(session);
    },
    { timeout: 30_000 },
  );
}

export async function createPortalSession(
  userId: string,
  requestId: string,
): Promise<BillingSession> {
  const config = requireBillingConfig();
  await limitRequestsPerMinute(`billing-portal|${userId}`, BILLING_REQUESTS_PER_MINUTE);
  const customer = await getDb().billingCustomer.findUnique({
    where: { userId },
    select: { stripeCustomerId: true },
  });
  if (!customer) throw new ApiError("NOT_FOUND");
  const stripe = await callStripe(() => createStripeBillingClient(config));
  const session = await callStripe(() =>
    stripe.createPortalSession(
      {
        customer: customer.stripeCustomerId,
        return_url: new URL("/app/settings", getAuthEnv().BETTER_AUTH_URL).href,
      },
      { idempotencyKey: `devws-portal:${userId}:${requestId}` },
    ),
  );
  return sessionUrl(session);
}

export async function billingSessionResponse(
  requestId: string,
  operation: () => Promise<BillingSession>,
) {
  try {
    return { data: await operation() };
  } catch (error) {
    if (!(error instanceof BillingProviderError)) throw error;
    const body = BillingProviderErrorResponse.parse({
      error: { code: "BILLING_PROVIDER_ERROR", message: BILLING_PROVIDER_ERROR_MESSAGE, requestId },
    });
    return Response.json(body, { status: 502 });
  }
}
