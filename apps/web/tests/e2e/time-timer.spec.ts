import { shortenPaste } from "./support/work-description";
import { randomUUID } from "node:crypto";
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
import { team } from "./support/project-pages";
import { deleteE2eUsers, archiveSurvey, seedTaskPages, seedWorkHistory } from "./support/test-db";
import { scanAccessibility } from "./support/scan-accessibility";

const headers = { origin: BASE_URL };
const bar = (page: Page) => page.getByRole("region", { name: "Your timer" });
const button = (page: Page, name: string) => bar(page).getByRole("button", { name, exact: true });
const press = (page: Page, name: string) => button(page, name).press("Enter");
const project = (page: Page) => bar(page).getByRole("combobox");
const description = (page: Page) => bar(page).getByRole("textbox", { name: /Description/ });
const time = (id: string) => "/app/workspaces/" + id + "/time";
const timer = (id: string) => "/api/v1/workspaces/" + id + "/timer";
async function personal(page: Page, user: { name: string; email: string }) {
  await signUp(page, user);
  const id: string = (await (await page.request.get("/api/v1/workspaces")).json()).data[0].id;
  return { id, ...(await seedWorkHistory(id, "timer")) };
}
async function inspect(page: Page, label: string) {
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expectNoHorizontalScroll(page);
      await page.screenshot({
        path: test.info().outputPath(label + "-" + width + "-" + colorScheme + ".png"),
        fullPage: true,
        animations: "disabled",
      });
      expect(await scanAccessibility(page)).toEqual([]);
    }
  }
}

async function loseReply(page: Page, id: string, name: string) {
  const expectedUser = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
  const details = name === "Save details";
  const path = timer(id) + (details ? "/details" : "");
  const writes: string[] = [];
  const methods: string[] = [];
  await page.route(path, async (route) => {
    methods.push(route.request().method());
    if (route.request().method() === "GET") return route.continue();
    expect(route.request().headers()["x-expected-user-id"]).toBe(expectedUser);
    writes.push(route.request().postData()!);
    if (writes.length > 1) return route.continue();
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort();
  });
  await press(page, name);
  const unknown = bar(page).getByRole("alert");
  await expect(unknown).toBeFocused();
  await expect(unknown).toHaveText(/did not confirm/);
  expect(writes).toHaveLength(1);
  await press(page, "Retry timer change");
  await expect(button(page, "Retry timer change")).toHaveCount(0);
  if (name === "Stop") expect(methods).toEqual(["GET", "PATCH", "GET", "PATCH"]);
  expect(writes).toEqual([writes[0], writes[0]]);
  await page.unroute(path);
  return JSON.parse(writes[0]!);
}

