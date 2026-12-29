import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { archiveSurvey, seedTaskPages, seedWorkHistory } from "./support/test-db";
import { scanAccessibility } from "./support/scan-accessibility";

const headers = { origin: BASE_URL };
const bar = (page: Page) => page.getByRole("region", { name: "Your timer" });
const button = (page: Page, name: string) => bar(page).getByRole("button", { name, exact: true });
const press = (page: Page, name: string) => button(page, name).press("Enter");
const project = (page: Page) => bar(page).getByRole("combobox");
const description = (page: Page) => bar(page).getByRole("textbox", { name: /Description/ });
const time = (id: string) => "/app/workspaces/" + id + "/time";
const timer = (id: string) => "/api/v1/workspaces/" + id + "/timer";
async function personal(
  page: Page,
  user: typeof E2E_USERS.timePersonal | typeof E2E_USERS.timeChanges,
) {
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
  const details = name === "Save details";
  const path = timer(id) + (details ? "/details" : "");
  const writes: string[] = [];
  await page.route(path, async (route) => {
    if (route.request().method() === "GET") return route.continue();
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
    await press(owner, "Stop");
    await expect(bar(owner)).toContainText(
      "No new session appears for the selected period and filters.",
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
  await press(page, "Start timer");
  await expect(button(page, "Pause")).toBeEnabled();
  await press(page, "Edit details");
  await description(page).fill("🐬".repeat(201));
  await press(page, "Save details");
  await expect(bar(page).getByRole("alert")).toContainText("200 characters");
  await description(page).fill("  " + "🐬".repeat(200) + "  ");
  await press(page, "Save details");
  await expect(bar(page)).toContainText("Details saved.");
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
  await expect(page.getByText("Timer stopped.", { exact: false })).toBeFocused();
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
  await tab.context().clearCookies();
  await press(tab, "Reload timer");
  await expect(tab).toHaveURL(/sign-in/);
  await expect(bar(tab)).toHaveCount(0);
});
