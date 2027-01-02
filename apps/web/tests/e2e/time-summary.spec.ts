import { openPersonal } from "./support/overview";
import { changeProjectState } from "./support/new-project";
import { newProject, openCreatedProject } from "./support/new-project";
import { readFile } from "node:fs/promises";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";
import { setE2eTimeZone } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 }, timezoneId: "America/Los_Angeles" });

const sofiaDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Sofia" });

test("navigates the owner-local calendar and reads corrected and archived time", async ({
  page,
}) => {
  const projectName = "LongProjectName".repeat(7);
  await signUp(page, E2E_USERS.timeSummary);
  await expect(page).toHaveURL("/app");
  await setE2eTimeZone(E2E_USERS.timeSummary.email, "Europe/Sofia");
  await openPersonal(page, "Projects");
  await newProject(page);
  await page.getByLabel("Project name").fill(projectName);
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name: projectName, exact: true })).toBeVisible();
  const projectPath = new URL(page.url()).pathname;
  const entryApi = projectPath.replace(/^\/app/, "/api/v1") + "/time-entries";
  const response = await page.request.post(entryApi, {
    headers: { origin: BASE_URL },
    data: {
      creationKey: crypto.randomUUID(),
      startsAt: "2024-03-31T20:59:58Z",
      endsAt: "2024-03-31T21:00:03Z",
    },
  });
  expect(response.status()).toBe(201);

  await page.goto("/app");
  const firstDate = sofiaDate.format();
  await openPersonal(page, "Time tracking");
  await page.getByRole("link", { name: "Week", exact: true }).press("Enter");
  const title = page.getByRole("heading", { level: 1, name: "Time tracking" });
  await expect(title).toBeVisible();
  await expect(page.getByText("Time zone: Europe/Sofia", { exact: true })).toBeVisible();
  const date = page.getByLabel("Date", { exact: true });
  expect([firstDate, sofiaDate.format()]).toContain(await date.inputValue());
  await date.fill("2024-04-01");
  await date.press("Enter");
  await expect(page).toHaveURL(/\?date=2024-04-01$/);
  const dates = page.getByRole("navigation", { name: "Dates in this week" });
  await expect(dates.locator('[aria-current="date"]')).toContainText("2024-04-01");
  await expect(dates.locator('[aria-current="date"]')).toContainText("3 s");
  await expect(page.getByText("Week total 3 s", { exact: true })).toBeVisible();
  const projects = page.getByRole("region", { name: "Project totals" });
  const entries = page.getByRole("region", { name: "Entries for selected date" });
  await expect(projects).toContainText("3 s");
  await expect(entries).toContainText("2024-04-01 00:00:03 UTC+03:00");
  await expect(entries).toContainText("3 s");
  await expectNoHorizontalScroll(page);
  await expectPageCsp(page, await page.reload());

  await page.getByRole("link", { name: "Previous week" }).press("Enter");
  await expect(dates).toContainText("2024-03-31");
  await dates.getByRole("link", { name: /2024-03-31/ }).press("Enter");
  await expect(entries).toContainText("2 s");
  await page.getByRole("link", { name: "Next week" }).press("Enter");
  await dates.getByRole("link", { name: /2024-04-01/ }).press("Enter");
  await entries.getByRole("link", { name: new RegExp(projectName) }).press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Time entry" })).toBeVisible();
  await page.getByLabel("End", { exact: true }).fill("2024-04-01 00:00:07");
  await page.getByRole("button", { name: "Save correction" }).press("Enter");
  await expect(page.locator('time[datetime="2024-03-31T21:00:07Z"]')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\?date=2024-04-01$/);
  await expect(entries).toContainText("7 s");
  await entries.getByRole("link", { name: new RegExp(projectName) }).press("Enter");
  await page.getByRole("link", { name: "Back to time tracking" }).press("Enter");
  await expect(page).toHaveURL(/\?date=2024-04-01$/);
  await expect(entries).toContainText("7 s");
  await expect(projects).toContainText("7 s");
  await expect(page.getByText("Week total 7 s", { exact: true })).toBeVisible();

  const summaryUrl = page.url();
  await page.goto(projectPath);
  await changeProjectState(page);
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await page.goto(summaryUrl);
  await expect(projects.getByText("Archived", { exact: true })).toBeVisible();
  await expect(entries.getByText("Archived", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  const returnDate = sofiaDate.format();
  await page.getByRole("link", { name: "Today", exact: true }).press("Enter");
  await expect(page).toHaveURL(summaryUrl.split("?")[0]! + "?view=week");
  await expect
    .poll(async () => [returnDate, sofiaDate.format()].includes(await date.inputValue()))
    .toBe(true);
  await expect(entries).toContainText("No saved time entries for this date.");

  const exportSection = page.getByRole("region", { name: "Timesheet export" });
  await exportSection.getByLabel("Start date (UTC)").fill("2023-01-01");
  await exportSection.getByLabel("End date (UTC)").fill("2024-03-31");
  const downloadButton = exportSection.getByRole("button", { name: "Download CSV" });
  await pressEnabled(downloadButton);
  await expect(exportSection.getByRole("alert")).toContainText("Choose a shorter date range.");
  await exportSection.getByLabel("Start date (UTC)").fill("2024-03-31");
  const downloaded = page.waitForEvent("download");
  await downloadButton.press("Enter");
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe("timesheet-2024-03-31-to-2024-03-31.csv");
  expect(await readFile(await file.path(), "utf8")).toBe(
    `Project,Work date (UTC),Duration (seconds),Billable\r\n"${projectName}",2024-03-31,9,false\r\n`,
  );
  await expect(exportSection.getByRole("alert")).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  // The fragment must not take over if the user acts before hydration.
  const target = summaryUrl.split("?")[0]! + "?view=week#timesheet-export";
  for (const action of ["scroll", "focus", "edit", "visible"]) {
    await page.goto("about:blank");
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/*.js*", async (route) => {
      await held;
      await route.continue();
    });
    const back = page.locator("aside").getByRole("link", { name: "Overview", exact: true });
    const timer = page.getByRole("button", { name: "Reload timer" });
    try {
      await page.goto(target, { waitUntil: "commit" });
      await expect(exportSection).toBeVisible();
      await expect(timer).toBeDisabled();
      await expect(downloadButton).toBeDisabled();
      if (action === "focus") {
        await page.locator("#open-menu").press("Enter");
        await back.focus();
      }
      if (action === "edit") {
        await date.fill("2025-02-14");
        await date.blur();
      }
      if (action === "visible")
        await exportSection
          .getByRole("heading")
          .evaluate((el) => el.scrollIntoView({ block: "center" }));
      else await page.evaluate((y) => window.scrollTo(0, y), action === "scroll" ? 100 : 0);
      if (action === "visible") {
        const y = await page.evaluate(() => scrollY);
        expect(y).toBeGreaterThan(0);
        release();
        await expect(exportSection.getByRole("heading")).toBeFocused();
        expect(await page.evaluate(() => scrollY)).toBe(y);
      }
    } finally {
      release();
    }
    await page.waitForLoadState("load");
    await expect(timer).toBeEnabled();
    await page.unrouteAll();
    if (action === "visible") continue;
    await expect(exportSection.getByRole("heading")).not.toBeInViewport();
    if (action === "focus") await expect(back).toBeFocused();
    if (action === "edit") await expect(date).toHaveValue("2025-02-14");
  }
  for (const action of ["reload", "back"]) {
    await page.evaluate(() => scrollTo(0, 0));
    if (action === "reload") await page.reload();
    else {
      await page.goto("/app");
      await page.goBack();
    }
    await expect(page.getByRole("button", { name: "Reload timer" })).toBeEnabled();
    await expect(exportSection.getByRole("heading")).not.toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBe(0);
  }
});
