import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import { seedE2ePlatformAdmin } from "./support/test-db";

test("a platform admin can grant and revoke Pro and the recipient can see the plan", async ({
  browser,
  page,
}) => {
  const anonymous = await page.goto("/admin");
  expect(anonymous?.status()).toBe(404);

  await signUp(page, E2E_USERS.planRecipient);
  const hidden = await page.goto("/admin");
  expect(hidden?.status()).toBe(404);
  const api = await page.request.get("/api/v1/admin/users");
  expect(api.status()).toBe(404);
  await page.goto("/app/settings");
  await expect(page.getByRole("definition").filter({ hasText: /^Free$/ })).toBeVisible();

  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    const admin = await context.newPage();
    await signUp(admin, E2E_USERS.platformAdmin);
    await seedE2ePlatformAdmin();
    await admin.goto("/app/settings");
    await expect(admin.getByRole("link", { name: "Platform administration" })).toBeVisible();
    const adminResponse = await admin.goto("/admin");
    expect(adminResponse?.status()).toBe(200);
    await expectPageCsp(admin, adminResponse);
    await admin.getByLabel("Email prefix").fill("E2E-PLAN-RECIPIENT");
    await admin.getByRole("button", { name: "Search users" }).click();
    await expect(admin.getByRole("listitem")).toHaveCount(1);
    expect(await scanAccessibility(admin)).toEqual([]);
    await admin.setViewportSize({ width: 320, height: 680 });
    await expectNoHorizontalScroll(admin);
    await admin.getByRole("link", { name: E2E_USERS.planRecipient.email }).click();
    await expect(admin.getByRole("heading", { name: "Plan Recipient" })).toBeVisible();
    const until = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16);
    await admin.getByLabel("End date and time (UTC, optional)").fill(until);
    await admin.getByLabel("Reason").fill("Beta access");
    expect(await scanAccessibility(admin)).toEqual([]);
    await expectNoHorizontalScroll(admin);
    await admin.getByRole("button", { name: "Grant plan" }).click();
    await expect(admin.getByRole("definition").filter({ hasText: /Pro until/ })).toBeVisible();
    await expect(admin.getByText("Beta access")).toBeVisible();

    await page.reload();
    await expect(page.getByRole("definition").filter({ hasText: /Pro until/ })).toBeVisible();
    expect((await page.goto(new URL(admin.url()).pathname))?.status()).toBe(404);

    await admin.getByRole("button", { name: "Revoke grant" }).click();
    await expect(admin.getByText(/^Revoked /)).toBeVisible();
    await expect(admin.getByRole("definition").filter({ hasText: /^Free$/ })).toBeVisible();
    await page.goto("/app/settings");
    await expect(page.getByRole("definition").filter({ hasText: /^Free$/ })).toBeVisible();
  } finally {
    await context.close();
  }
});
