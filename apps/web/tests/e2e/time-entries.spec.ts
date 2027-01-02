import { responseBeforeNavigation } from "./support/response-before-navigation";
import { checkDraftSignOut } from "./support/unsaved-sign-out";
import { menuItem } from "./support/frame";
import { randomUUID } from "node:crypto";
import { openPersonal } from "./support/overview";
import { projectTab, changeProjectState } from "./support/new-project";
import { newProject, openCreatedProject } from "./support/new-project";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { personal } from "./support/project-pages";
import {
  deleteE2eUsers,
  seedBranchAttachment,
  seedLegacySession,
  setE2eTimeZone,
} from "./support/test-db";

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

  await page.getByRole("link", { name: "Back to Time entries" }).press("Enter");
  await projectTab(page, "Overview").press("Enter");
  await changeProjectState(page);
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Restore project" })).toBeEnabled();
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
  await checkDraftSignOut(page, true);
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

test("Stopping another project’s timer after archive keeps the time entry draft", async ({
  page,
  context,
}) => {
  const users = [E2E_USERS.teamPageOwner.email];
  await deleteE2eUsers(users);
  try {
    const p = await personal(page);
    const other = await context.newPage();
    await other.goto(p.settings);
    await page.goto(p.path + "/time-entries");
    const description = page.getByLabel("Description · Optional");
    const start = page.getByLabel("Start", { exact: true });
    await start.fill("2024-10-27 04:15:17");
    await description.fill("Draft for the survey");
    await changeProjectState(other);
    await expect(other.getByText("Archived", { exact: true })).toBeVisible();
    const button = page.getByRole("button", { name: "Start timer" });
    const refreshes: string[] = [];
    page.on("request", (request) => {
      if (request.headers().rsc === "1") refreshes.push(request.url());
    });
    await button.click();
    await expect(page.getByRole("main").getByRole("alert")).toBeFocused();
    await expect(button).toBeEnabled();
    expect(refreshes).toEqual([]);
    await expect(description).toHaveValue("Draft for the survey");
    await expect(start).toHaveValue("2024-10-27 04:15:17");

    const second = await other.request.post(p.api + "/projects", {
      headers: { origin: BASE_URL },
      data: { name: "Coastal survey", creationKey: randomUUID() },
    });
    expect(second.status()).toBe(201);
    const secondPath = p.root + "/projects/" + (await second.json()).data.id + "/time-entries";
    await other.goto(secondPath);
    await other.getByRole("button", { name: "Start timer" }).click();
    await expect(other.getByRole("button", { name: "Stop timer" })).toBeEnabled();

    const reload = page.getByRole("button", { name: "Reload timer" });
    const read = page.waitForResponse(
      (r) => r.url().endsWith("/timer") && r.request().method() === "GET",
    );
    await reload.click();
    expect((await read).ok()).toBe(true);
    const timer = page.getByRole("region", { name: "Project timer" });
    await expect(timer.getByRole("link")).toHaveAttribute("href", secondPath);
    await expect(timer.getByText(/Elapsed work/)).not.toHaveText("Elapsed work 0 s");
    await page.route(
      p.api + "/timer",
      async (route) => {
        expect((await route.fetch()).ok()).toBe(true);
        await route.abort();
      },
      { times: 1 },
    );
    await timer.getByRole("button", { name: "Stop timer" }).click();
    const retry = timer.getByRole("button", { name: "Retry timer change" });
    await expect(retry).toBeEnabled();
    await expect(timer.getByRole("status")).toHaveText("Timer running.");
    await retry.click();
    await expect(timer.getByRole("status")).toHaveText(
      "Timer stopped. Open All entries in the other project.",
    );
    await expect(timer.getByRole("link")).toHaveAttribute("href", secondPath);
    await expect(button).toBeEnabled();
    const workspace = page.waitForResponse(p.api);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    expect((await workspace).ok()).toBe(true);
    await expect(description).toHaveValue("Draft for the survey");
    await expect(start).toHaveValue("2024-10-27 04:15:17");
    expect(refreshes).toEqual([]);
    await expect(
      page.getByText(
        "This project was archived. Copy your text, or save again after the project is restored.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Create time entry" })).toBeEnabled();
    const open = page.getByRole("link", { name: "Open archived project" });
    for (const leave of [false, true]) {
      const question = page.waitForEvent("dialog");
      const click = open.click({ noWaitAfter: true });
      const dialog = await question;
      expect(dialog.type()).toBe("beforeunload");
      if (leave) await dialog.accept();
      else await dialog.dismiss();
      await click;
      if (!leave) await expect(description).toHaveValue("Draft for the survey");
    }
    await expect(page).toHaveURL(p.path);
    await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  } finally {
    await deleteE2eUsers(users);
  }
});