test("Personal timer keeps the exact changes after lost replies and refreshes filtered totals", async ({
  page,
}) => {
  test.setTimeout(120000);
  const { id, projectId, taskId } = await personal(page, E2E_USERS.timePersonal);
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/tasks/search")) requests.push(r.url());
  });
  await expectPageCsp(page, await page.goto(time(id)));
  await expect(button(page, "Start timer")).toBeDisabled();
  await inspect(page, "idle");
  const names = await project(page).locator("option").allTextContents();
  expect(new Set(names).size).toBe(3);
  await project(page).selectOption(projectId);
  expect(requests).toEqual([]);
  await press(page, "Select task");
  const search = bar(page).getByRole("searchbox");
  const searched = page.waitForRequest(
    (r) => r.url().endsWith("/tasks/search") && r.postDataJSON().text === "map",
  );
  await search.fill("map");
  expect((await searched).postDataJSON()).toMatchObject({
    workspaceId: id,
    projectId,
    archived: "exclude",
  });
  expect(requests.every((url) => url.endsWith("/tasks/search"))).toBe(true);
  await expect(button(page, "Review the map")).toBeVisible();
  // This timer has no enclosing form. Check the browser default action directly.
  await page.evaluate(() => {
    window.addEventListener(
      "keydown",
      (event) => {
        document.body.dataset.enterPrevented = String(event.defaultPrevented);
      },
      { once: true },
    );
  });
  await search.press("Enter");
  await expect(page.locator("body")).toHaveAttribute("data-enter-prevented", "true");
  await expect(search).toBeFocused();
  await press(page, "Review the map");
  await description(page).fill("Check route labels");
  const start = await loseReply(page, id, "Start timer");
  expect(start).toMatchObject({
    action: "start",
    taskId,
    projectId,
    description: "Check route labels",
  });
  await expect(bar(page)).toContainText("Working");
  await expect(bar(page)).toContainText("Check route labels");
  await expect(bar(page)).toContainText("Review the map");
  await inspect(page, "running");
  await archiveSurvey(projectId, "Review the map");
  await press(page, "Edit details");
  await expect(description(page)).toBeFocused();
  await description(page).fill("Check street labels");
  await expect(button(page, "Stop")).toBeDisabled();
  await expect(bar(page)).toContainText("Save or cancel your details first.");
  await inspect(page, "unsaved");
  await press(page, "Pause");
  await expect(button(page, "Resume")).toBeEnabled();
  await expect(description(page)).toHaveValue("Check street labels");
  const details = await loseReply(page, id, "Save details");
  expect(details).toEqual({ revision: 2, taskId, description: "Check street labels" });
  await expect(bar(page)).toContainText("Details saved.");
  await press(page, "Edit details");
  await press(page, "Remove task");
  await press(page, "Cancel");
  await expect(bar(page)).toContainText("Review the map");
  await press(page, "Resume");
  await bar(page).getByRole("checkbox", { name: "Billable" }).check();
  const stop = await loseReply(page, id, "Stop");
  expect(stop).toEqual({
    action: "stop",
    revision: 3,
    requestKey: expect.any(String),
    billable: true,
  });
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(bar(page)).toContainText(
    "Timer stopped. Work outside the selected period or filters is not shown.",
  );
  await expect(page.getByRole("article")).toContainText("Review the map");
  const sessions = await page.request.get(
    "/api/v1/workspaces/" + id + "/projects/" + projectId + "/completed-timer-sessions",
  );
  expect((await sessions.json()).data[0]).toMatchObject({
    description: "Check street labels",
    task: { id: taskId, archived: true },
  });
  await expect(page.getByRole("article")).toContainText("Billable");
  await expect(page.locator('dl[aria-label="Period totals"]')).toContainText(/Total tracked[1-9]/);
  expect((await (await page.request.get(timer(id))).json()).data.revision).toBe(4);
});

