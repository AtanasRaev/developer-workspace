import { cleanAccounts, prepareAccounts, switchDuringRequest } from "./support/account-switch";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, signUp, test } from "./support/fixtures";
import { seedE2eStripeBilling } from "./support/test-db";

test("billing controls open sessions, display errors, and leave the plan to Stripe confirmation", async ({
  page,
}) => {
  test.skip(
    process.env.DEVWS_E2E_BILLING_ENABLED !== "1",
    "Run with the synthetic billing configuration.",
  );
  await signUp(page, E2E_USERS.billingUser);
  await page.goto("/app/settings?tab=billing");
  const billing = page.getByRole("region", { name: "Billing" });
  const upgrade = billing.getByRole("button", { name: "Upgrade to Pro" });
  const manage = billing.getByRole("button", { name: "Manage billing" });
  await expect(upgrade).toBeEnabled();
  await expect(manage).toHaveCount(0);

  const responses = [409, 429, 502, 503];
  let requests = 0;
  let releaseFirst!: () => void;
  const first = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const checkoutUrl = "https://checkout.example.invalid/session";
  const portalUrl = "https://portal.example.invalid/session";
  await page.route(`${BASE_URL}/api/v1/account/billing/checkout`, async (route) => {
    expect(route.request().method()).toBe("POST");
    const status = responses[requests++] ?? 200;
    if (requests === 1) await first;
    await route.fulfill({
      status,
      json:
        status === 200
          ? { data: { url: checkoutUrl } }
          : { error: { message: "Internal test detail" } },
    });
  });
  await page.route(`${BASE_URL}/api/v1/account/billing/portal`, async (route) => {
    expect(route.request().method()).toBe("POST");
    await route.fulfill({ json: { data: { url: portalUrl } } });
  });
  // Both external navigations are fulfilled by Playwright. No Stripe request leaves the test.
  for (const url of [checkoutUrl, portalUrl]) {
    await page.route(url, (route) =>
      route.fulfill({ contentType: "text/html", body: "Synthetic Stripe page" }),
    );
  }

  // Hold a real intercepted request until the pending state is visible. Always release it
  // before test teardown, also when the assertion fails.
  try {
    await Promise.all([
      page.waitForRequest(
        (request) =>
          request.url() === `${BASE_URL}/api/v1/account/billing/checkout` &&
          request.method() === "POST",
      ),
      upgrade.click(),
    ]);
    await expect(billing.getByRole("button", { name: "Opening Checkout…" })).toBeDisabled();
    await expect.poll(() => requests).toBe(1);
  } finally {
    releaseFirst();
  }
  await expect(billing.getByRole("alert")).toHaveText(
    "You already have Pro. Refresh the page to see your current plan.",
  );
  for (const message of [
    "Too many billing requests. Wait a minute and try again.",
    "We could not connect to Stripe. Try again later.",
    "Billing is unavailable right now. Try again later.",
  ]) {
    await expect(upgrade).toBeEnabled();
    await upgrade.click();
    await expect(billing.getByRole("alert")).toHaveText(message);
  }
  expect(requests).toBe(4);
  await upgrade.click();
  await expect(page).toHaveURL(checkoutUrl);

  await page.goto("/app/settings?billing=success");
  await expect(billing.getByRole("status")).toHaveText(
    "Your plan updates when Stripe confirms your subscription.",
  );
  await expect(billing.getByRole("definition").filter({ hasText: /^Free$/ })).toBeVisible();
  await page.goto("/app/settings?billing=cancelled");
  await expect(billing.getByRole("status")).toHaveText("Checkout was canceled.");
  await seedE2eStripeBilling("billingUser", false);
  await page.reload();
  await expect(upgrade).toBeEnabled();
  await expect(manage).toBeEnabled();
  await manage.click();
  await expect(page).toHaveURL(portalUrl);

  await seedE2eStripeBilling("billingUser", true);
  await page.goto("/app/settings?tab=billing");
  await expect(billing.getByText("Stripe subscription", { exact: true })).toBeVisible();
  await expect(billing.getByText("Active", { exact: true })).toBeVisible();
  await expect(upgrade).toHaveCount(0);
  await expect(manage).toBeEnabled();
});

test("checkout stays with the account that opened billing", async ({ browser, page }) => {
  test.skip(
    process.env.DEVWS_E2E_BILLING_ENABLED !== "1",
    "Run with the synthetic billing configuration.",
  );
  const data = await prepareAccounts(browser);
  try {
    await switchDuringRequest(page, data, {
      name: "billing",
      match: /^POST .*\/billing\/checkout$/,
      path: () => "/app/settings?tab=billing",
      start: (p) => p.getByRole("button", { name: "Upgrade to Pro" }).click(),
    });
  } finally {
    await cleanAccounts();
  }
});
