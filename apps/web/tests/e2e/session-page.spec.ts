import { pressEnabled } from "./support/press-enabled";
import { checkDraftSignOut } from "./support/unsaved-sign-out";
import { menuItem } from "./support/frame";
import { goBackAndSignOut } from "./support/go-back-and-sign-out";
import { shortenPaste } from "./support/work-description";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import {
  archiveSurvey,
  changeInvoicedInterval,
  seedBranchAttachment,
  seedLegacySession,
  seedSessionPullRequest,
  seedWorkHistory,
  setE2eTimeZone,
} from "./support/test-db";

test.setTimeout(120000);
const headers = { origin: BASE_URL };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const link = (page: Page, name: string) =>
  page.getByRole("main").getByRole("link", { name, exact: true });
const description = (page: Page) => page.getByLabel("Description · Optional");
const canLeave = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));

async function inspect(page: Page, label: string) {
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expectNoHorizontalScroll(page);
      await page.screenshot({
        path: test.info().outputPath("session-" + label + "-" + width + "-" + colorScheme + ".png"),
        fullPage: true,
        animations: "disabled",
      });
      expect(await scanAccessibility(page)).toEqual([]);
    }
  }
}
async function personal(
  page: Page,
  user: "sessionPersonal" | "sessionEdit" | "sessionForward" | "sessionBack",
) {
  await signUp(page, E2E_USERS[user]);
  await setE2eTimeZone(E2E_USERS[user].email, "Europe/Sofia");
  const id = (await (await page.request.get("/api/v1/workspaces")).json()).data[0].id as string;
  const { projectId, taskId } = await seedWorkHistory(id, "personal");
  const base = "/api/v1/workspaces/" + id;
  const project = base + "/projects/" + projectId;
  const list = project + "/completed-timer-sessions";
  const sessionId = (await (await page.request.get(list)).json()).data[0].id as string;
  const api = list + "/" + sessionId;
  const path = project.replace("/api/v1", "/app");
  const read = async () => (await (await page.request.get(api)).json()).data;
  return {
    id,
    base,
    project,
    projectId,
    taskId,
    sessionId,
    api,
    path,
    read,
    url: path + "/sessions/" + sessionId,
  };
}

async function signOutInAnotherTab(page: Page) {
  const tab = await page.context().newPage();
  await tab.goto("/app");
  await (await menuItem(tab, "Sign out")).click();
  await expect(tab).toHaveURL("/sign-in");
  await tab.close();
}

async function openFromProjectTime(page: Page, user: "sessionForward" | "sessionBack") {
  const { path, url } = await personal(page, user);
  const time = path + "/time-entries";
  await page.goto(time);
  await page.getByRole("link", { name: /^Stopped / }).click();
  await expect(page).toHaveURL(url);
  await expect(button(page, "Edit details")).toBeEnabled();
  await expect(page.getByText("Night survey")).toBeVisible();
  return { time, url };
}

test("Forward from project Time requires sign-in after sign-out in another tab", async ({
  page,
}) => {
  const { time } = await openFromProjectTime(page, "sessionForward");
  await goBackAndSignOut(page, {
    check: () => expect(page).toHaveURL(time),
    signOut: () => signOutInAnotherTab(page),
  });
  await page.goForward();
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.locator("body")).not.toContainText("Night survey");
});

test("Canceling Back to project Time keeps the session and its draft", async ({ page }) => {
  const { url } = await openFromProjectTime(page, "sessionBack");
  await button(page, "Edit details").click();
  await description(page).fill("Keep this draft");
  const question = page.waitForEvent("dialog", { timeout: 5000 });
  await page.evaluate(() => history.back());
  const dialog = await question;
  await dialog.dismiss();
  expect(dialog.type()).toBe("beforeunload");
  await expect(page).toHaveURL(url);
  await expect(description(page)).toHaveValue("Keep this draft");
});