test("Team timers are private, exclude pauses and refresh the Member and Owner views", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const owner = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(page, E2E_USERS.timeMember);
    await signUp(owner, E2E_USERS.timeOwner);
    const { id: projectId, workspaceId: id } = await seedTaskPages("timeMember");
    for (const user of [owner, page]) {
      await user.goto(time(id));
      await project(user).selectOption(projectId);
      await expect(bar(user)).toContainText(
        "The Team Owner can read this after you stop the timer.",
      );
      if (user === page) {
        await press(user, "Select task");
        await press(user, "Publish beta notes");
        await description(user).fill("Check the translation");
      }
      await press(user, "Start timer");
      await expect(button(user, "Pause")).toBeEnabled();
      await expect(bar(user).getByRole("checkbox")).toHaveCount(user === owner ? 1 : 0);
    }
    await inspect(page, "member");
    await press(owner, "Reload timer");
    await expect(bar(owner)).toContainText("No task");
    await expect(owner.locator("body")).not.toContainText("Check the translation");
    for (const user of [page, owner]) {
      await expect(bar(user).getByRole("timer")).not.toHaveText(/00:00:00/);
      await press(user, "Pause");
      await expect(button(user, "Resume")).toBeEnabled();
      const elapsed = await bar(user).getByRole("timer").textContent();
      await press(user, "Edit details");
      await description(user).fill(
        user === page ? "Check the final translation" : "Review release notes",
      );
      await press(user, "Save details");
      await expect(bar(user)).toContainText("Details saved.");
      await expect(bar(user).getByRole("timer")).toHaveText(elapsed!);
      await press(user, "Resume");
      await expect(bar(user).getByRole("timer")).not.toHaveText(elapsed!);
      if (user === owner) await bar(user).getByRole("checkbox").check();
      const write = user.waitForRequest(
        (r) => r.method() === "PATCH" && r.url().endsWith("/timer"),
      );
      await press(user, "Stop");
      expect((await write).postDataJSON().billable).toBe(user === owner ? true : undefined);
      await expect(user.getByRole("article")).toHaveCount(user === owner ? 2 : 1);
      await expect(user.locator('dl[aria-label="Period totals"]')).toContainText(
        /Total tracked[1-9]/,
      );
    }
    await owner.getByRole("searchbox").fill("final translation");
    await expect(owner.getByRole("article")).toHaveCount(1);
    await expect(owner.getByRole("article")).toContainText("Publish beta notes");
    await expect(page.locator("body")).not.toContainText("Review release notes");
    for (const user of [owner, page]) {
      await project(user).selectOption(projectId);
      if (user === owner) {
        await press(user, "Select task");
        await press(user, "Publish beta notes");
        await description(user).fill("Owner review");
      }
      await press(user, "Start timer");
      await expect(button(user, "Pause")).toBeEnabled();
    }
    await expect(bar(page)).toContainText("No task");
    await expect(bar(owner).getByRole("timer")).not.toHaveText("00:00:00");
    const refreshed = owner.waitForResponse("/api/v1/workspaces/" + id + "/work-history/search");
    await press(owner, "Stop");
    await refreshed;
    await expect(owner.getByText("Search complete.", { exact: true })).toBeAttached();
    await expect(bar(owner)).toContainText(
      "Timer stopped. Work outside the selected period or filters is not shown.",
    );
    await expect(owner.getByRole("article")).toHaveCount(1);
    const members = "/api/v1/workspaces/" + id + "/members";
    const member = (await (await owner.request.get(members)).json()).data.find(
      (m: { role: string }) => m.role === "MEMBER",
    );
    const data = { userId: member.userId, membershipVersion: member.membershipVersion };
    expect((await owner.request.patch(members, { headers, data })).ok()).toBe(true);
    await press(page, "Reload timer");
    await expect(bar(page).getByRole("checkbox")).toBeEnabled();
    await press(owner, "Reload timer");
    await expect(owner.getByText("Only your own work.")).toBeVisible();
    await project(owner).selectOption(projectId);
    await press(owner, "Start timer");
    await expect(button(owner, "Pause")).toBeEnabled();
    await expect(bar(owner).getByRole("checkbox")).toHaveCount(0);
    await press(owner, "Edit details");
    await description(owner).fill("Private draft");
    const previous = (await (await page.request.get(members)).json()).data.find(
      (m: { role: string }) => m.role === "MEMBER",
    );
    expect(
      (
        await page.request.delete(members, {
          headers,
          data: { userId: previous.userId, membershipVersion: previous.membershipVersion },
        })
      ).ok(),
    ).toBe(true);
    await press(owner, "Save details");
    await expect(bar(owner)).toHaveCount(0);
    await expect(owner.getByText("Private draft")).toHaveCount(0);
  } finally {
    await owner.close();
  }
});

