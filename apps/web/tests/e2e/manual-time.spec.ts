import { pressEnabled } from "./support/press-enabled";
import { menuItem } from "./support/frame";
import { goBackAndSignOut } from "./support/go-back-and-sign-out";
import { shortenPaste } from "./support/work-description";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import {
  ageGitHubE2eTimer,
  archiveSurvey,
  seedTaskPages,
  seedWorkHistory,
  setE2eTimeZone,
} from "./support/test-db";

test.setTimeout(120000);
const headers = { origin: BASE_URL };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const press = (page: Page, name: string) => pressEnabled(button(page, name));
const description = (page: Page) => page.getByLabel("Description · Optional");
const start = (page: Page) => page.getByLabel("Start", { exact: true });
const end = (page: Page) => page.getByLabel("End", { exact: true });
const alert = (page: Page) => page.getByRole("main").getByRole("alert");
const create = "Create time entry";
const save = "Save correction";
const title = "Review the map";
const time = (id: string) => "/app/workspaces/" + id + "/time";
const canLeave = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));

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

async function personal(page: Page, user: { name: string; email: string }, zone = "UTC") {
  await signUp(page, user);
  await setE2eTimeZone(user.email, zone);
  return (await (await page.request.get("/api/v1/workspaces")).json()).data[0].id as string;
}
async function waitForTimeForm(page: Page) {
  // The server sends enabled fields. React installs a value accessor on Start during hydration.
  await expect
    .poll(() => start(page).evaluate((input) => Object.hasOwn(input, "value")))
    .toBe(true);
}
async function fill(page: Page) {
  await waitForTimeForm(page);
  await start(page).fill("2024-01-05 23:59:58");
  await end(page).fill("2024-01-06 00:01");
  await description(page).fill("Prepare the schedule");
}
async function cancelLeave(page: Page, link: string) {
  const prompt = page.waitForEvent("dialog", { timeout: 5000 });
  const click = page.getByRole("main").getByRole("link", { name: link, exact: true }).click();
  const dialog = await prompt;
  await dialog.dismiss();
  expect(dialog.type()).toBe("beforeunload");
  await click;
}

