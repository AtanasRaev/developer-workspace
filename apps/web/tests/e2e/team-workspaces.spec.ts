import { navigation, moreTeams } from "./support/overview";
import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";
import { seedWorkspacePageTeams } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 } });

test("creates a Team from the keyboard, recovers a lost response, and lists it on reload", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.teamWorkspace);
  await expect(page).toHaveURL("/app");
  await page.getByRole("main").getByRole("link", { name: "My teams", exact: true }).press("Enter");
  const field = page.getByLabel("Team workspace name");
  await expect(page.getByText(/No teams yet/)).toBeVisible();
  await field.fill("First team");
  await field.press("Tab");
  const create = page.getByRole("button", { name: "Create team workspace" });
  await expect(create).toBeFocused();
  await expect(create).toBeEnabled();
  await create.press("Enter");
  await expect(page).toHaveURL(/\/team$/);
  await expect(
    page.getByRole("status").filter({ hasText: "Team workspace created." }),
  ).toBeVisible();
  await page.goto("/app/teams");
  const list = page.getByRole("list", { name: "My teams" });
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByText("First team", { exact: true })).toBeVisible();
  let key: string | undefined;

  const endpoint = "**/api/v1/workspaces";
  await page.route(
    endpoint,
    async (route) => {
      const value = route.request().postDataJSON().creationKey;
      if (!key) {
        key = value;
        return route.abort();
      }
      expect(value).toEqual(key);
      const saved = await route.fetch();
      expect(saved.status()).toBe(201);
      await route.abort();
    },
    { times: 2 },
  );
  const name = "W".repeat(200);
  await field.fill(name);
  await expect(create).toBeEnabled();
  await create.press("Enter");
  const retry = page.getByRole("button", { name: "Retry creation" });
  await expect(retry).toBeEnabled();
  await retry.press("Enter");
  await expect(page).toHaveURL(/\/team$/);
  await page.goto("/app/teams");
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list.getByText(name, { exact: true })).toHaveCount(1);
  await page.reload();
  const team = page
    .getByRole("list", { name: "My teams" })
    .getByRole("listitem")
    .filter({ hasText: name });
  await expect(team).toContainText(name);
  await expect(team).toContainText("Your role: Owner");

  await expectNoHorizontalScroll(page);

  const membersLink = team.getByRole("link", { name: "Switch to team", exact: true });
  await membersLink.focus();
  await membersLink.press("Enter");
  await expect(page.getByRole("heading", { name: "Team", exact: true })).toBeVisible();
  await expect(page.getByRole("banner")).toContainText(name);
  const roster = page.getByRole("table", { name: "Team members" });
  await expect(roster.locator("tbody tr")).toHaveCount(1);
  await expect(roster).toContainText(E2E_USERS.teamWorkspace.name);
  await expect(roster).toContainText("Owner");
  await expect(roster).not.toContainText(E2E_USERS.teamWorkspace.email);
  await expectNoHorizontalScroll(page);
  const nav = await navigation(page);
  await expect(nav.getByRole("link", { name: "Projects" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Sharing", exact: true }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "My sharing preferences", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("switch", { name: "Share working or paused status" }),
  ).toHaveAttribute("aria-checked", "false");
  await page.getByRole("switch", { name: "Share working or paused status" }).press("Enter");
  await expect(
    page.getByRole("switch", { name: "Share working or paused status" }),
  ).toHaveAttribute("aria-checked", "true");
  await page.reload();
  await expect(
    page.getByRole("switch", { name: "Share working or paused status" }),
  ).toHaveAttribute("aria-checked", "true");
  await page.getByRole("switch", { name: "Share working or paused status" }).press("Enter");
  await expect(
    page.getByRole("switch", { name: "Share working or paused status" }),
  ).toHaveAttribute("aria-checked", "false");
  await expectNoHorizontalScroll(page);
});

test("opens the Team after creation and recovery from a later workspace page", async ({ page }) => {
  await signUp(page, E2E_USERS.teamWorkspacePagination);
  await seedWorkspacePageTeams("teamWorkspacePagination", "Seed Team");
  await page.reload();

  const field = page.getByLabel("Team workspace name");
  const create = page.getByRole("button", { name: "Create team workspace" });
  const cards = page.getByRole("list", { name: "My teams", exact: true }).getByRole("listitem");

  await moreTeams(page, "Seed Team 21");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.getByRole("main").getByRole("link", { name: "My teams", exact: true }).press("Enter");
  await expect(page.getByRole("list", { name: "My teams" }).getByRole("listitem")).toHaveCount(21);
  // The write succeeds, but both the response and the first recovery read are lost.
  let savedKey: string | undefined;
  await page.route(
    "**/api/v1/workspaces",
    async (route) => {
      const key = route.request().postDataJSON().creationKey;
      const response = await route.fetch();
      if (!savedKey) {
        expect(response.status()).toBe(201);
        savedKey = key;
        return route.abort();
      }
      expect(key).toBe(savedKey);
      expect(response.status()).toBe(409);
      await route.fulfill({ response });
    },
    { times: 2 },
  );
  await page.route("**/api/v1/workspaces?limit=100", (route) => route.abort(), { times: 1 });
  const recoveryName = "Recovered Team";
  const recovered = cards.filter({ has: page.getByText(recoveryName, { exact: true }) });
  await field.fill(recoveryName);
  await create.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Could not check the current details",
  );
  await expect(field).toHaveValue(recoveryName);
  const retry = page.getByRole("button", { name: "Retry creation" });
  await expect(retry).toBeEnabled();
  await retry.press("Enter");
  await expect(page).toHaveURL(/\/team$/);
  await page.goto("/app/teams");
  await expect(field).toHaveValue("");
  await expect(recovered).toHaveCount(1);
  await expect(page).toHaveURL("/app/teams");
  await page.reload();
  await expect(recovered).toHaveCount(1);
  await page.goto("/app");
  await moreTeams(page, "Seed Team 21");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.getByRole("main").getByRole("link", { name: "My teams", exact: true }).press("Enter");
  const successName = "New Team";
  await field.fill(successName);
  await create.click();
  await expect(page).toHaveURL(/\/team$/);
  await expect(
    page.getByRole("status").filter({ hasText: "Team workspace created." }),
  ).toBeVisible();
  await page.goto("/app/teams");
  await expect(cards.filter({ has: page.getByText(successName, { exact: true }) })).toHaveCount(1);
});