async function returnDuringRequest(page: Page, id: string, action: string, signOut = false) {
  await page.route(
    timer(id),
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      if (signOut) await page.context().clearCookies();
      await page.evaluate(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new FocusEvent("focus"));
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await press(page, action);
}

test("project and task changes, tab restore, Week, and expired access", async ({ page }) => {
  const { id, projectId, taskId } = await personal(page, E2E_USERS.timeChanges);
  await page.goto(time(id) + "?view=week");
  await project(page).selectOption(projectId);
  await press(page, "Select task");
  await press(page, "Review the map");
  const other = (await project(page)
    .locator("option")
    .evaluateAll(
      (options, first) =>
        options
          .map((o) => (o as HTMLOptionElement).value)
          .find((value) => value && value !== first),
      projectId,
    ))!;
  await project(page).selectOption(other);
  await expect(button(page, "Select task")).toBeVisible();
  expect(
    (
      await page.request.patch(timer(id), {
        headers,
        data: {
          action: "start",
          revision: 0,
          requestKey: randomUUID(),
          projectId: other,
          taskId,
        },
      })
    ).status(),
  ).toBe(404);
  const path = "/api/v1/workspaces/" + id + "/projects/" + other;
  const { revision } = (await (await page.request.get(path)).json()).data;
  expect(
    (await page.request.patch(path, { headers, data: { revision, archive: true } })).ok(),
  ).toBe(true);
  await press(page, "Start timer");
  await expect(bar(page).getByRole("alert")).toContainText("This project is archived.");
  await expect(project(page).locator("option")).toHaveCount(2);
  await project(page).selectOption(projectId);
  await press(page, "Select task");
  await press(page, "Review the map");
  await archiveSurvey(projectId, "Review the map");
  await press(page, "Start timer");
  await expect(bar(page).getByRole("alert")).toContainText("This task is archived.");
  await press(page, "Remove task");
  const startedOnce = await shortenPaste(
    page,
    description(page),
    button(page, "Start timer"),
    timer(id),
    "Plan",
  );
  await press(page, "Start timer");
  await expect(button(page, "Pause")).toBeEnabled();
  startedOnce("PATCH");
  await press(page, "Edit details");
  await description(page).fill("🐬".repeat(201));
  await press(page, "Save details");
  await expect(bar(page).getByRole("alert")).toContainText("200 characters");
  await description(page).fill("Two\twords");
  const invalidRequests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes(timer(id))) invalidRequests.push(r.method());
  });
  await press(page, "Save details");
  await expect(description(page)).toBeFocused();
  await expect(bar(page).getByRole("alert")).toContainText("without tabs");
  expect(invalidRequests).toEqual([]);
  // Exercise a server refusal independently of the check in the field.
  await description(page).fill("Two words");
  await page.route(
    timer(id) + "/details",
    async (route) => {
      const response = await route.fetch({
        postData: { ...route.request().postDataJSON(), description: "Two\twords" },
      });
      expect(response.status()).toBe(400);
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  // Save reads before the write and after the rejection. The queued read comes last.
  let detailReads = 0;
  const checkedDetails = page.waitForResponse(
    (response) => {
      if (!response.url().endsWith(timer(id)) || response.request().method() !== "GET")
        return false;
      detailReads++;
      return detailReads === 3;
    },
    { timeout: 5000 },
  );
  await returnDuringRequest(page, id, "Save details");
  await (await checkedDetails).finished();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await expect(bar(page).getByRole("alert")).toContainText(
    "Use one line of up to 200 characters without tabs or other control characters.",
  );
  const editedOnce = await shortenPaste(
    page,
    description(page),
    button(page, "Save details"),
    timer(id),
    "  " + "🐬".repeat(200) + "  ",
  );
  await press(page, "Save details");
  await expect(bar(page)).toContainText("Details saved.");
  editedOnce("PUT");
  await expect(bar(page)).toContainText("🐬".repeat(200));
  await press(page, "Edit details");
  await description(page).fill("Private draft");
  await page.route(
    timer(id),
    async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.data.serverNow = new Date(Date.parse(json.data.runningSince) + 7200000).toISOString();
      await route.fulfill({ response, json });
    },
    { times: 1 },
  );
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(bar(page).getByRole("timer")).toHaveText(/^02:00:/);
  await expect(description(page)).toBeFocused();
  const tab = await page.context().newPage();
  await tab.goto(time(id));
  await press(tab, "Edit details");
  await description(tab).fill("Other tab");
  await press(tab, "Save details");
  await expect(bar(tab)).toContainText("Details saved.");
  await press(page, "Save details");
  await expect(bar(page)).toContainText("Other tab");
  await expect(description(page)).toHaveValue("Private draft");
  await page.route(
    timer(id) + "/details",
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true);
      await route.abort();
    },
    { times: 1 },
  );
  await press(page, "Save details");
  await expect(button(page, "Retry timer change")).toBeEnabled();
  await press(tab, "Reload timer");
  await expect(bar(tab)).toContainText("Private draft");
  await press(tab, "Edit details");
  await description(tab).fill("Newer details");
  await press(tab, "Save details");
  await expect(bar(tab)).toContainText("Details saved.");
  await press(page, "Retry timer change");
  await expect(bar(page).getByRole("alert")).toContainText("The first result is unknown.");
  await expect(bar(page)).toContainText("Newer details");
  await expect(description(page)).toHaveValue("Private draft");
  await press(tab, "Pause");
  await expect(button(tab, "Resume")).toBeEnabled();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(button(page, "Resume")).toBeEnabled();
  await expect(description(page)).toHaveValue("Private draft");
  await press(page, "Cancel");
  await press(page, "Resume");
  await expect(button(page, "Pause")).toBeEnabled();
  await expect(bar(page).getByRole("timer")).not.toHaveText(/00:00:00/);
  await press(page, "Stop");
  await expect(page.getByText(/Week total [1-9]/)).toBeVisible();
  await expect(
    page.getByText("Timer stopped. Work outside the selected week is not shown."),
  ).toBeFocused();
  await project(page).focus();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(project(page)).toBeFocused();
  await press(tab, "Reload timer");
  await expect(button(tab, "Start timer")).toBeVisible();
  await project(tab).selectOption(projectId);
  let attempts = 0;
  await tab.route(timer(id), async (route) => {
    if (route.request().method() === "GET") return route.continue();
    attempts++;
    await route.abort();
  });
  await press(tab, "Start timer");
  await expect(button(tab, "Retry timer change")).toBeEnabled();
  await press(tab, "Reload timer");
  await expect(bar(tab)).toContainText("Timer reloaded.");
  await expect(button(tab, "Retry timer change")).toHaveCount(0);
  await expect(bar(tab)).not.toContainText(/Timer started|refused|saved/);
  expect(attempts).toBe(1);
  await description(tab).fill("Private draft");

  await project(page).selectOption(projectId);
  await press(page, "Start timer");
  await press(page, "Edit details");
  await description(page).fill("Private draft");
  const reads: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && (path === "/api/v1/me" || path === timer(id)))
      reads.push(path);
  });
  const checked = page.waitForResponse(
    (response) => response.url().endsWith(timer(id)) && response.request().method() === "GET",
  );
  await returnDuringRequest(page, id, "Pause");
  await expect(bar(page).getByText("Timer paused.")).toBeFocused();
  expect((await checked).request().headers()["x-expected-user-id"]).toBe(
    (await (await page.request.get("/api/v1/me")).json()).data.user.id,
  );
  await (await checked).finished();
  expect(reads).toEqual(["/api/v1/me", "/api/v1/me", timer(id)]);
  await expect(description(page)).toHaveValue("Private draft");
  await expect(bar(page).getByText("Timer paused.")).toBeFocused();
  await press(page, "Resume");
  await expect(button(page, "Pause")).toBeEnabled();
  await returnDuringRequest(page, id, "Pause", true);
  await expect(page).toHaveURL(/sign-in/);
  await expect(bar(page)).toHaveCount(0);

  await press(tab, "Reload timer");
  await expect(tab).toHaveURL(/sign-in/);
  await expect(bar(tab)).toHaveCount(0);
});