test("An Owner keeps filters, changes project, saves across midnight and corrects only changed details", async ({
  page,
}) => {
  const id = await personal(page, E2E_USERS.manualPersonal, "Europe/Sofia");
  await page.goto(time(id));
  await page.getByRole("link", { name: "Add time" }).press("Enter");
  await expect(page.getByText(/need an active project/)).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "Projects" })).toHaveAttribute(
    "href",
    "/app/workspaces/" + id + "/projects",
  );
  await expect(button(page, create)).toHaveCount(0);
  const { projectId, taskId } = await seedWorkHistory(id, "personal");
  const base = "/api/v1/workspaces/" + id + "/projects";
  const project = base + "/" + projectId;
  const other = await page.request.post(base, {
    headers,
    data: { name: "Garden", creationKey: randomUUID() },
  });
  expect(other.status()).toBe(201);
  const filters = "?period=month&projectId=" + projectId + "&taskId=" + taskId + "&billing=missing";
  await page.goto(time(id) + filters);
  const add = page.getByRole("link", { name: "Add time" });
  await expect(add).toHaveAttribute("href", time(id) + "/new" + filters);
  await add.press("Enter");
  await expect(page.locator(".page-head").getByText("Add time")).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to Time tracking" })).toHaveAttribute(
    "href",
    time(id) + filters,
  );
  const projectButton = page.getByRole("button", { name: /^Atlas mobile/ });
  const name = await projectButton.innerText();
  await fill(page);
  await press(page, "Select task");
  const taskSearch = page.getByLabel("Search timer tasks");
  await taskSearch.fill("Review");
  await taskSearch.press("Enter");
  await press(page, title);
  await cancelLeave(page, "Back to Time tracking");
  await projectButton.press("Enter");
  const search = page.getByLabel("Search projects");
  await expect(button(page, "Release notes")).toHaveCount(0);
  await search.fill("gard");
  await search.press("Enter");
  await expect(page.getByRole("button", { name: /^Atlas mobile/ })).toHaveCount(1);
  await press(page, "Garden");
  await expect(button(page, "Select task")).toBeVisible();
  await expect(description(page)).toHaveValue("Prepare the schedule");
  await expect(start(page)).toHaveValue("2024-01-05 23:59:58");
  await expect(end(page)).toHaveValue("2024-01-06 00:01");
  await press(page, "Garden");
  await press(page, name);
  await press(page, "Select task");
  await press(page, title);
  await page.getByLabel("Billable", { exact: true }).check();
  await inspect(page, "new");
  const createdOnce = await shortenPaste(
    page,
    description(page),
    button(page, create),
    project + "/time-entries",
    "Prepare the schedule",
  );
  const post = page.waitForResponse(project + "/time-entries");
  await press(page, create);
  const response = await post;
  createdOnce("POST");
  expect(response.status()).toBe(201);
  const { data } = await response.json();
  expect(data).toMatchObject({
    description: "Prepare the schedule",
    taskId,
    durationSeconds: 62,
    billable: true,
  });
  const notice = page.getByRole("status").filter({ hasText: "Time entry saved." });
  await expect(notice).toBeFocused();
  await expect(notice).toContainText("1 min 2 s");
  await expect(start(page)).toHaveValue("");
  await expect(end(page)).toHaveValue("");
  await expect(description(page)).toHaveValue("");
  await expect(page.getByLabel("Billable", { exact: true })).not.toBeChecked();
  await expect(button(page, name)).toBeVisible();
  await expect(button(page, "Select task")).toBeVisible();
  expect(await canLeave(page)).toBe(true);
  await start(page).focus();
  await expect(start(page)).toBeFocused();
  await archiveSurvey(projectId, title);
  await notice.getByRole("link").press("Enter");
  const api = project + "/time-entries/" + data.id;
  await expect(page).toHaveURL(api.replace("/api/v1", "/app"));
  await expect(page.getByRole("link", { name: title })).toHaveAttribute(
    "href",
    project.replace("/api/v1", "/app") + "/tasks/" + taskId,
  );
  await expect(page.getByText("(archived)", { exact: false })).toBeVisible();
  await waitForTimeForm(page);
  const correctedOnce = await shortenPaste(
    page,
    description(page),
    button(page, save),
    api,
    "Prepare the revised schedule",
  );
  await cancelLeave(page, "Back to Time entries");
  await expect(description(page)).toHaveValue("Prepare the revised schedule");
  await inspect(page, "correction");
  const patch = page.waitForResponse(api);
  await press(page, save);
  const interval = { startsAt: data.startsAt, endsAt: data.endsAt };
  expect((await patch).request().postDataJSON()).toEqual({
    ...interval,
    revision: 0,
    description: "Prepare the revised schedule",
  });
  await expect(page.getByText("Prepare the revised schedule", { exact: true })).toBeVisible();
  correctedOnce("PATCH");
  await press(page, "Remove task");
  await description(page).fill("");
  const clear = page.waitForResponse(api);
  await press(page, save);
  expect((await clear).request().postDataJSON()).toEqual({
    ...interval,
    revision: 1,
    description: null,
    taskId: null,
  });
  await expect(page.getByText("No task", { exact: true })).toBeVisible();
  await expect(page.getByText("No description", { exact: true })).toBeVisible();
});

test("The project form repeats a lost creation exactly once and keeps a stale draft", async ({
  page,
}) => {
  const id = await personal(page, E2E_USERS.manualRetry);
  const { projectId, taskId } = await seedWorkHistory(id, "timer");
  const path = "/app/workspaces/" + id + "/projects/" + projectId + "/time-entries";
  const api = path.replace("/app", "/api/v1");
  await page.goto(path);
  await fill(page);
  await press(page, "Select task");
  await press(page, title);
  await cancelLeave(page, "Overview");
  const writes: string[] = [];
  await page.route(api, async (route) => {
    writes.push(route.request().postData()!);
    if (writes.length > 1) return route.continue();
    expect((await route.fetch()).status()).toBe(201);
    await route.abort();
  });
  await press(page, create);
  await expect(alert(page)).toContainText("Retry to check");
  await expect(description(page)).toBeDisabled();
  await expect(button(page, "Remove task")).toBeDisabled();
  await press(page, create);
  await expect(alert(page)).toContainText("may already be saved");
  expect(writes).toEqual([writes[0], writes[0]]);
  expect(JSON.parse(writes[0]!)).toMatchObject({
    taskId,
    description: "Prepare the schedule",
    creationKey: expect.any(String),
  });
  const { data } = await (await page.request.get(api)).json();
  expect(data).toHaveLength(1);
  await press(page, "Reload time entries");
  await page.getByRole("list", { name: "Time entries" }).getByRole("link").click();
  await waitForTimeForm(page);
  const entry = data[0];
  const change = await page.request.patch(api + "/" + entry.id, {
    headers,
    data: {
      revision: 0,
      startsAt: entry.startsAt,
      endsAt: entry.endsAt,
      description: "Saved elsewhere",
    },
  });
  expect(change.ok()).toBe(true);
  const draft = "a".repeat(200);
  await description(page).fill(draft);
  await press(page, save);
  await expect(alert(page)).toBeFocused();
  await expect(description(page)).toHaveValue(draft);
  expect(await canLeave(page)).toBe(false);
  await press(page, "Reload time entry");
  await expect(description(page)).toHaveValue("Saved elsewhere");
  await waitForTimeForm(page);
  await description(page).fill("New correction");
  await page.route(
    api + "/" + entry.id,
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true);
      await route.abort();
    },
    { times: 1 },
  );
  await press(page, save);
  await expect(alert(page)).toContainText("did not confirm the correction");
  await expect(description(page)).toHaveValue("New correction");
  await expect(button(page, save)).toBeDisabled();
  await press(page, "Reload time entry");
  await expect(page.getByText("New correction", { exact: true })).toBeVisible();
});

