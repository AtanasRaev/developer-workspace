import type { Page } from "@playwright/test";
import {
  cleanAccounts,
  prepareAccounts,
  reads,
  refreshes,
  switchDuringRefresh,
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

for (const row of refreshes) {
  test("refresh replaces the document: " + row.name, async ({ page }) => {
    await switchDuringRefresh(page, data, row);
  });
}

async function loseReply(page: Page, path: string) {
  let saved: unknown;
  await page.route(
    path,
    async (route) => {
      expect(route.request().headers()["x-expected-user-id"]).toBe(data.owner);
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      saved = (await response.json()).data;
      await route.abort();
    },
    { times: 1 },
  );
  return () => saved;
}

test("a retry after a lost plan reply returns the original grant", async ({ page }) => {
  await page.context().addCookies(data.cookies);
  await page.goto("/admin/users/" + data.member);
  const savedGrant = await loseReply(page, "**/grants");
  await page.getByLabel("Reason").fill("Beta access");
  const grant = page.getByRole("button", { name: "Grant plan" });
  await grant.click();
  await expect(
    page.getByText("The server did not confirm the change. Check the plan before you try again."),
  ).toBeVisible();
  const retry = page.waitForResponse("**/grants");
  await grant.click();
  const response = await retry;
  expect(response.request().headers()["x-expected-user-id"]).toBe(data.owner);
  expect(response.status()).toBe(200);
  expect((await response.json()).data).toEqual(savedGrant());
  await expect(page.getByText("Beta access", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("Beta access", { exact: true })).toHaveCount(1);
});

test("a lost feedback reply keeps the original revision for a retry", async ({ page }) => {
  await page.context().addCookies(data.cookies);
  await page.goto(data.feedback);
  await loseReply(page, "**/admin/feedback/*");
  const note = page.getByLabel("Admin note");
  await note.fill("Check totals");
  const save = page.getByRole("button", { name: "Save feedback" });
  await save.click();
  await expect(
    page.getByText(
      "The server did not confirm the change. Check the feedback before you try again.",
    ),
  ).toBeVisible();
  await save.click();
  await expect(
    page.getByText("This feedback was changed elsewhere. Reload the page."),
  ).toBeVisible();
  await page.reload();
  await expect(note).toHaveValue("Check totals");
});

test("a refused background preference and presence stop silently", async ({ page }) => {
  await page.context().addCookies(data.cookies);
  await page.goto("/app");
  // Next.js also uses role="alert" to announce the page title.
  const alerts = page.getByRole("alert").and(page.locator(":not(#__next-route-announcer__)"));
  const hide = page.getByRole("button", { name: "Hide checklist" });
  await loseReply(page, "**/account/onboarding");
  await hide.click();
  await expect(alerts).toHaveText("Could not confirm the checklist change. Try again.");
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
