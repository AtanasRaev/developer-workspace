import { workspaceSettings } from "./frame";
import type { Page } from "@playwright/test";
import { expect } from "./fixtures";
export async function personalOverview(page: Page, name: string) {
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview");
  await expect(page.locator(".sidebar-profile")).toContainText(name);
  await expect(page.locator(".sidebar-profile")).toContainText("Owner");
  await expect(page.locator('summary[aria-label^="Switch workspace"]')).toHaveText("Personal");
}
export async function navigation(page: Page) {
  const menu = page.getByRole("button", { name: "Open menu" });
  await expect(page.locator('aside summary[aria-label^="Switch workspace"]')).toBeAttached();
  if (await menu.isVisible()) await menu.click();
  return page.getByRole("navigation", { name: "Workspace navigation" });
}
export async function moreTeams(page: Page, name: string) {
  await navigation(page);
  await page.locator('aside summary[aria-label^="Switch workspace"]').click();
  const more = page.getByRole("button", { name: "More Teams" });
  await expect(more).toBeVisible();
  const last = page.getByRole("link", { name: name + " Team · Owner", exact: true });
  await expect(last).toHaveCount(0);
  await more.press("Enter");
  await expect(last).toBeVisible();
  return last;
}
export async function openTeamProjects(page: Page, name: string) {
  await page.goto("/app/teams");
  const team = page
    .getByRole("list", { name: "My teams" })
    .getByRole("listitem")
    .filter({ hasText: name });
  await team.getByRole("link", { name: "Switch to team" }).press("Enter");
  await expect(page).toHaveURL(/\/team$/);
  await (
    await navigation(page)
  )
    .getByRole("link", { name: "Projects", exact: true })
    .press("Enter");
  await expect(page).toHaveURL(/\/projects$/);
}

export async function openPersonal(
  page: Page,
  name: "Projects" | "Time tracking" | "Finances" | "AI agents" | "Workspace settings",
) {
  await expect(
    page.getByRole("main").getByRole("button", { name: "New project", exact: true }),
  ).toBeEnabled();
  if (name === "Workspace settings") await (await workspaceSettings(page)).press("Enter");
  else await (await navigation(page)).getByRole("link", { name, exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name, level: 1, exact: true })).toBeVisible();
}
