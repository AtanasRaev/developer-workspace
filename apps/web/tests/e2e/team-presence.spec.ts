import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";
import { expireTeamPresence } from "./support/test-db";

test("shares foreground Team activity and clears the indicator without reloading", async ({
  page,
}) => {
  test.setTimeout(45_000);
  await signUp(page, E2E_USERS.presence);
  await expect(page).toHaveURL("/app");
  const personalProjects = await page
    .getByRole("navigation", { name: "Personal workspace" })
    .getByRole("link", { name: "Projects" })
    .getAttribute("href");
  if (!personalProjects) throw new Error("Missing Personal projects link.");

  await page.goto("/app/teams");
  await page.getByLabel("Team workspace name").fill("Presence practice");
  await expect(page.getByRole("button", { name: "Create team workspace" })).toBeEnabled();
  await page.getByRole("button", { name: "Create team workspace" }).press("Enter");
  await expect(page).toHaveURL(/\/team$/);
  await page.goto("/app");
  await page
    .getByRole("listitem")
    .filter({ hasText: "Presence practice" })
    .getByRole("link", { name: "Team sharing" })
    .press("Enter");
  await expect(page).toHaveURL(/\/workspaces\/[^/]+\/team\/sharing$/);
  const presenceUrl = new URL(page.url());
  const workspaceId = presenceUrl.pathname.split("/")[3]!;
  const indicator = page.getByText("Online", { exact: true });
  const sharing = page.getByRole("switch", { name: "Share online presence" });
  await expect(sharing).toHaveAttribute("aria-checked", "false");
  await expect(
    page.locator("dl > div").filter({ hasText: "Online presence" }).getByText("—"),
  ).toBeVisible();

  const waitForActivity = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/presence"),
    );
  const initialActivity = waitForActivity();
  await sharing.click();
  await expect(sharing).toHaveAttribute("aria-checked", "true");
  expect((await initialActivity).status()).toBe(204);
  const initialActivityTime = Date.now();
  await expect(indicator).toBeVisible();
  await expectNoHorizontalScroll(page);

  let activityRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/presence")) {
      activityRequests++;
    }
  });

  await expireTeamPresence(workspaceId);
  await expect(indicator).toHaveCount(0);
  // Let the five-second sampling interval end before sending the hidden-tab keystroke.
  await expect
    .poll(() => Date.now() - initialActivityTime, { timeout: 7_000 })
    .toBeGreaterThan(5_000);
  expect(activityRequests).toBe(0);
  await expect(page).toHaveURL(presenceUrl.href);

  // The keyboard events are trusted. Change only the browser's visibility and focus signals.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.hasFocus = () => true;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.keyboard.press("Shift");
  expect(activityRequests).toBe(0);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.hasFocus = () => false;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.keyboard.press("Shift");
  await expect(
    page.locator("dl > div").filter({ hasText: "Online presence" }).getByText("—"),
  ).toBeVisible();
  expect(activityRequests).toBe(0);

  await page.evaluate(() => {
    document.hasFocus = () => true;
  });
  const recorded = waitForActivity();
  await page.keyboard.press("Shift");
  expect((await recorded).status()).toBe(204);
  await expect(indicator).toBeVisible();
  expect(activityRequests).toBe(1);

  await expireTeamPresence(workspaceId);
  await page.goto(personalProjects);
  await page.getByRole("heading", { name: "Projects", exact: true }).waitFor();
  await page.keyboard.press("Shift");
  expect(activityRequests).toBe(1);
  const online = await page.request.get(`/api/v1/workspaces/${workspaceId}/presence/online`);
  expect(await online.json()).toEqual({ data: [] });

  await page.goto(presenceUrl.href);
  await expect(sharing).toHaveAttribute("aria-checked", "true");
  await sharing.click();
  await expect(sharing).toHaveAttribute("aria-checked", "false");
  await expect(indicator).toHaveCount(0);
});