test("An empty form accepts text after archive and saves the edited entry after restore", async ({
  page,
  context,
}) => {
  const users = [E2E_USERS.teamPageOwner.email];
  await deleteE2eUsers(users);
  try {
    const p = await personal(page);
    const other = await context.newPage();
    await other.goto(p.settings);
    await page.goto(p.path + "/time-entries");
    await changeProjectState(other);
    await expect(other.getByText("Archived", { exact: true })).toBeVisible();
    const refreshes: string[] = [];
    page.on("request", (request) => {
      if (request.headers().rsc === "1") refreshes.push(request.url());
    });
    await page.getByRole("button", { name: "Start timer" }).click();
    const open = page.getByRole("link", { name: "Open archived project" });
    await expect(open).toBeVisible();
    const description = page.getByLabel("Description · Optional");
    await description.fill("Late draft");
    await page.getByLabel("Start", { exact: true }).fill("2024-10-27 04:15:17");
    await page.getByLabel("End", { exact: true }).fill("2024-10-27 05:15:17");
    const save = page.getByRole("button", { name: "Create time entry" });
    const refused = page.waitForResponse(p.project + "/time-entries");
    await save.click();
    expect((await refused).status()).toBe(409);
    const notice = page.getByRole("main").getByRole("alert");
    await expect(notice).toHaveText(
      "This project was archived. Copy your text, or save again after the project is restored.",
    );
    await expect(notice).toBeFocused();
    await save.click();
    await expect(notice).toBeFocused();
    await expect(description).toHaveValue("Late draft");
    await description.fill("Edited survey");
    await changeProjectState(other, true);
    await expect(other.getByText("Project restored.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Reload timer" }).click();
    await expect(page.getByRole("button", { name: "Start timer" })).toBeEnabled();
    await expect(open).toBeVisible();
    expect(refreshes).toEqual([]);
    const { status, body } = await responseBeforeNavigation({
      page,
      path: p.project + "/time-entries",
      send: () => save.click(),
    });
    expect(status).toBe(201);
    const entry = body.data;
    expect(entry.description).toBe("Edited survey");
    await expect(page).toHaveURL(p.path + "/time-entries/" + entry.id);
    await expect(open).toHaveCount(0);
    await expect(description).toHaveValue("Edited survey");
  } finally {
    await deleteE2eUsers(users);
  }
});

test("Closing a link removal and restoring the document keep the form after archive", async ({
  page,
}) => {
  const users = [E2E_USERS.teamPageOwner.email];
  await deleteE2eUsers(users);
  try {
    const p = await personal(page);
    const sessionId = await seedLegacySession(p.workspaceId, p.id);
    await seedBranchAttachment(p.id, { sessionId }, "maps", "a".repeat(40), "teamPageOwner");
    await page.goto(p.path + "/time-entries");
    const draft = page.getByLabel("Description · Optional");
    await draft.fill("Keep the map");
    const archived = await page.request.patch(p.project, {
      headers: { origin: BASE_URL },
      data: { archive: true, revision: 0 },
    });
    expect(archived.ok()).toBe(true);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Start timer").click();
    await expect(button("Reload timer")).toBeEnabled();
    const refreshes: string[] = [];
    page.on("request", (request) => {
      if (request.headers().rsc === "1" || request.isNavigationRequest())
        refreshes.push(request.url());
    });
    await button("Remove attachment").click();
    await button("Confirm remove").click();
    await button("Close").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const workspace = page.waitForResponse(p.api);
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect((await workspace).ok()).toBe(true);
    await expect(draft).toBeVisible();
    await expect(draft).toHaveValue("Keep the map");
    expect(refreshes).toEqual([]);
  } finally {
    await deleteE2eUsers(users);
  }
});

