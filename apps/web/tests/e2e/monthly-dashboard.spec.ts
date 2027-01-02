import { navigation } from "./support/overview";
import { newProject, openCreatedProject } from "./support/new-project";
import type { Locator, Page } from "@playwright/test";
import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";
import { setE2eTimeZone } from "./support/test-db";

test.use({
  viewport: { width: 320, height: 640 },
  timezoneId: "America/Los_Angeles",
  launchOptions: { ignoreDefaultArgs: ["--disable-back-forward-cache"] },
});

function dashboard(page: Page) {
  return page.getByRole("main");
}

function figure(month: Locator, name: string) {
  return month.getByText(name, { exact: true }).locator("xpath=following-sibling::dd[1]");
}

test("refreshes the Overview after edits and timer actions, including Back at 320 px", async ({
  page,
}) => {
  const owner = E2E_USERS.monthlyDashboard;
  await signUp(page, owner);
  await expect(page).toHaveURL("/app");
  const month = dashboard(page);
  await expect(month.getByText("No active projects.", { exact: true })).toBeVisible();
  await expect(figure(month, "Estimated earnings this month")).toHaveText("No amounts reported");
  await expect(month.getByText("No timer")).toBeVisible();

  // Keep the synthetic entry and the live timer away from a local month boundary.
  const now = new Date();
  const nearStart = now.getUTCDate() === 1 && now.getUTCHours() < 2;
  const nearEnd =
    now.getUTCDate() !== 1 && new Date(now.getTime() + 2 * 3600_000).getUTCDate() === 1;
  const offset = nearStart ? 12 : nearEnd ? -12 : 0;
  const timeZone = offset === 12 ? "+12:00" : offset === -12 ? "-12:00" : "UTC";
  const date = `${new Date(now.getTime() + offset * 3600_000).toISOString().slice(0, 7)}-01`;
  await setE2eTimeZone(owner.email, timeZone);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(month.getByText(`Time zone: ${timeZone}`)).toBeVisible();
  await expect(month.locator(`time[datetime="${date.slice(0, 7)}"]`)).toBeVisible();

  const nav = await navigation(page);
  const projects = nav.getByRole("link", { name: "Projects", exact: true });
  await projects.focus();
  for (const name of ["Time overview", "Finances", "AI agents", "Workspace settings"]) {
    await page.keyboard.press("Tab");
    await expect(nav.getByRole("link", { name, exact: true })).toBeFocused();
  }
  await nav.getByRole("link", { name: "Finances", exact: true }).press("Enter");
  const report = page.getByRole("link", { name: "Reports", exact: true });
  await expect(report).toHaveAttribute("href", /development-cost-report$/);
  await page.getByRole("link", { name: "Budgets", exact: true }).press("Tab");
  await expect(report).toBeFocused();
  await page.goBack();
  await expect(month.getByRole("button", { name: "New project" })).toBeEnabled();
  await (
    await navigation(page)
  )
    .getByRole("link", { name: "Projects", exact: true })
    .press("Enter");
  await expect(page).toHaveURL(/\/projects$/);
  const projectName = "SyntheticDashboardProject".repeat(4);
  await newProject(page);
  await page.getByLabel("Project name").fill(projectName);
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name: projectName, exact: true })).toBeVisible();
  await page.getByRole("link", { name: "All entries", exact: true }).press("Enter");

  const create = page.getByRole("region", { name: "New time entry" });
  await create.getByLabel("Start", { exact: true }).fill(`${date} 00:00:00`);
  await create.getByLabel("End", { exact: true }).fill(`${date} 00:00:02`);
  await create.getByRole("button", { name: "Create time entry" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Time entry", exact: true })).toBeVisible();
  const entryPath = new URL(page.url()).pathname;
  const overview = page.getByRole("link", { name: "DevAxis", exact: true });
  await page.getByRole("button", { name: "Open menu" }).press("Enter");
  await overview.press("Enter");
  await expect(figure(month, "This month")).toHaveText("2 s");
  await expect(figure(month, "Billable this month")).toHaveText("0 s");

  await page.goBack();
  await expect(page).toHaveURL(entryPath);
  await page.getByRole("checkbox", { name: "Billable", exact: true }).check();
  await page.getByRole("button", { name: "Save correction" }).press("Enter");
  await expect(page.getByText("Billable · Time without a rate", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Open menu" }).press("Enter");
  await overview.press("Enter");
  await expect(figure(month, "This month")).toHaveText("2 s");
  await expect(figure(month, "Billable this month")).toHaveText("2 s");
  await expect(month.getByText("Billable work without a rate · 2 s")).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(entryPath);
  await page.getByLabel("End", { exact: true }).fill(`${date} 00:00:03`);
  await page.getByRole("button", { name: "Save correction" }).press("Enter");
  await expect(page.getByRole("definition").filter({ hasText: /^3 s$/ })).toBeVisible();
  await page.goForward();
  await expect(figure(month, "This month")).toHaveText("3 s");
  await expect(figure(month, "Billable this month")).toHaveText("3 s");

  await page.goBack();
  await page.getByRole("link", { name: "Back to time entries" }).press("Enter");
  const timer = page.getByRole("region", { name: "Project timer" });
  const start = timer.getByRole("button", { name: "Start timer" });
  await expect(start).toBeVisible();
  const timePath = new URL(page.url()).pathname;
  await pressEnabled(start);
  await expect(timer.getByRole("status")).toHaveText("Timer running.");
  await expect(timer.getByText(/Elapsed work/)).not.toHaveText("Elapsed work 0 s");
  await page.getByRole("button", { name: "Open menu" }).press("Enter");
  await overview.press("Enter");
  const dashboardTimer = month.getByRole("region", { name: "Your timer" });
  const timerLink = dashboardTimer.getByRole("link", { name: projectName });
  await expect(dashboardTimer).toContainText("Working");
  await expect(timerLink).toHaveAttribute("href", timePath);
  await expect(figure(month, "This month")).toHaveText("3 s");
  await expectNoHorizontalScroll(page);
  await timerLink.press("Enter");
  await pressEnabled(timer.getByRole("button", { name: "Pause timer" }));
  await expect(timer.getByRole("status")).toHaveText("Timer paused.");
  await page.goBack();
  await expect(dashboardTimer).toContainText("Paused");
  await expect(figure(month, "This month")).toHaveText("3 s");
  await timerLink.press("Enter");
  await pressEnabled(timer.getByRole("button", { name: "Stop timer" }));
  await expect(timer.getByRole("status")).toHaveText("No unfinished timer.");
  await page.goBack();
  await expect(dashboardTimer.getByText("No timer")).toBeVisible();
  await expect(figure(month, "This month")).toHaveText(/^[0-9]/);
  await expect(figure(month, "This month")).not.toHaveText("3 s");
  await expect(figure(month, "Billable this month")).toHaveText("3 s");

  await setE2eTimeZone(owner.email, "Etc/UTC");
  await expect(month.getByText(`Time zone: ${timeZone}`)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(month.getByText("Time zone: Etc/UTC")).toBeVisible();
  await expectPageCsp(page, await page.reload());
});