test("A session interval keeps its session details when correction changes an invoiced entry", async ({
  page,
}) => {
  const id = await personal(page, E2E_USERS.manualSession);
  const { projectId } = await seedWorkHistory(id, "personal");
  const base = "/api/v1/workspaces/" + id;
  const project = base + "/projects/" + projectId;
  const sessions = project + "/completed-timer-sessions";
  const sessionId = (await (await page.request.get(sessions)).json()).data[0].id;
  const { intervals } = (await (await page.request.get(sessions + "/" + sessionId)).json()).data;
  const entryId = intervals[0].entryId;
  const client = await page.request.post(base + "/clients", {
    headers,
    data: { name: "Atlas Studio" },
  });
  const clientId = (await client.json()).data.id;
  expect(
    (await page.request.patch(project, { headers, data: { revision: 0, clientId } })).ok(),
  ).toBe(true);
  const invoice = await page.request.post(project + "/invoices", {
    headers,
    data: { clientId, entryIds: [entryId] },
  });
  expect(invoice.status()).toBe(201);
  const api = project + "/time-entries/" + entryId;
  const { startsAt, endsAt } = (await (await page.request.get(api)).json()).data;
  await expectPageCsp(page, await page.goto(api.replace("/api/v1", "/app")));
  await expect(page.getByText(/Task and description belong to the work session/)).toBeVisible();
  await expect(button(page, "Select task")).toHaveCount(0);
  await expect(description(page)).toHaveCount(0);
  const link = page.getByRole("link", { name: "Open work session" });
  await expect(link).toHaveAttribute(
    "href",
    project.replace("/api/v1", "/app") + "/sessions/" + sessionId,
  );
  await expect(page.getByRole("link", { name: "Draft invoice", exact: true })).toBeVisible();
  await inspect(page, "session-entry");
  await waitForTimeForm(page);
  await page.getByLabel("Billable", { exact: true }).uncheck();
  const patch = page.waitForResponse(api);
  await press(page, save);
  expect((await patch).request().postDataJSON()).toEqual({
    startsAt,
    endsAt,
    revision: 0,
    billable: false,
  });
  await expect(page.getByRole("link", { name: "Draft invoice · Changed" })).toBeVisible();
  await link.press("Enter");
  await expect(button(page, "Edit details")).toBeVisible();
});

test("Time errors keep the draft, including a task or project archived during the edit", async ({
  page,
}) => {
  const id = await personal(page, E2E_USERS.manualErrors);
  const { projectId } = await seedWorkHistory(id, "manual");
  const path = time(id) + "/new?projectId=" + projectId;
  await page.goto(path);
  await waitForTimeForm(page);
  const draft = "A".repeat(200);
  await description(page).fill(draft);
  async function invalid(from: string, to: string, reason: string) {
    await start(page).fill(from);
    await end(page).fill(to);
    await press(page, create);
    await expect(alert(page)).toContainText(reason);
    await expect(description(page)).toHaveValue(draft);
  }
  await invalid("2024-03-30 21:30", "2024-03-30 22:00", "overlaps another time entry");
  await invalid("2099-01-01 01:00", "2099-01-01 02:00", "End cannot be in the future");
  const base = "/api/v1/workspaces/" + id;
  const timer = base + "/timer";
  expect(
    (
      await page.request.patch(timer, {
        headers,
        data: { action: "start", revision: 2, requestKey: randomUUID(), projectId },
      })
    ).ok(),
  ).toBe(true);
  await ageGitHubE2eTimer(projectId, "manualErrors");
  const now = Date.parse((await (await page.request.get(timer)).json()).data.serverNow);
  const local = (offset: number) =>
    new Date(now - offset).toISOString().slice(0, 19).replace("T", " ");
  await invalid(local(5000), local(2000), "unfinished timer");
  expect(
    (
      await page.request.patch(timer, {
        headers,
        data: { action: "stop", revision: 3, requestKey: randomUUID(), billable: false },
      })
    ).ok(),
  ).toBe(true);
  await press(page, "Select task");
  await press(page, title);
  await archiveSurvey(projectId, title);
  await invalid("2024-01-01 01:00", "2024-01-01 02:00", "This task is archived");
  await press(page, "Remove task");
  await description(page).fill(draft + "x");
  await press(page, create);
  await expect(alert(page)).toContainText("up to 200 characters");
  await expect(description(page)).toHaveValue(draft + "x");
  await description(page).fill(draft);
  expect(
    (
      await page.request.patch(base + "/projects/" + projectId, {
        headers,
        data: { revision: 0, archive: true },
      })
    ).ok(),
  ).toBe(true);
  await press(page, create);
  await expect(button(page, create)).toBeDisabled();
  await expect(alert(page)).toBeFocused();
  await expect(description(page)).toHaveValue(draft);
  await setE2eTimeZone(E2E_USERS.manualErrors.email, "Invalid/Zone");
  await press(page, "Reload Add time");
  await expect(page.getByText(/Your time zone is unavailable/)).toBeVisible();
  await expect(button(page, create)).toHaveCount(0);
});

