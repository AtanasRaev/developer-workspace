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
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Welcome, ${USER.name}`);
  await expect(page.getByRole("list", { name: "Workspaces" })).toContainText("Your role: Owner");
  await expectNoHorizontalScroll(page);
});
