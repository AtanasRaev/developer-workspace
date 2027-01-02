import { menuItem } from "./support/frame";
import { openTeamProjects, openPersonal } from "./support/overview";
import { projectTab, changeProjectState } from "./support/new-project";
import { newProject, openCreatedProject } from "./support/new-project";
import { defaultProjectMark } from "@devws/contracts/project-mark";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import {
  expect,
  expectNoHorizontalScroll,
  expectPageCsp,
  signIn,
  signUp,
  test,
} from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";
import { addE2eTimerInterval, setE2eTimeZone } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 }, timezoneId: "America/Los_Angeles" });

function timerSection(page: Page) {
  return page.getByRole("region", { name: "Project timer" });
}

async function createProject(page: Page, listPath: string, name: string) {
  await page.goto(listPath);
  await newProject(page);
  await page.getByLabel("Project name").fill(name);
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  return new URL(page.url()).pathname;
}

async function openProjects(page: Page, user: { name: string; email: string }) {
  await signUp(page, user);
  await expect(page).toHaveURL("/app");
  await openPersonal(page, "Projects");
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  return new URL(page.url()).pathname;
}

test("keeps running after navigation, browser closure, and sign-out", async ({ page, browser }) => {
  const user = E2E_USERS.timerRecovery;
  const listPath = await openProjects(page, user);
  const projectPath = await createProject(page, listPath, "Timer recovery");
  const timePath = `${projectPath}/time-entries`;
  await page.goto(timePath);
  const timer = timerSection(page);
  const start = timer.getByRole("button", { name: "Start timer" });
  const back = projectTab(page, "Overview");
  await expect(start).toBeEnabled();
  await projectTab(page, "Settings").focus();
  await expect(projectTab(page, "Settings")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(start).toBeFocused();
  await start.press("Enter");
  await expect(timer.getByRole("status")).toHaveText("Timer running.");
  await back.press("Enter");
  await expect(page).toHaveURL(projectPath);

  const storageState = await page.context().storageState();
  await page.context().close();
  const reopened = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 320, height: 640 },
    storageState,
  });
  try {
    const tab = await reopened.newPage();
    await expectPageCsp(tab, await tab.goto(timePath));
    const recovered = timerSection(tab);
    await expect(recovered.getByRole("status")).toHaveText("Timer running.");
    await expect(recovered.getByText("Timer recovery", { exact: true })).toBeVisible();
    await tab.getByRole("button", { name: "Open menu" }).press("Enter");
    await (await menuItem(tab, "Sign out")).press("Enter");
    await expect(tab).toHaveURL("/sign-in");
    await signIn(tab, user.email);
    await expect(tab).toHaveURL("/app");
    await tab.goto(timePath);
    await expect(recovered.getByRole("status")).toHaveText("Timer running.");
    await expect(recovered.getByText(/Elapsed work/)).not.toHaveText("Elapsed work 0 s");
    await pressEnabled(recovered.getByRole("button", { name: "Pause timer" }));
    await expect(recovered.getByRole("status")).toHaveText("Timer paused.");
    await tab.reload();
    await expect(recovered.getByRole("status")).toHaveText("Timer paused.");
    const paused = await recovered.getByText(/Elapsed work/).textContent();
    await pressEnabled(recovered.getByRole("button", { name: "Resume timer" }));
    await expect(recovered.getByRole("status")).toHaveText("Timer running.");
    await expect(recovered.getByText(/Elapsed work/)).not.toHaveText(paused ?? "");
    await recovered.getByRole("button", { name: "Stop timer" }).press("Enter");
    await expect(recovered.getByRole("status")).toHaveText("No unfinished timer.");
    await expect(tab.getByRole("list", { name: "Time entries" }).getByRole("link")).toHaveCount(2);
    await expectNoHorizontalScroll(tab);
  } finally {
    await reopened.close();
  }
});