test("A failed read, a retry and clearing the last edit keep the form after archive", async ({
  page,
}) => {
  const users = [E2E_USERS.teamPageOwner.email];
  await deleteE2eUsers(users);
  try {
    const p = await personal(page);
    await page.goto(p.path + "/time-entries");
    const start = page.getByLabel("Start", { exact: true });
    await start.fill("2024-10-27");
    expect(
      (
        await page.request.patch(p.project, {
          headers: { origin: BASE_URL },
          data: { archive: true, revision: 0 },
        })
      ).ok(),
    ).toBe(true);
    const timer = p.api + "/timer";
    await page.route(
      timer,
      (route) => (route.request().method() === "GET" ? route.abort() : route.continue()),
      { times: 2 },
    );
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Start timer").click();
    await expect(button("Reload timer")).toBeEnabled();
    await expect(button("Start timer")).toBeDisabled();
    await expect(page.getByRole("link", { name: "Open archived project" })).toBeVisible();
    await button("Reload timer").click();
    await expect(button("Start timer")).toBeEnabled();
    await page.route(timer, (route) => route.abort(), { times: 1 });
    await button("Start timer").click();
    await button("Retry timer change").click();
    await expect(button("Reload timer")).toBeEnabled();
    await expect(start).toHaveValue("2024-10-27");
    await start.clear();
    await button("Reload timer").click();
    await expect(button("Start timer")).toBeEnabled();
    await expect(start).toHaveValue("");
    await expect(button("Create time entry")).toBeEnabled();
    await expect(page.getByRole("link", { name: "Open archived project" })).toBeVisible();
  } finally {
    await deleteE2eUsers(users);
  }
});

test("A restored project accepts a new timer after the draft survives a canceled departure", async ({
  page,
  context,
}) => {
  const users = [E2E_USERS.teamPageOwner.email];
  await deleteE2eUsers(users);
  try {
    const p = await personal(page);
    const other = await context.newPage();
    await other.goto(p.settings);
    await page.goto(p.path + "/time-entries");
    const draft = page.getByLabel("Description · Optional");
    await draft.fill("Keep the field notes");
    await page.getByLabel("Start", { exact: true }).fill("2024-10-27 04:15:17");
    await page.getByLabel("End", { exact: true }).fill("2024-10-27 05:15:17");
    await changeProjectState(other);
    await expect(other.getByText("Archived", { exact: true })).toBeVisible();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Start timer").click();
    const open = page.getByRole("link", { name: "Open archived project" });
    await expect(open).toHaveAttribute("href", p.path);
    await button("Create time entry").click();
    const alert = page.getByRole("main").getByRole("alert");
    await expect(alert).toBeFocused();
    await expect(alert).toContainText("This project was archived.");
    await button("Open menu").click();
    await (await menuItem(page, "Sign out")).click();
    await button("Stay").click();
    await button("Close menu").click();
    const questions: string[] = [];
    page.on("dialog", async (dialog) => {
      questions.push(dialog.type());
      await dialog.dismiss();
    });
    await projectTab(page, "Overview").click();
    expect(questions).toEqual(["beforeunload"]);
    await expect(draft).toHaveValue("Keep the field notes");
    await changeProjectState(other, true);
    await expect(other.getByText("Project restored.", { exact: true })).toBeVisible();
    await button("Start timer").click();
    await expect(button("Stop timer")).toBeEnabled();
    await expect(open).toHaveCount(0);
    await expect(alert).toHaveCount(0);
    await expect(button("Create time entry")).toBeEnabled();
    await expect(draft).toHaveValue("Keep the field notes");
    const refreshes: string[] = [];
    page.on("request", (request) => {
      if (request.headers().rsc === "1") refreshes.push(request.url());
    });
    const timer = page.getByRole("region", { name: "Project timer" });
    await expect(timer.getByText(/Elapsed work/)).not.toHaveText("Elapsed work 0 s");
    await button("Stop timer").click();
    await expect(button("Start timer")).toBeEnabled();
    await expect(timer.getByRole("status")).toHaveText(
      "Timer stopped. Reload the page to check the list.",
    );
    await expect(
      page.getByText("No time entries. Use the timer to record your work."),
    ).toBeVisible();
    await button("Start timer").click();
    await expect(timer.getByRole("status")).toHaveText("Timer running.");
    await expect(alert).toHaveCount(0);
    expect(refreshes).toEqual([]);
    await expect(draft).toHaveValue("Keep the field notes");
  } finally {
    await deleteE2eUsers(users);
  }
});

