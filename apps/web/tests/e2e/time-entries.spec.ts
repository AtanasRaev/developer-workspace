import { openPersonal } from "./support/overview";
import { projectTab, changeProjectState } from "./support/new-project";
import { newProject, openCreatedProject } from "./support/new-project";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { setE2eTimeZone } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 }, timezoneId: "America/Los_Angeles" });

async function openProjectTime(
  page: Page,
  user: { name: string; email: string },
  timeZone: string,
) {
  await signUp(page, user);
  await expect(page).toHaveURL("/app");
  await setE2eTimeZone(user.email, timeZone);
  await openPersonal(page, "Projects");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic time project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(
    page.getByRole("heading", { level: 1, name: "Synthetic time project" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "All entries", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { level: 2, name: "Time", exact: true })).toBeVisible();
  await expect(page.getByText(`Time zone: ${timeZone}`, { exact: true })).toBeVisible();
  return new URL(page.url()).pathname.replace(/^\/app/, "/api/v1");
}

test("checks Sofia transitions, saves the selected offset, and reads archived time at 320 px", async ({
  page,
}) => {
  const endpoint = await openProjectTime(page, E2E_USERS.timeEntries, "Europe/Sofia");
  await expectNoHorizontalScroll(page);
  const create = page.getByRole("button", { name: "Create time entry" });
  const start = page.getByLabel("Start", { exact: true });
  const end = page.getByLabel("End", { exact: true });
  const alert = page.getByRole("main").getByRole("alert");

  await start.pressSequentially("2024-03-31 03:15:17");
  await start.press("Tab");
  await expect(end).toBeFocused();
  await end.pressSequentially("2024-03-31 04:15:17");
  await end.press("Tab");
  const billable = page.getByRole("checkbox", { name: "Billable", exact: true });
  await expect(billable).toBeFocused();
  await expect(billable).not.toBeChecked();
  await billable.press("Tab");
  await expect(create).toBeFocused();
  await create.press("Enter");
  await expect(alert).toContainText("Start does not exist in Europe/Sofia.");
  await expect(alert).toBeFocused();
  await expect(start).toHaveAttribute("aria-invalid", "true");

  await start.fill("2024-10-27 03:15:17");
  await end.fill("2024-10-27 04:15:17");
  const offset = page.getByLabel("Start UTC offset");
  await expect(offset).toHaveValue("");
  await expect(offset.getByRole("option", { name: "UTC+03:00" })).toHaveCount(1);
  await expect(offset.getByRole("option", { name: "UTC+02:00" })).toHaveCount(1);
  await create.press("Enter");
  await expect(alert).toContainText("Select a UTC offset for start.");
  await expect(offset).toHaveAttribute("aria-invalid", "true");
  await offset.focus();
  await offset.press("End");
  await expect(offset).toHaveValue("2024-10-27T01:15:17Z");
  await create.press("Enter");
  await expect(
    page.getByRole("heading", { level: 1, name: "Time entry", exact: true }),
  ).toBeVisible();
  const entryPath = new URL(page.url()).pathname;
  const entryApi = entryPath.replace(/^\/app/, "/api/v1");
  const savedStart = page.locator('time[datetime="2024-10-27T01:15:17Z"]');
  await expect(savedStart).toHaveText("2024-10-27 03:15:17 UTC+02:00");
  await expect(page.getByRole("definition").filter({ hasText: /^1 h$/ })).toBeVisible();
  await expectPageCsp(page, await page.reload());
  await expect(offset).toHaveValue("2024-10-27T01:15:17Z");

  await end.fill("2024-10-27 04:16:23");
  const save = page.getByRole("button", { name: "Save correction" });
  await save.press("Enter");
  await expect(page.getByRole("definition").filter({ hasText: /^1 h 1 min 6 s$/ })).toBeVisible();
  await expect(savedStart).toHaveText("2024-10-27 03:15:17 UTC+02:00");
  await expectNoHorizontalScroll(page);

  await page.getByRole("link", { name: "Back to time entries" }).press("Enter");
  await projectTab(page, "Overview").press("Enter");
  await changeProjectState(page);
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "All entries", exact: true }).press("Enter");
  await expect(
    page.getByText("This project is archived. Time entries are read-only."),
  ).toBeVisible();
  await expect(create).toHaveCount(0);
  await page.getByRole("list", { name: "Time entries" }).getByRole("link").press("Enter");
  await expect(page).toHaveURL(entryPath);
  await expect(save).toHaveCount(0);
  await expect(savedStart).toBeVisible();
  await expectNoHorizontalScroll(page);
  expect((await page.request.get(endpoint)).status()).toBe(200);
  expect((await page.request.get(entryApi)).status()).toBe(200);
});

test("keeps one Kathmandu entry after a lost response and reloads a stale correction", async ({
  page,
}) => {
  const endpoint = await openProjectTime(page, E2E_USERS.timeRetry, "Asia/Kathmandu");
  const create = page.getByRole("button", { name: "Create time entry" });
  const start = page.getByLabel("Start", { exact: true });
  const end = page.getByLabel("End", { exact: true });
  const alert = page.getByRole("main").getByRole("alert");
  await start.fill("2024-01-05 23:59:58");
  await end.fill("2024-01-06 00:01");
  let firstRequest: unknown;
  await page.route(
    endpoint,
    async (route) => {
      firstRequest = route.request().postDataJSON();
      expect((await route.fetch()).status()).toBe(201);
      await route.abort();
    },
    { times: 1 },
  );
  await create.press("Enter");
  await expect(alert).toContainText("Retry to check the result.");
  await expect(start).toBeDisabled();
  await expect(end).toBeDisabled();
  expect(firstRequest).toEqual({
    creationKey: expect.any(String),
    billable: false,
    startsAt: "2024-01-05T18:14:58Z",
    endsAt: "2024-01-05T18:16:00Z",
  });

  const received = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === endpoint,
  );
  await create.press("Enter");
  const retry = await received;
  expect(retry.status()).toBe(409);
  expect(retry.request().postDataJSON()).toEqual(firstRequest);
  await expect(alert).toContainText("The request may already be saved");
  await page.getByRole("button", { name: "Reload time entries" }).press("Enter");
  const entryLinks = page.getByRole("list", { name: "Time entries" }).getByRole("link");
  await expect(entryLinks).toHaveCount(1);
  await entryLinks.press("Enter");
  await expect(
    page.getByRole("heading", { level: 1, name: "Time entry", exact: true }),
  ).toBeVisible();
  await expect(page.locator('time[datetime="2024-01-05T18:14:58Z"]')).toHaveText(
    "2024-01-05 23:59:58 UTC+05:45",
  );
  await expect(page.getByRole("definition").filter({ hasText: /^1 min 2 s$/ })).toBeVisible();

  const entryApi = new URL(page.url()).pathname.replace(/^\/app/, "/api/v1");
  const winner = await page.request.patch(entryApi, {
    headers: { origin: BASE_URL },
    data: {
      revision: 0,
      startsAt: "2024-01-05T18:14:58Z",
      endsAt: "2024-01-05T18:17:00Z",
    },
  });
  expect(winner.status()).toBe(200);
  await end.fill("2024-01-06 00:03:00");
  await page.getByRole("button", { name: "Save correction" }).press("Enter");
  await expect(alert).toContainText("Reload the time entry before you edit again.");
  await page.getByRole("button", { name: "Reload time entry", exact: true }).press("Enter");
  await expect(end).toHaveValue("2024-01-06 00:02:00");
  await expect(page.getByRole("definition").filter({ hasText: /^2 min 2 s$/ })).toBeVisible();
});
