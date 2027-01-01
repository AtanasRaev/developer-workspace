import { personalOverview } from "./support/overview";
import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";

const USER = E2E_USERS.longName;

test.use({ viewport: { width: 320, height: 640 } });

test("pages have no horizontal scroll at 320 px, also with a name of 200 characters", async ({
  page,
}) => {
  for (const path of ["/", "/sign-in", "/sign-up"]) {
    await page.goto(path);
    await expectNoHorizontalScroll(page);
  }

  await signUp(page, USER);
  await expect(page).toHaveURL("/app");
  await personalOverview(page, USER.name);

  await expectNoHorizontalScroll(page);
});

test("public pages fit narrow screens at normal and double text size", async ({ page }) => {
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 640 });
    for (const path of [
      "/",
      "/sign-in",
      "/sign-up",
      "/forgot-password",
      "/check-your-email",
      "/verify-email#token=example",
      "/verify-email?result=success",
      "/reset-password#token=example",
      "/beta",
      "/getting-started",
    ]) {
      await page.goto(path);
      if (path.includes("#")) await expect(page.getByLabel("New password")).toBeVisible();
      await expect(page.getByRole("heading")).toHaveCount(1);
      await expect(page.getByRole("main").locator("svg")).toBeVisible();
      await expectNoHorizontalScroll(page);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await expectNoHorizontalScroll(page);
      const submit = page.locator("form button[type=submit]");
      if (await submit.count()) {
        await submit.click();
        await expect(page.locator("form input").first()).toBeFocused();
        await expect(page.locator("form [role=alert]").first()).toBeVisible();
        await expectNoHorizontalScroll(page);
      }
    }
  }
});