test("The Owner opens a filtered session with local times, billing and saved GitHub links", async ({
  page,
}) => {
  const { id, base, project, projectId, taskId, sessionId, path, url, read } = await personal(
    page,
    "sessionPersonal",
  );
  const { intervals } = await read();
  const client = await page.request.post(base + "/clients", {
    headers,
    data: { name: "Atlas Studio" },
  });
  expect(client.status()).toBe(201);
  const clientId = (await client.json()).data.id;
  expect(
    (await page.request.patch(project, { headers, data: { revision: 0, clientId } })).ok(),
  ).toBe(true);
  const invoice = await page.request.post(project + "/invoices", {
    headers,
    data: { clientId, entryIds: [intervals[0].entryId] },
  });
  expect(invoice.status()).toBe(201);
  await changeInvoicedInterval(intervals[0].entryId);
  await seedSessionPullRequest(sessionId, projectId, randomUUID(), 42, "sessionPersonal");
  await seedBranchAttachment(
    projectId,
    { sessionId },
    "feature/maps",
    "a".repeat(40),
    "sessionPersonal",
  );
  const time = "/app/workspaces/" + id + "/time";
  const filters = "?from=2024-03-31&to=2024-03-31&projectId=" + projectId;
  await page.goto(time + filters);
  const title = page.getByRole("article").getByRole("link", { name: "Review the map" });
  await expect(title).toHaveAttribute("href", url + filters);
  await title.press("Enter");
  await expect(button(page, "Edit details")).toBeEnabled();
  const current = page
    .getByRole("navigation", { name: "Workspace navigation" })
    .locator("[aria-current]");
  await expect(current).toHaveText("Time tracking");
  await expect(current).toHaveAttribute("aria-current", "location");
  await expect(page.locator(".page-head").getByText("Work session", { exact: true })).toBeVisible();
  await expect(link(page, "Back to Time tracking")).toHaveAttribute("href", time + filters);
  await expect(link(page, "Atlas mobile")).toHaveAttribute("href", path);
  await expect(link(page, "Review the map")).toHaveAttribute("href", path + "/tasks/" + taskId);
  await expect(page.getByText("Night survey")).toBeVisible();
  const rows = page.getByRole("list", { name: "Intervals and pauses" }).getByRole("listitem");
  await expect(rows).toHaveText([
    /^Work.*EUR 60.00/,
    /^Pause2 h/,
    /^Work.*USD 60.00/,
    /^Pause15 min/,
    /^Work.*Non-billable/,
  ]);
  await expect(rows.first()).toContainText("2024-03-30 23:30:00 UTC+02:00");
  await expect(rows.nth(2)).toContainText("2024-03-31 02:30:00 UTC+02:00");
  await expect(rows.nth(2)).toContainText("2024-03-31 04:30:00 UTC+03:00");
  await expect(page.getByText("2 h 15 min", { exact: true })).toHaveCount(2);
  await expect(link(page, "Draft invoice · Changed")).toHaveAttribute(
    "href",
    path + "/invoices/" + (await invoice.json()).data.id,
  );
  await expect(link(page, "Correct")).toHaveCount(3);
  for (const [index, interval] of intervals.entries())
    await expect(link(page, "Correct").nth(index)).toHaveAttribute(
      "href",
      path + "/time-entries/" + interval.entryId,
    );
  await expect(page.getByText(/Synthetic\/Repo #42/)).toBeVisible();
  await expect(page.getByText(/feature\/maps/)).toBeVisible();
  await expect(button(page, "Remove pull request")).toBeVisible();
  await inspect(page, "billing");
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const name of [
    "Back to Time tracking",
    "Review the map",
    "Draft invoice · Changed",
    "Correct",
    "Link work on GitHub page",
  ]) {
    const destination = link(page, name).first();
    const href = await destination.getAttribute("href");
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().isNavigationRequest() && r.url() === BASE_URL + href),
      destination.click(),
    ]);
    expect(response.ok()).toBe(true);
    await page.goBack();
    await expect(button(page, "Edit details")).toBeEnabled();
  }
  const refreshed = page.waitForResponse(
    (r) => r.request().isNavigationRequest() && r.url() === page.url(),
  );
  const hidden = await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    return document.body.getClientRects().length === 0;
  });
  expect(hidden).toBe(true);
  await refreshed;
  await expect(button(page, "Edit details")).toBeEnabled();
  await page.goto(path + "/time-entries");
  await expect(page.getByRole("link", { name: /^Stopped / })).toHaveAttribute("href", url);
  const legacy = await seedLegacySession(id, projectId);
  await page.goto(path + "/sessions/" + legacy);
  await expect(link(page, "Back to Time tracking")).toHaveAttribute("href", time);
  await expect(page.getByText("No recorded intervals")).toBeVisible();
  await expect(page.getByText(/Timer stopped/)).toContainText("2024-03-30 14:00:00 UTC+02:00");
  await expect(page.getByRole("main")).not.toContainText(/0 s\b|Pauses|Correct/);
  await archiveSurvey(projectId, "Review the map");
  await page.goto(url);
  await expect(page.getByText("Review the map (archived)")).toBeVisible();
  await expect(button(page, "Edit details")).toBeEnabled();
  expect(
    (await page.request.patch(project, { headers, data: { revision: 1, archive: true } })).ok(),
  ).toBe(true);
  await page.reload();
  await expect(page.getByText("This project is archived. Sessions are read-only.")).toBeVisible();
  await expect(button(page, "Edit details")).toHaveCount(0);
  await expect(button(page, "Remove pull request")).toHaveCount(0);
  await expect(link(page, "Correct")).toHaveCount(0);
  await expect(link(page, "Draft invoice · Changed")).toBeVisible();
  await link(page, "Atlas mobile").click();
  await expect(page).toHaveURL(path);
  await expect(current).toHaveText("Projects");
  await expect(page.locator(".page-head").getByText("Projects", { exact: true })).toBeVisible();
  await signOutInAnotherTab(page);
  await page.goBack();
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.locator("body")).not.toContainText("Night survey");
});

