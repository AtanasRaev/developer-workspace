import {
  cleanAccounts,
  prepareAccounts,
  reads,
  sameAccount,
  switchDuringRequest,
  writes,
  type Accounts,
} from "./support/account-switch";
import { expect, test } from "./support/fixtures";

let data: Accounts;
test.beforeAll(async ({ browser }) => {
  data = await prepareAccounts(browser);
});
test.afterAll(cleanAccounts);

for (const [kind, rows] of [
  ["write", writes],
  ["read", reads],
] as const) {
  for (const row of rows) {
    test(kind + " stays with the rendered account: " + row.name, async ({ page }) => {
      await switchDuringRequest(page, data, row);
    });
  }
}
test("a refused background preference and presence stop silently", async ({ page }) => {
  await page.context().addCookies(data.cookies);
  await page.goto("/app");
  // Next.js also uses role="alert" to announce the page title.
  const alerts = page.getByRole("alert").and(page.locator(":not(#__next-route-announcer__)"));
  const hide = page.getByRole("button", { name: "Hide checklist" });
  await hide.click();
  await expect(hide).toHaveCount(0);
  let restores = 0,
    activity = 0;
  await page.route("**/account/onboarding", async (route) => {
    expect(route.request().headers()["x-expected-user-id"]).toBe(data.owner);
    expect(route.request().postDataJSON()).toEqual({ hidden: false });
    restores++;
    await route.fulfill({ status: 401 });
  });
  await page.goto("/app?help=get-started");
  await expect.poll(() => restores).toBe(1);
  await expect(hide).toHaveAttribute("aria-disabled", "false");
  await expect(alerts).toHaveCount(0);
  expect(restores).toBe(1);

  await page.goto(data.team + "/team/sharing");
  await page.route("**/presence", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    expect(route.request().headers()["x-expected-user-id"]).toBe(data.owner);
    activity++;
    await route.fulfill({ status: 401 });
  });
  const sharing = page.getByRole("switch", { name: "Share online presence" });
  const refused = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/presence"),
  );
  await sharing.click();
  expect((await refused).status()).toBe(401);
  const sent = Date.now();
  await expect(sharing).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => Date.now() - sent, { timeout: 7500 }).toBeGreaterThan(5000);
  await page.keyboard.press("Shift");
  // Allow another consent check and activity request to reach the server.
  await expect.poll(() => Date.now() - sent, { timeout: 5000 }).toBeGreaterThan(6500);
  await expect(sharing).toHaveAttribute("aria-checked", "true");
  await expect(alerts).toHaveCount(0);
  expect(activity).toBe(1);
});

test("a new session for the same account works across Back and Forward", async ({ page }) => {
  await sameAccount(page, data);
});
