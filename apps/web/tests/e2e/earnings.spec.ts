import { openPersonal } from "./support/overview";
import { changeProjectState } from "./support/new-project";
import { newProject, openCreatedProject } from "./support/new-project";
import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";
import { addE2eUnreviewedEntry, setE2eTimeZone } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 }, timezoneId: "America/Los_Angeles" });

test("classifies saved time, excludes unfinished work, and shows historical Earnings at 320 px", async ({
  page,
}) => {
  const name = "Synthetic earnings project";
  await signUp(page, E2E_USERS.earnings);
  await expect(page).toHaveURL("/app");
  await setE2eTimeZone(E2E_USERS.earnings.email, "UTC");
  await openPersonal(page, "Projects");
  await newProject(page);
  await page.getByLabel("Project name").fill(name);
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  const projectPath = new URL(page.url()).pathname;
  await addE2eUnreviewedEntry();

  await page.getByRole("link", { name: "All entries", exact: true }).press("Enter");
  const create = page.getByRole("region", { name: "New time entry" });
  const createBillable = create.getByRole("checkbox", { name: "Billable", exact: true });
  await expect(createBillable).not.toBeChecked();
  await create.getByLabel("Start", { exact: true }).fill("2024-12-30 00:01:00");
  await create.getByLabel("End", { exact: true }).fill("2024-12-30 00:01:02");
  await createBillable.press("Space");
  await create.getByRole("button", { name: "Create time entry" }).press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Time entry" })).toBeVisible();
  await expect(page.getByText("Billable · Time without a rate", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Back to Time entries" }).press("Enter");
  const timePath = new URL(page.url()).pathname;
  const timer = page.getByRole("region", { name: "Project timer" });
  await pressEnabled(timer.getByRole("button", { name: "Start timer" }));
  await expect(timer.getByRole("status")).toHaveText("Timer running.");
  const stopBillable = timer.getByRole("checkbox", { name: "Billable", exact: true });
  await expect(stopBillable).not.toBeChecked();
  await expect(timer.getByText(/Elapsed work/)).not.toHaveText("Elapsed work 0 s");
  await stopBillable.press("Space");
  const stopResult = page.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname.endsWith("/timer"),
  );
  await timer.getByRole("button", { name: "Stop timer" }).press("Enter");
  const stopped = await stopResult;
  expect(stopped.status()).toBe(200);
  expect(stopped.request().postDataJSON()).toMatchObject({ action: "stop", billable: true });
  await expect(timer.getByRole("status")).toHaveText("No unfinished timer.");
  await expect(page.getByRole("list", { name: "Time entries" }).getByRole("link")).toHaveCount(3);

  await page.goto("/app");
  await openPersonal(page, "Time tracking");
  await page.getByRole("link", { name: "Week", exact: true }).press("Enter");
  const date = page.getByLabel("Date", { exact: true });
  await date.fill("2024-12-30");
  await date.press("Enter");
  await expect(page).toHaveURL(/\?date=2024-12-30$/);
  const summaryUrl = page.url();
  const earnings = page.getByRole("region", { name: "Earnings" });
  await expect(earnings).toContainText("Billable time without a rate");
  await expect(earnings).toContainText("2 s");
  await expectNoHorizontalScroll(page);
  await expectPageCsp(page, await page.reload());

  const entries = page.getByRole("region", { name: "Entries for selected date" });
  await entries.getByRole("link", { name: /Unreviewed/ }).press("Enter");
  const status = page.getByLabel("Billing status");
  await expect(status.locator("option:checked")).toHaveText("Unreviewed");
  await expect(status).toBeEnabled();
  await status.press("End");
  await expect(status.locator("option:checked")).toHaveText("Billable");
  await page.getByRole("button", { name: "Save correction" }).press("Enter");
  await expect(page.getByText("Billable · Time without a rate", { exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Billable", exact: true })).toBeChecked();
  await page.getByRole("link", { name: "Back to time tracking" }).press("Enter");
  await expect(page).toHaveURL(summaryUrl);
  await expect(earnings).toContainText("3 s");

  await page.goto(projectPath);
  await changeProjectState(page);
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await page.goto(summaryUrl);
  await expect(earnings).toContainText("3 s");
  await expect(entries.getByText("Archived", { exact: true })).toHaveCount(2);
  await page.goto(timePath);
  await expect(createBillable).toHaveCount(0);
});
