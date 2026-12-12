import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";

test.use({ viewport: { width: 320, height: 640 } });

test("creates a Team from the keyboard, recovers a lost response, and lists it on reload", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.teamWorkspace);
  await expect(page).toHaveURL("/app");
  const field = page.getByLabel("Team workspace name");
  await field.fill("First team");
  await field.press("Tab");
  const create = page.getByRole("button", { name: "Create team workspace" });
  await expect(create).toBeFocused();
  await create.press("Enter");
  await expect(
    page.getByRole("status").filter({ hasText: "Team workspace created." }),
  ).toBeVisible();
  await expect(page.getByText("First team", { exact: true })).toBeVisible();

  const endpoint = "**/api/v1/workspaces";
  await page.route(
    endpoint,
    async (route) => {
      const saved = await route.fetch();
      expect(saved.status()).toBe(201);
      await route.abort();
    },
    { times: 1 },
  );
  const name = "W".repeat(200);
  await field.fill(name);
  await create.press("Enter");
  await page.getByRole("button", { name: "Retry creation" }).press("Enter");
  await page.getByRole("button", { name: "Reload workspaces" }).press("Enter");
  await expect(page.getByText(name, { exact: true })).toHaveCount(1);
  await page.reload();
  const team = page
    .getByRole("list", { name: "Workspaces" })
    .getByRole("listitem")
    .filter({ hasText: name });
  await expect(team).toContainText("Team workspace");
  await expect(team).toContainText("Your role: Owner");
  await expect(team.getByRole("link", { name: "Projects" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Projects" })).toBeVisible();
  await expectNoHorizontalScroll(page);
});