test("Only the current Team Owner can add time or read the manual entry", async ({
  page,
  browser,
}) => {
  const peer = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(peer, E2E_USERS.manualMember);
    await signUp(page, E2E_USERS.manualOwner);
    const { id: projectId, workspaceId: id } = await seedTaskPages("manualMember");
    const path = time(id) + "/new";
    await page.goto(time(id));
    await page.getByRole("link", { name: "Add time" }).click();
    await expect(button(page, "Atlas mobile")).toBeVisible();
    await expect(page.getByText("The Team Owner can read this.")).toHaveCount(0);
    await fill(page);
    await press(page, "Select task");
    await press(page, "Publish beta notes");
    await page.route(
      "/api/v1/workspaces/" + id + "/projects/" + projectId + "/time-entries",
      async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        json.data.durationSeconds = 73;
        await route.fulfill({ response, json });
      },
    );
    await press(page, create);
    const list = "/app/workspaces/" + id + "/projects/" + projectId + "/time-entries";
    const saved = page.getByRole("link", { name: /View time entry/ });
    await expect(saved).toContainText("1 min 13 s");
    const entry = await saved.getAttribute("href");
    expect(entry).toContain(list + "/");
    await description(page).press("a");
    await expect(page.getByText("Time entry saved.", { exact: false })).toHaveCount(0);
    await expect(saved).toHaveCount(0);
    await expect(description(page)).toBeFocused();
    await description(page).press("Backspace");
    await expect(saved).toHaveCount(0);
    async function denied(visitor: Page) {
      await visitor.goto(time(id));
      await expect(visitor.getByRole("link", { name: "Add time" })).toHaveCount(0);
      for (const url of [path, list, entry!]) {
        const response = await visitor.goto(url);
        await expect(visitor.getByRole("heading", { name: "Page not found" })).toBeVisible();
        expect(await response!.text()).not.toMatch(
          /Prepare the schedule|Create time entry|Save correction/,
        );
      }
    }
    await denied(peer);
    const members = "/api/v1/workspaces/" + id + "/members";
    async function member(actor: Page, name: string) {
      const roster = (await (await actor.request.get(members)).json()).data;
      const { userId, membershipVersion } = roster.find(
        (item: { name: string }) => item.name === name,
      );
      return { headers, data: { userId, membershipVersion } };
    }
    await description(page).fill("Private draft");
    expect(
      (await page.request.patch(members, await member(page, E2E_USERS.manualMember.name))).ok(),
    ).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(button(page, create)).toHaveCount(0);
    expect(
      (await peer.request.delete(members, await member(peer, E2E_USERS.manualOwner.name))).ok(),
    ).toBe(true);
    await denied(page);
  } finally {
    await peer.close();
  }
});

test("Forward after sign-out checks access to Add time again", async ({ page }) => {
  const id = await personal(page, E2E_USERS.manualHistory);
  await seedWorkHistory(id, "timer");
  await page.goto(time(id));
  await page.getByRole("link", { name: "Add time" }).click();
  await expect(button(page, "Select project")).toBeVisible();
  await expect(button(page, "Select task")).toBeDisabled();
  await waitForTimeForm(page);
  await start(page).fill("2024-01-01 01:00");
  await end(page).fill("2024-01-01 02:00");
  await press(page, create);
  await expect(alert(page)).toHaveText("Select an active project.");
  await start(page).clear();
  await end(page).clear();
  expect(await canLeave(page)).toBe(true);
  await goBackAndSignOut(page, {
    check: () => expect(page).toHaveURL(time(id)),
    signOut: async () => {
      const tab = await page.context().newPage();
      await tab.goto("/app");
      await (await menuItem(tab, "Sign out")).click();
      await expect(tab).toHaveURL("/sign-in");
      await tab.close();
    },
  });
  await page.goForward();
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(button(page, create)).toHaveCount(0);
});
