import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";
import { seedWorkspacePageTeams } from "./support/test-db";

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
  await expect(team.getByRole("link", { name: "Projects" })).toBeVisible();
  await expectNoHorizontalScroll(page);

  const membersLink = team.getByRole("link", { name: "Manage members and invitations" });
  await membersLink.focus();
  await membersLink.press("Enter");
  await expect(page.getByRole("heading", { name: "Team members" })).toBeVisible();
  await expect(page.getByRole("main").getByText(name, { exact: true })).toBeVisible();
  const roster = page.getByRole("list", { name: "Team members" });
  await expect(roster.getByRole("listitem")).toHaveCount(1);
  await expect(roster).toContainText(E2E_USERS.teamWorkspace.name);
  await expect(roster).toContainText("Owner");
  await expect(roster).not.toContainText(E2E_USERS.teamWorkspace.email);
  await expectNoHorizontalScroll(page);
  await page.getByRole("link", { name: "Back to overview" }).press("Enter");
  await expect(page).toHaveURL("/app");

  await team.getByRole("link", { name: "Team sharing" }).press("Enter");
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

test("returns to the first workspace page after Team creation and recovery", async ({ page }) => {
  await signUp(page, E2E_USERS.teamWorkspacePagination);
  await seedWorkspacePageTeams("teamWorkspacePagination", "Seed Team");
  await page.reload();

  const next = page.getByRole("link", { name: "Next workspace page" });
  const field = page.getByLabel("Team workspace name");
  const create = page.getByRole("button", { name: "Create team workspace" });
  const cards = page.getByRole("list", { name: "Workspaces", exact: true }).getByRole("listitem");

  await next.click();
  await expect(page).toHaveURL(/\/app\?cursor=/);
  await page.route(
    "**/api/v1/workspaces",
    async (route) => {
      const saved = await route.fetch();
      expect(saved.status()).toBe(201);
      await route.abort();
    },
    { times: 1 },
  );
  const recoveryName = "Recovered Team";
  const recovered = cards.filter({ has: page.getByText(recoveryName, { exact: true }) });
  await field.fill(recoveryName);
  await create.click();
  await page.getByRole("button", { name: "Retry creation" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "This request was already saved." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reload workspaces" }).click();
  await expect(recovered).toHaveCount(1);
  await expect(page).toHaveURL("/app");
  await expect(field).toHaveValue("");
  await page.reload();
  await expect(recovered).toHaveCount(1);

  await next.click();
  await expect(page).toHaveURL(/\/app\?cursor=/);
  const successName = "New Team";
  await field.fill(successName);
  await create.click();
  await expect(page).toHaveURL("/app");
  await expect(cards.filter({ has: page.getByText(successName, { exact: true }) })).toHaveCount(1);
  await expect(
    page.getByRole("status").filter({ hasText: "Team workspace created." }),
  ).toBeVisible();
});