test("A save before Start reports the archive and keeps the entry editable through restore", async ({
  page,
  context,
}) => {
  const users = [E2E_USERS.teamPageOwner.email];
  await deleteE2eUsers(users);
  try {
    const p = await personal(page);
    const other = await context.newPage();
    await other.goto(p.settings);
    await page.goto(p.path + "/time-entries");
    const draft = page.getByLabel("Description · Optional");
    await draft.fill("Field notes");
    await page.getByLabel("Start", { exact: true }).fill("2024-10-27 04:15:17");
    await page.getByLabel("End", { exact: true }).fill("2024-10-27 05:15:17");
    await changeProjectState(other);
    await expect(other.getByText("Archived", { exact: true })).toBeVisible();
    const refreshes: string[] = [];
    page.on("request", (request) => {
      if (request.headers().rsc === "1") refreshes.push(request.url());
    });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const notice = page.getByRole("alert").filter({ hasText: "This project was archived." });
    const save = button("Create time entry");
    await save.click();
    await expect(draft).toBeEditable();
    await expect(notice).toBeFocused();
    await expect(save).toBeEnabled();
    await button("Reload timer").click();
    await expect(button("Start timer")).toBeEnabled();
    expect(refreshes).toEqual([]);
    await draft.fill("Updated notes");
    await button("Start timer").click();
    await expect(button("Start timer")).toBeEnabled();
    await expect(notice).toBeFocused();
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(1);
    await changeProjectState(other, true);
    await expect(other.getByText("Project restored.", { exact: true })).toBeVisible();
    await button("Reload timer").click();
    await expect(button("Start timer")).toBeEnabled();
    await expect(notice).toBeVisible();
    expect(refreshes).toEqual([]);
    await expect(draft).toHaveValue("Updated notes");
    await expect(draft).toBeEditable();
    const { status, body } = await responseBeforeNavigation({
      page,
      path: p.project + "/time-entries",
      send: () => save.click(),
    });
    expect(status).toBe(201);
    await expect(page).toHaveURL(p.path + "/time-entries/" + body.data.id);
    await expect(draft).toHaveValue("Updated notes");
    await expect(notice).toHaveCount(0);
  } finally {
    await deleteE2eUsers(users);
  }
});

test("An archive refusal on retry cannot rule out a saved entry", async ({ page }) => {
  const users = [E2E_USERS.teamPageOwner.email];
  await deleteE2eUsers(users);
  try {
    const p = await personal(page);
    await page.goto(p.path + "/time-entries");
    const start = page.getByLabel("Start", { exact: true });
    await start.fill("2024-10-27 04:15:17");
    await page.getByLabel("End", { exact: true }).fill("2024-10-27 05:15:17");
    const path = p.project + "/time-entries";
    let original: unknown;
    await page.route(
      path,
      async (route) => {
        original = route.request().postDataJSON();
        expect((await route.fetch()).status()).toBe(201);
        await route.abort();
      },
      { times: 1 },
    );
    const save = page.getByRole("button", { name: "Create time entry" });
    await save.click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "Retry to check the result.",
    );
    const archived = await page.request.patch(p.project, {
      headers: { origin: BASE_URL },
      data: { archive: true, revision: 0 },
    });
    expect(archived.ok()).toBe(true);
    const refusal = page.waitForResponse(path);
    await save.click();
    const response = await refusal;
    expect(response.status()).toBe(409);
    expect(response.request().postDataJSON()).toEqual(original);
    await expect(
      page.getByRole("alert").filter({ hasText: "This project was archived." }),
    ).toBeFocused();
    await expect(
      page.getByRole("alert").filter({ hasText: "The request may already be saved" }),
    ).toBeVisible();
    await expect(start).toBeDisabled();
    await expect(save).toBeDisabled();
    await page.getByRole("button", { name: "Reload time entries" }).click();
    await expect(page.getByRole("list", { name: "Time entries" }).getByRole("link")).toHaveCount(1);
  } finally {
    await deleteE2eUsers(users);
  }
});