test("focus checks the account once and removes the draft after sign-in in another window", async ({
  page,
}) => {
  const { id, projectId } = await personal(page, E2E_USERS.timeFocus);
  await page.goto(time(id));
  await project(page).selectOption(projectId);
  await press(page, "Start timer");
  await press(page, "Edit details");
  await description(page).fill("Private notes");
  const reads: string[] = [];
  const writes: string[] = [];
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.accept();
  });
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/v1/workspaces/" + id || path === timer(id)) reads.push(path);
    if (path.startsWith(timer(id)) && request.method() !== "GET") writes.push(path);
  });
  const loaded = page.waitForResponse(timer(id));
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new FocusEvent("focus"));
  });
  await loaded;
  await expect(description(page)).toHaveValue("Private notes");
  expect(reads).toEqual(["/api/v1/workspaces/" + id, timer(id)]);

  const popup = page.waitForEvent("popup");
  await page.evaluate(() => {
    window.open("/app", "_blank", "popup");
  });
  const other = await popup;
  await other.getByRole("button", { name: "Sign out" }).click();
  await expect(other).toHaveURL("/sign-in");
  await signUp(other, E2E_USERS.timeOther);
  await expect(description(page)).toHaveValue("Private notes");
  // Headless Chromium keeps both windows visible and can keep both focused.
  const reloaded = page.waitForEvent("framenavigated");
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await expect(bar(page)).toHaveCount(0);
  await reloaded;
  await expect(description(page)).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("Private notes");
  expect(dialogs).toEqual([]);
  expect(writes).toEqual([]);
  await other.close();
});