test("Edit sends changes only, keeps a stale draft and never repeats an uncertain save", async ({
  page,
}) => {
  const { api, url, taskId, read } = await personal(page, "sessionEdit");
  await expectPageCsp(page, await page.goto(url));
  const edit = button(page, "Edit details"),
    save = button(page, "Save details"),
    input = description(page);
  const requests: unknown[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().endsWith(api)) requests.push(r.postDataJSON());
  });
  const dialogs: string[] = [];
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.dismiss();
  });
  await pressEnabled(edit);
  await expect(input).toBeFocused();
  expect(await canLeave(page)).toBe(true);
  await expect(input).toHaveCSS("transition-duration", "0s");
  await expect(page.getByText("The Team Owner can read this.")).toHaveCount(0);
  await expect(save).toBeDisabled();
  await input.fill("Discard this text");
  await link(page, "Atlas mobile").click();
  expect(dialogs).toEqual(["beforeunload"]);
  await expect(input).toHaveValue("Discard this text");
  await input.fill("Night survey");
  expect(await canLeave(page)).toBe(true);
  await input.fill("Discard this text");
  await button(page, "Remove task").press("Enter");
  await button(page, "Select task").press("Enter");
  const search = page.getByRole("searchbox", { name: "Search timer tasks" });
  await search.fill("map");
  await expect(button(page, "Review the map")).toBeVisible();
  await search.press("Enter");
  await expect(search).toBeFocused();
  await button(page, "Review the map").press("Enter");
  await expect(button(page, "Remove task")).toBeVisible();
  expect(requests).toEqual([]);
  await button(page, "Cancel").press("Enter");
  await expect(edit).toBeFocused();
  expect(await canLeave(page)).toBe(true);
  await pressEnabled(edit);
  await expect(input).toHaveValue("Night survey");
  await button(page, "Remove task").press("Enter");
  expect(await canLeave(page)).toBe(false);
  const savedOnce = await shortenPaste(page, input, save, api, "");
  await save.press("Enter");
  await expect(page.getByText("Session details saved.")).toBeFocused();
  expect(await canLeave(page)).toBe(true);
  await expect(page.getByText("No description", { exact: true })).toBeVisible();
  await expect(page.getByText("No task", { exact: true })).toBeVisible();
  savedOnce("PATCH");
  expect(requests).toEqual([{ revision: 0, taskId: null, description: null }]);
  await edit.click();
  await button(page, "Select task").press("Enter");
  await button(page, "Review the map").press("Enter");
  await save.click();
  await expect(link(page, "Review the map")).toBeVisible();
  expect(requests[1]).toEqual({ revision: 1, taskId });
  await edit.click();
  await input.fill("Keep these notes");
  expect(
    (
      await page.request.patch(api, { headers, data: { revision: 2, description: "Newer notes" } })
    ).ok(),
  ).toBe(true);
  await save.click();
  const stale = page.getByText(/The server reported a conflict/);
  await expect(stale).toBeFocused();
  await expect(page.getByText("Newer notes", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("Keep these notes");
  expect(await canLeave(page)).toBe(false);
  await expect(save).toHaveCount(0);
  const reload = button(page, "Reload session");
  await expect(input).toHaveAttribute("readonly", "");
  await input.focus();
  await expect(input).toBeFocused();
  await page.keyboard.press("Control+a");
  expect(
    await input.evaluate((field: HTMLInputElement) =>
      field.value.slice(field.selectionStart!, field.selectionEnd!),
    ),
  ).toBe("Keep these notes");
  await page.keyboard.press("Tab");
  await expect(reload).toBeFocused();
  await reload.press("Enter");
  await edit.click();
  await expect(input).toHaveValue("Newer notes");
  const long = "O".repeat(200);
  await input.fill(long);
  await page.route(
    "**" + api,
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await save.click();
  await expect(page.getByText(/We could not confirm the change/)).toBeFocused();
  await checkDraftSignOut(page);
  await expect(page.getByRole("main")).not.toContainText(/details saved|cannot make/);
  await expect(input).toHaveValue(long);
  expect(await canLeave(page)).toBe(false);
  await expect(input).toHaveAttribute("readonly", "");
  await expect(save).toHaveCount(0);
  expect(requests.slice(2)).toEqual([
    { revision: 2, description: "Keep these notes" },
    { revision: 3, description: long },
  ]);
  const message = page.getByRole("dialog").getByLabel("Message");
  await (await menuItem(page, "Send feedback")).click();
  await message.fill("Keep during session reload");
  await page.keyboard.press("Escape");
  await checkDraftSignOut(page);
  await link(page, "Atlas mobile").click();
  await expect.poll(() => dialogs).toEqual(["beforeunload", "beforeunload"]);
  await (await menuItem(page, "Send feedback")).click();
  await expect(message).toHaveValue("Keep during session reload");
  await message.clear();
  expect(await canLeave(page)).toBe(false);
  await message.fill("Reload with feedback");
  await page.keyboard.press("Escape");
  await reload.click();
  await expect(page.getByText(long)).toBeVisible();
  expect(await read()).toMatchObject({ revision: 4, description: long });
  await page.setViewportSize({ width: 360, height: 800 });
  await expectNoHorizontalScroll(page);
  await edit.click();
  await input.fill("Signed out");
  await page.context().clearCookies();
  await save.click();
  await expect(page).toHaveURL(/\/sign-in/);
  expect(dialogs).toEqual(["beforeunload", "beforeunload"]);
});

test("Only the recorder edits Team work. Billing stays with the Owner", async ({
  page,
  browser,
}) => {
  const ownerContext = await browser.newContext({ baseURL: BASE_URL });
  const owner = await ownerContext.newPage(),
    peer = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(page, E2E_USERS.sessionRecorder);
    await signUp(peer, E2E_USERS.sessionPeer);
    await signUp(owner, E2E_USERS.sessionOwner);
    const created = await owner.request.post("/api/v1/workspaces", {
      headers,
      data: { name: "Atlas Studio", creationKey: randomUUID() },
    });
    expect(created.status()).toBe(201);
    const id = (await created.json()).data.id;
    await seedWorkHistory(id, "sessionTeam");
    const time = "/app/workspaces/" + id + "/time";
    await owner.goto(time);
    await link(owner, "Owner design review").click();
    await expect(button(owner, "Edit details")).toBeEnabled();
    await expect(owner.getByText("Missing rate", { exact: true })).toBeVisible();
    await expect(link(owner, "Correct")).toBeVisible();
    await owner.goto(time);
    await link(owner, "Update search results").click();
    await expect(
      owner.getByText(
        "Recorded by another member. Only that person can change the task or description.",
      ),
    ).toBeVisible();
    await expect(button(owner, "Edit details")).toHaveCount(0);
    await expect(owner.getByRole("main")).not.toContainText(E2E_USERS.sessionRecorder.name);
    await expect(owner.getByText("EUR 30.00")).toBeVisible();
    await expect(link(owner, "Correct")).toBeVisible();
    await inspect(owner, "read");
    const url = new URL(owner.url()).pathname;
    await link(owner, "Atlas mobile").click();
    await expect(owner).toHaveURL(url.split("/sessions/")[0]!);
    // Finish the initial project access check before changing the role in the other tab.
    await expect(owner.getByText("Current hourly rate", { exact: true })).toBeVisible();
    const members = "/api/v1/workspaces/" + id + "/members";
    const roster = (await (await owner.request.get(members)).json()).data;
    await peer.goto(url);
    await expect(peer.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(peer.locator("body")).not.toContainText("Update search results");
    const successor = roster.find(
      (item: { name: string }) => item.name === E2E_USERS.sessionPeer.name,
    );
    const tab = await ownerContext.newPage();
    await tab.goto("/app");
    const transfer = await tab.request.patch(members, {
      headers,
      data: { userId: successor.userId, membershipVersion: successor.membershipVersion },
    });
    expect(transfer.ok()).toBe(true);
    await tab.close();
    await owner.goBack();
    await expect(owner.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(owner.locator("body")).not.toContainText(
      /Update search results|Check search filters|EUR 30.00/,
    );
    await page.goto(time);
    const requests: string[] = [];
    page.on("request", (r) => requests.push(r.url() + (r.postData() ?? "")));
    const navigation = page.waitForResponse((r) => new URL(r.url()).pathname === url);
    await link(page, "Update search results").press("Enter");
    const privateData =
      /entryId|time-entries|billable|amounts|hasMissingRate|rateAmount|invoice|EUR\b|Owner design review|Second release plan/i;
    expect(await (await navigation).text()).not.toMatch(privateData);
    const response = await page.goto(url);
    await expectPageCsp(page, response);
    expect(await response!.text()).not.toMatch(privateData);
    await expect(link(page, "Correct")).toHaveCount(0);
    await expect(button(page, "Edit details")).toBeEnabled();
    await pressEnabled(button(page, "Edit details"));
    await expect(description(page)).toHaveAccessibleDescription(/The Team Owner can read this\./);
    await description(page).fill("Check search filters");
    await inspect(page, "edit");
    await button(page, "Save details").press("Enter");
    await expect(page.getByText("Check search filters", { exact: true })).toBeVisible();
    expect(requests.join(" ")).not.toMatch(privateData);
    await button(page, "Edit details").click();
    await description(page).fill("Private draft");
    expect(await canLeave(page)).toBe(false);
    const dialogs: string[] = [];
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.type());
      await dialog.accept();
    });
    const { userId, membershipVersion } = roster.find(
      (item: { name: string }) => item.name === E2E_USERS.sessionRecorder.name,
    );
    expect(
      (await peer.request.delete(members, { headers, data: { userId, membershipVersion } })).ok(),
    ).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("Check search filters");
    await expect(button(page, "Save details")).toHaveCount(0);
    expect(dialogs).toEqual([]);
  } finally {
    await ownerContext.close();
    await peer.close();
  }
});