test("retries a lost start and recovers a stale view of another project", async ({ page }) => {
  const listPath = await openProjects(page, E2E_USERS.timerRetry);
  const primary = await createProject(page, listPath, "Timer project");
  const other = await createProject(page, listPath, "Other project");
  const timePath = `${primary}/time-entries`;
  const apiPath = listPath.replace(/^\/app/, "/api/v1").replace(/\/projects$/, "/timer");
  const stale = await page.context().newPage();
  try {
    await stale.goto(`${other}/time-entries`);
    await expect(timerSection(stale).getByRole("button", { name: "Start timer" })).toBeVisible();
    await page.goto(timePath);
    const timer = timerSection(page);
    const expectedUser = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
    let firstRequest: unknown;
    await page.route(
      apiPath,
      async (route) => {
        expect(route.request().headers()["x-expected-user-id"]).toBe(expectedUser);
        firstRequest = route.request().postDataJSON();
        expect((await route.fetch()).status()).toBe(200);
        await route.abort();
      },
      { times: 1 },
    );
    await pressEnabled(timer.getByRole("button", { name: "Start timer" }));
    await expect(timer.getByRole("alert")).toContainText("Retry to check the result.");
    await page.route(apiPath, (route) => route.abort(), { times: 1 });
    const reload = timer.getByRole("button", { name: "Reload timer", exact: true });
    const read = page.waitForRequest(apiPath);
    await reload.press("Enter");
    expect((await read).headers()["x-expected-user-id"]).toBe(expectedUser);
    await expect(timer.getByRole("alert")).toContainText("Could not read the timer.");
    await expect(reload).toHaveCount(1);
    const replay = page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" && new URL(response.url()).pathname === apiPath,
    );
    await timer.getByRole("button", { name: "Retry timer change" }).press("Enter");
    const response = await replay;
    expect(response.status()).toBe(200);
    expect(response.request().headers()["x-expected-user-id"]).toBe(expectedUser);
    expect(response.request().postDataJSON()).toEqual(firstRequest);
    await expect(timer.getByRole("status")).toHaveText("Timer running.");

    const otherTimer = timerSection(stale);
    await pressEnabled(otherTimer.getByRole("button", { name: "Start timer" }));
    await expect(otherTimer.getByRole("alert")).toContainText("The timer changed");
    await expect(otherTimer.getByRole("link", { name: "Timer project" })).toHaveAttribute(
      "href",
      timePath,
    );
    await expect(otherTimer.getByRole("button", { name: "Start timer" })).toHaveCount(0);

    await projectTab(page, "Overview").press("Enter");
    await changeProjectState(page);
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "Stop this project's timer",
    );
    await otherTimer.getByRole("button", { name: "Stop timer" }).press("Enter");
    await expect(otherTimer.getByRole("button", { name: "Start timer" })).toBeEnabled();
    await page.getByRole("dialog").getByRole("button", { name: "Archive project" }).press("Enter");
    await expect(page.getByText("Archived", { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(stale);
  } finally {
    await stale.close();
  }
});

test("shows a stopped interval across the Sofia offset change and in Kathmandu", async ({
  page,
}) => {
  const user = E2E_USERS.timerZone;
  const listPath = await openProjects(page, user);
  const project = await createProject(page, listPath, "Timer time zones");
  await setE2eTimeZone(user.email, "Europe/Sofia");
  await page.goto(`${project}/time-entries`);
  const timer = timerSection(page);
  await pressEnabled(timer.getByRole("button", { name: "Start timer" }));
  await timer.getByRole("button", { name: "Pause timer" }).press("Enter");
  await expect(timer.getByRole("status")).toHaveText("Timer paused.");
  await addE2eTimerInterval("2024-10-27T00:59:59Z", "2024-10-27T01:00:01Z");
  await timer.getByRole("button", { name: "Stop timer" }).press("Enter");
  const start = page.locator('time[datetime="2024-10-27T00:59:59Z"]');
  const end = page.locator('time[datetime="2024-10-27T01:00:01Z"]');
  await expect(start).toHaveText("2024-10-27 03:59:59 UTC+03:00");
  await expect(end).toHaveText("2024-10-27 03:00:01 UTC+02:00");
  await start.locator("xpath=ancestor::a").press("Enter");
  await expect(page.getByRole("button", { name: "Save correction" })).toBeVisible();
  await expect(page.getByRole("definition").filter({ hasText: /^2 s$/ })).toBeVisible();
  await setE2eTimeZone(user.email, "Asia/Kathmandu");
  await page.reload();
  await expect(start).toHaveText("2024-10-27 06:44:59 UTC+05:45");
  await expect(end).toHaveText("2024-10-27 06:45:01 UTC+05:45");
});

test("keeps the Overview timer inline and refreshes the mounted Team timer project", async ({
  page,
}) => {
  const personal = await openProjects(page, E2E_USERS.timerRefresh);
  const path = await createProject(page, personal, "Short");
  await page.goto(path + "/time-entries");
  const timer = timerSection(page);
  await timer.getByRole("button", { name: "Start timer" }).click();
  await expect(timer.getByRole("status")).toHaveText("Timer running.");
  await page.goto("/app");
  const link = page
    .getByRole("region", { name: "Your timer", exact: true })
    .getByRole("link", { name: "Short" });
  await expect(link).toBeVisible();
  expect
    .soft(
      await link.evaluate((element) => {
        const state = document.createRange();
        state.selectNodeContents(element.closest("[data-timer]")!.querySelector("strong")!);
        return (
          state.getBoundingClientRect().bottom >
          element.querySelector("svg")!.getBoundingClientRect().top
        );
      }),
    )
    .toBe(true);

  await page.goto("/app/teams");
  await page.getByLabel("Team workspace name").fill("Timer team");
  await page.getByRole("button", { name: "Create team workspace" }).click();
  await expect(page).toHaveURL(/\/team$/);
  await openTeamProjects(page, "Timer team");
  await newProject(page);
  await page.getByLabel("Project name").fill("Before");
  await page.getByRole("button", { name: "Create project" }).click();
  await openCreatedProject(page);
  await timer.getByRole("button", { name: "Start timer" }).click();
  await expect(timer.getByText("Before", { exact: true })).toBeVisible();
  const billable = timer.getByRole("checkbox");
  await billable.check();

  const api = new URL(page.url()).pathname.replace(/^\/app/, "/api/v1");
  const mark = defaultProjectMark(api.split("/").at(-1)!);
  const color = mark.color === "blue" ? "orange" : "blue";
  const icon = mark.icon === "logo" ? "layers" : "logo";
  const edit = await page.request.patch(api, {
    headers: { origin: BASE_URL },
    data: { revision: 0, name: "After", color, icon },
  });
  expect(edit.status()).toBe(200);
  await page.getByRole("button", { name: "Refresh timer" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("After");
  await expect(billable).toBeChecked();
  const refreshed = timer.getByText("After", { exact: true });
  await expect(refreshed).toBeVisible();
  const svg = refreshed.locator("..").locator("svg");
  await expect(svg).toHaveClass(color === "blue" ? /295dc1/ : /a54908/);
  await expect(svg.locator("path")).toHaveAttribute("d", icon === "logo" ? /^M1 6/ : /^m2 7/);

  // The local pause is newer than the running snapshot from the refresh.
  const secondEdit = await page.request.patch(api, {
    headers: { origin: BASE_URL },
    data: { revision: 1, name: "Latest", color: null, icon: null },
  });
  expect(secondEdit.status()).toBe(200);
  await timer.getByRole("button", { name: "Pause timer" }).click();
  await expect(timer.getByRole("status")).toHaveText("Timer paused.");
  await expect(billable).toBeChecked();
  await expect(timer.getByText("Latest", { exact: true })).toBeVisible();
});