test("Week asks before leaving a timer draft and opens without a question after save", async ({
  page,
}) => {
  const { id, projectId } = await personal(page, E2E_USERS.timeLeave);
  await page.goto(time(id));
  const week = page.getByRole("link", { name: "Week", exact: true });
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.dismiss();
  });
  const canLeave = () =>
    page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  await description(page).fill("Only text");
  expect(await canLeave()).toBe(false);
  await description(page).clear();
  expect(await canLeave()).toBe(true);
  await project(page).selectOption(projectId);
  await week.click();
  expect(dialogs).toEqual(["beforeunload"]);
  await expect(project(page)).toHaveValue(projectId);
  await press(page, "Start timer");
  await expect(button(page, "Edit details")).toBeEnabled();
  expect(await canLeave()).toBe(true);
  await press(page, "Edit details");
  await description(page).fill("Check the map");
  await week.click();
  expect(dialogs).toEqual(["beforeunload", "beforeunload"]);
  await expect(description(page)).toHaveValue("Check the map");
  await press(page, "Save details");
  await expect(bar(page)).toContainText("Details saved.");
  await week.click();
  await expect(page).toHaveURL(time(id) + "?view=week");
  expect(dialogs).toHaveLength(2);
  await expect(bar(page)).toContainText("Check the map");
  await press(page, "Edit details");
  await description(page).fill("Discard");
  await press(page, "Cancel");
  expect(await canLeave()).toBe(true);
  await press(page, "Stop");
  await expect(bar(page)).toContainText("Timer stopped.");
  expect(await canLeave()).toBe(true);

  await project(page).selectOption(projectId);
  await press(page, "Start timer");
  await press(page, "Edit details");
  const stopped = await page.request.patch(timer(id), {
    headers,
    data: { action: "stop", revision: 3, requestKey: randomUUID(), billable: false },
  });
  expect(stopped.ok()).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
  await expect(bar(page)).toContainText("Your entries are still here. The timer changed.");
  await expect(description(page)).toHaveValue("");
  expect(await canLeave()).toBe(true);
  await page.getByRole("link", { name: "Sessions", exact: true }).click();
  await expect(page).toHaveURL(time(id));
  expect(dialogs).toHaveLength(2);
});

test("Stop retry shows replacement details and requires a new decision at the same revision", async ({
  page,
}) => {
  const { id, projectId } = await personal(page, E2E_USERS.timeStopRetry);
  await page.goto(time(id));
  await stopRetry(page, id, projectId, 1, false);
  await stopRetry(page, id, projectId, 3, true);
});

async function stopRetry(
  page: Page,
  id: string,
  projectId: string,
  revision: number,
  restore: boolean,
) {
  await project(page).selectOption(projectId);
  await description(page).fill("First version");
  await press(page, "Start timer");
  await expect(button(page, "Stop")).toBeEnabled();
  const keys: string[] = [];
  await page.route(timer(id), async (route) => {
    if (route.request().method() === "GET") return route.continue();
    keys.push(route.request().postDataJSON().requestKey);
    if (keys.length === 1) return route.abort();
    await route.continue();
  });
  await press(page, "Stop");
  await expect(button(page, "Retry timer change")).toBeEnabled();
  const replacement = await page.request.put(timer(id) + "/details", {
    headers,
    data: { revision, description: "Second version", taskId: null },
  });
  expect(replacement.ok()).toBe(true);
  await expect(bar(page)).toContainText("First version");
  if (restore) {
    await page.evaluate(() => window.dispatchEvent(new FocusEvent("focus")));
    await expect(bar(page)).toContainText("Second version");
    await expect(bar(page).getByRole("alert")).toContainText("Retry to check the result.");
  }
  await press(page, "Retry timer change");
  await expect(bar(page).getByRole("alert")).toHaveText(
    "The timer is still active. The details changed. Check them before you stop.",
  );
  await expect(bar(page)).toContainText("Second version");
  await expect(button(page, "Retry timer change")).toHaveCount(0);
  expect(keys).toHaveLength(1);
  await press(page, "Stop");
  await expect(bar(page)).toContainText("Timer stopped.");
  expect(keys).toHaveLength(2);
  expect(keys[1]).not.toBe(keys[0]);
  await page.unroute(timer(id));
}

test("the bar distinguishes equal names and follows a rename from another client", async ({
  page,
}) => {
  const { id, projectId } = await personal(page, E2E_USERS.timeRename);
  await page.goto(time(id));
  await project(page).selectOption(projectId);
  const label = await project(page).locator("option:checked").innerText();
  expect(label).toMatch(/^Atlas mobile · /);
  await press(page, "Start timer");
  await expect(button(page, "Stop")).toBeEnabled();
  await expect(bar(page).getByText(label, { exact: true })).toBeVisible();
  const path = "/api/v1/workspaces/" + id + "/projects/" + projectId;
  const rename = await page.request.patch(path, {
    headers,
    data: { revision: 0, name: "Atlas routes" },
  });
  expect(rename.ok()).toBe(true);
  // Check the timer response before the refreshed project list can replace the old label.
  let release!: () => void;
  const refresh = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/time?*", async (route) => {
    await refresh;
    await route.continue();
  });
  try {
    await press(page, "Reload timer");
    await expect(bar(page).getByText("Atlas routes", { exact: true })).toBeVisible();
  } finally {
    release();
  }
  await press(page, "Stop");
  await expect(project(page).locator("option", { hasText: "Atlas routes" })).toHaveCount(1);
  await expect(
    project(page).getByRole("option", { name: "Atlas mobile", exact: true }),
  ).toHaveCount(1);
});

for (const action of ["Save details", "Stop"])
  test(
    action + " refuses a different account's timer after the access check",
    async ({ page, browser }) => {
      const owner = E2E_USERS.teamPageOwner,
        member = E2E_USERS.teamPageMember;
      await deleteE2eUsers([owner.email, member.email]);
      await signUp(page, owner);
      const t = await team(browser);
      const path = timer(t.workspaceId);
      const ownerId = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
      try {
        for (const [tab, text] of [
          [page, "Owner notes"],
          [t.guest, "Member notes"],
        ] as const) {
          const response = await tab.request.patch(path, {
            headers,
            data: {
              action: "start",
              revision: 0,
              requestKey: randomUUID(),
              projectId: t.id,
              description: text,
            },
          });
          expect(response.status()).toBe(200);
          expect((await response.json()).data.revision).toBe(1);
        }
      } finally {
        await t.guest.close();
      }
      const second = await page.context().newPage();
      await second.goto("/app");
      await page.goto(time(t.workspaceId));
      await expect(button(page, "Edit details")).toBeEnabled();
      await expect(bar(page)).toContainText("Owner notes");
      if (action === "Save details") {
        await press(page, "Edit details");
        await description(page).fill("Owner draft");
      }
      let hold!: () => void, release!: () => void;
      const held = new Promise<void>((resolve) => (hold = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      await page.route(
        "/api/v1/me",
        async (route) => {
          const response = await route.fetch();
          expect((await response.json()).data.user.id).toBe(ownerId);
          hold();
          await gate;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      const writes: string[] = [];
      page.on("request", (r) => {
        if (r.url().includes(path) && r.method() !== "GET") writes.push(r.method());
      });
      const workspace = page.waitForResponse(t.api);
      const read = page.waitForResponse(path);
      try {
        await press(page, action);
        await Promise.all([held, workspace]);
        await second.getByRole("button", { name: "Sign out" }).click();
        await expect(second).toHaveURL("/sign-in");
        await signIn(second, member.email);
        await expect(second).toHaveURL("/app");
      } finally {
        release();
      }
      const response = await read;
      expect(response.status()).toBe(401);
      expect(response.request().headers()["x-expected-user-id"]).toBe(ownerId);
      await expect(bar(page)).toContainText("Member notes");
      expect(await page.content()).not.toMatch(/Owner draft|Owner notes/);
      await expect(bar(page).getByRole("checkbox")).toHaveCount(0);
      expect(writes).toEqual([]);
    },
  );
