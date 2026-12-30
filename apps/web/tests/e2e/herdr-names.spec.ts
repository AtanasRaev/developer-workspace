import { randomUUID } from "node:crypto";
import type { Page, Locator, TestInfo, APIRequestContext } from "@playwright/test";
import { herdrBaseline } from "../fixtures/herdr-monitoring";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";

const headers = { origin: BASE_URL };
const button = (page: Page | Locator, name: string) =>
  page.getByRole("button", { name, exact: true });
const field = (page: Page) => page.getByLabel("Name", { exact: true });
const row = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true }).locator("../..");
const confirm = (page: Page, n: number) => button(page, "Confirm selected (" + n + ")");
const box = (page: Page, name: string) =>
  page.getByRole("checkbox", { name: new RegExp("^" + name + " ") });
const profiles = "/herdr-profiles";
const assignments = profiles + "/assignments";

async function setup(page: Page, user: { name: string; email: string }) {
  await signUp(page, user);
  const live = (await page
    .locator("main")
    .getByRole("link", { name: "AI agents" })
    .getAttribute("href"))!;
  const api = live.replace("/app/", "/api/v1/").replace("/herdr-monitoring", "");
  async function post(url: string, data: object) {
    const res = await page.request.post(api + url, { headers, data });
    expect(res.status(), url).toBe(url === assignments ? 200 : 201);
    return (await res.json()).data;
  }
  return { api, post, live, path: live + "/names" };
}

async function seed(
  page: Page,
  request: APIRequestContext,
  user: { name: string; email: string },
  labels: string[],
) {
  const fixture = await setup(page, user);
  const { post } = fixture;
  const device = await post("/herdr-devices", { name: "North station", enroll: true });
  async function start(endedSessionIds?: string[]) {
    const data = herdrBaseline(
      labels.map(() => randomUUID()),
      new Date().toISOString(),
    );
    data.durableSessions = true;
    if (endedSessionIds) data.endedSessionIds = endedSessionIds;
    data.observations.forEach((item, i) => {
      item.slotId = i.toString(16).padStart(64, "0");
      if (endedSessionIds && i === 0) item.agentType = "claude";
    });
    const res = await request.post("/api/v1/herdr/intake", {
      headers: { authorization: "Bearer " + device.credential },
      data,
    });
    expect(res.status()).toBe(204);
    return data.observations.map(({ agentSessionId }) => ({
      agentSessionId,
      deviceId: device.id,
      firstStreamId: data.streamId,
      assignmentRevision: 0,
    }));
  }
  const old = await start();
  const ids = new Map<string, string>();
  for (const [i, name] of labels.entries()) {
    const prior = labels.indexOf(name);
    if (i === prior) ids.set(name, (await post(profiles, { name, role: "REVIEWER" })).id);
    await post(assignments, {
      action: "assign",
      ...old[i],
      profileId: ids.get(name),
      moveFrom:
        i === prior
          ? undefined
          : { deviceId: device.id, agentSessionId: old[prior]!.agentSessionId },
    });
  }
  const runs = await start(old.map((r) => r.agentSessionId));
  return { ...fixture, ids, runs };
}

async function views(page: Page, info: TestInfo, state: string) {
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expectNoHorizontalScroll(page);
      expect(await scanAccessibility(page)).toEqual([]);
      await page.screenshot({
        path: info.outputPath(state + "-" + width + "-" + colorScheme + ".png"),
        fullPage: true,
      });
    }
  }
}

test("confirms two durable suggestions once and archives an assigned name", async ({
  page,
  request,
}, info) => {
  const { path, live, runs, post } = await seed(page, request, E2E_USERS.namesBatch, [
    "Orion",
    "Nova",
  ]);
  await post(profiles, { name: "W".repeat(60) });
  await expectPageCsp(page, await page.goto(path));
  await expect(page.getByText("Same agent as before?")).toBeVisible();
  await expect(page.getByText(/North station · Previously Codex, now Claude Code/)).toBeVisible();
  await expect(box(page, "Orion")).toHaveAccessibleName(/Reviewer/);
  await expect(confirm(page, 0)).toBeDisabled();
  const run = runs[0]!;
  const href = live + "/agents/" + run.deviceId + "/" + run.agentSessionId + "?durable=true";
  const link = page.getByRole("link", { name: run.agentSessionId.slice(0, 8) });
  await expect(link).toHaveAttribute("href", href);
  await box(page, "Orion").press("Space");
  await views(page, info, "suggestions");
  await box(page, "Nova").check();
  let writes = 0;
  page.on("request", (r) => {
    if (r.url().endsWith(assignments)) writes++;
  });
  const save = confirm(page, 2);
  await save.press("Enter");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Same agent as before?")).toHaveCount(0);
  expect(writes).toBe(1);
  await expect(page.getByRole("heading", { name: "Names", exact: true })).toBeFocused();
  await expect(link).toHaveAttribute("href", href);
  for (const name of ["Orion", "Nova"]) {
    await expect(row(page, name)).toContainText("In use");
    await expect(button(row(page, name), "Delete")).toHaveCount(0);
  }
  await button(row(page, "Orion"), "Archive").click();
  await expect(page.getByText(/Earlier history keeps the name/)).toBeFocused();
  await button(page, "Archive name").click();
  await expect(row(page, "Orion")).toHaveCount(0);
  await button(page, "Archived").click();
  await expect(row(page, "Orion")).toContainText("Archived since");
  await expect(row(page, "Orion")).toContainText("Not in use");
  await button(page, "Delete").click();
  await expect(page.getByText(/cannot be undone/)).toBeVisible();
  await views(page, info, "archived");
  await button(page, "Delete name").press("Enter");
  await expect(page.getByText(/only archive a name with history/)).toBeVisible();
  await button(page, "Restore").click();
  await expect(row(page, "Orion")).toHaveCount(0);
  await button(page, "Active").click();
  await expect(row(page, "Orion")).toContainText("Not in use");
  const document = page.waitForRequest(
    (req) => req.isNavigationRequest() && req.url().endsWith("?durable=true"),
  );
  await row(page, "Nova").getByRole("link").press("Enter");
  expect((await document).url()).toContain(live + "/agents/");
});

test("limits the batch to ten distinct names", async ({ page, request }) => {
  const labels = ["Sol", "Sol", ...Array.from({ length: 10 }, (_, i) => "Star" + i)];
  const { path } = await seed(page, request, E2E_USERS.namesLimit, labels);
  await page.goto(path);
  const pair = box(page, "Sol");
  await pair.first().check();
  await expect(pair.last()).toBeDisabled();
  await expect(page.getByText(/Another selected run/)).toBeVisible();
  await pair.last().press("Space");
  await expect(pair.last()).not.toBeChecked();
  for (let i = 0; i < 9; i++) await box(page, "Star" + i).check();
  await expect(box(page, "Star9")).toBeDisabled();
  await box(page, "Star9").press("Space");
  await expect(confirm(page, 10)).toBeEnabled();
  await confirm(page, 10).click();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await expect(box(page, "Star9")).not.toBeChecked();
  await expect(confirm(page, 0)).toBeFocused();
});

test("keeps unchanged choices after an atomic refusal and checks a lost reply", async ({
  page,
  request,
}) => {
  const { path, ids, api } = await seed(page, request, E2E_USERS.namesStale, [
    "Aster",
    "Mira",
    "North",
  ]);
  await page.goto(path);
  for (const name of ids.keys()) await box(page, name).check();
  expect(
    (
      await page.request.patch(api + profiles + "/" + ids.get("Mira"), {
        headers,
        data: { revision: 1, name: "Moon" },
      })
    ).ok(),
  ).toBe(true);
  await confirm(page, 3).click();
  await expect(
    page.getByText(/Nothing was saved.*unchanged suggestions stay selected/),
  ).toBeVisible();
  await expect(box(page, "Moon")).not.toBeChecked();
  for (const name of ["Aster", "North"]) await expect(box(page, name)).toBeChecked();
  await page.route("**" + assignments, async (route) => {
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort();
  });
  await confirm(page, 2).click();
  await expect(page.getByText(/did not confirm.*Check the list/)).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await expect(row(page, "Aster")).toContainText("In use");
});

test("creates without assignment, edits, filters, archives, handles restore conflicts and deletes", async ({
  page,
}) => {
  const { path, post } = await setup(page, E2E_USERS.namesEdit);
  await page.goto(path);
  await expect(page.getByText(/No names yet/)).toBeVisible();
  await button(page, "New name").press("Enter");
  await expect(field(page)).toBeFocused();
  await field(page).fill("Nova");
  await page.getByRole("combobox", { name: "Role", exact: true }).selectOption("WORKER");
  await button(page, "Save name").press("Enter");
  await expect(row(page, "Nova")).toContainText("Worker");
  await expect(row(page, "Nova")).toContainText("Not in use");
  await button(page, "Edit").click();
  await expect(page.getByText(/earlier alerts and history/)).toBeVisible();
  await field(page).fill("Orion");
  await page.getByRole("combobox", { name: "Role", exact: true }).selectOption("ORCHESTRATOR");
  await button(page, "Save name").click();
  await expect(row(page, "Orion")).toContainText("Orchestrator");
  await page.getByLabel("Search names").fill("riO");
  await expect(row(page, "Orion")).toBeVisible();
  await page.getByLabel("Search names").fill("nova");
  await expect(page.getByText(/No names match/)).toBeVisible();
  await page.getByLabel("Search names").clear();
  await page.getByLabel("Filter by role").selectOption("WORKER");
  await expect(row(page, "Orion")).toHaveCount(0);
  await page.getByLabel("Filter by role").selectOption("ORCHESTRATOR");
  await button(page, "Archive").click();
  await button(page, "Archive name").click();
  await expect(page.getByText(/No names match/)).toBeVisible();
  await post(profiles, { name: "ORION" });
  await button(page, "Archived").click();
  await button(page, "Restore").click();
  await expect(page.getByText(/name is taken/)).toBeVisible();
  await page.route(
    "**" + profiles + "/*",
    (route) =>
      route.fulfill({
        status: 409,
        json: { error: { details: [{ code: "active_profile_limit" }] } },
      }),
    { times: 1 },
  );
  await button(page, "Restore").click();
  await expect(page.getByText(/100 active names.*Archive/)).toBeVisible();
  await button(page, "Delete").click();
  await button(page, "Cancel").click();
  await expect(button(page, "Delete name")).toHaveCount(0);
  await button(page, "Delete").click();
  await button(page, "Delete name").click();
  await expect(page.getByText("Name deleted.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Filter by role")).toHaveValue("");
  await expect(button(page, "Active")).toHaveAttribute("aria-pressed", "true");
  await expect(row(page, "ORION")).toBeVisible();
  await button(page, "Archived").click();
  await expect(page.getByText(/No names match/)).toBeVisible();
});

test("queues Refresh, blocks stale choices after a failed read and protects a draft across tabs", async ({
  page,
  request,
}) => {
  const { path, api } = await seed(page, request, E2E_USERS.namesRefresh, ["West", "East"]);
  await page.clock.install();
  await page.goto(path);
  await box(page, "West").check();
  const checked = page.locator("main time").first();
  const time = await checked.getAttribute("datetime");
  const backgroundReads: string[] = [];
  page.on("request", (req) => {
    if (req.url().includes(profiles) || req.url().endsWith("/herdr-devices"))
      backgroundReads.push(req.url());
  });
  await page.clock.fastForward(61000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(checked).toHaveAttribute("datetime", time!);
  await button(row(page, "West"), "Edit").click();
  await field(page).fill("North");
  await expect(button(row(page, "East"), "Edit")).toBeDisabled();
  const refresh = button(page, "Refresh");
  await page.route("**/herdr-devices", (r) => r.abort(), { times: 1 });
  expect(backgroundReads).toEqual([]);
  await refresh.click();
  await expect(page.getByText(/out of date/)).toBeVisible();
  await expect(confirm(page, 1)).toBeDisabled();
  await expect(button(page, "Save name")).toBeDisabled();
  await expect(field(page)).toHaveValue("North");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  await page.route("**/herdr-devices", async (route) => {
    reads++;
    await gate;
    await route.continue();
  });
  const start = page.waitForRequest("**/herdr-devices");
  await refresh.click();
  await start;
  await refresh.press("Enter");
  release();
  await expect.poll(() => reads).toBe(2);
  await expect(confirm(page, 1)).toBeEnabled();
  await expect(box(page, "West")).toBeChecked();
  await expect(checked).not.toHaveAttribute("datetime", time!);
  const tab = await page.context().newPage();
  await tab.goto(path);
  await button(row(tab, "West"), "Edit").click();
  await field(tab).fill("South");
  await button(tab, "Save name").click();
  await expect(row(tab, "South")).toBeVisible();
  await tab.close();
  const patch = page.waitForRequest(
    (r) => r.method() === "PATCH" && r.url().includes(api + profiles),
  );
  await button(page, "Save name").click();
  expect((await patch).postDataJSON().revision).toBe(1);
  await expect(page.getByText(/Nothing was saved.*name changed/)).toBeVisible();
  await expect(field(page)).toHaveValue("North");
  await expect(button(page, "Save name")).toBeDisabled();
  await expect(box(page, "South")).not.toBeChecked();
  const dialog = page.waitForEvent("dialog").then(async (warning) => {
    await warning.dismiss();
    return warning.type();
  });
  await page.getByRole("link", { name: "Live", exact: true }).click({ noWaitAfter: true });
  expect(await dialog).toBe("beforeunload");
  await button(page, "Cancel").click();
  await button(page, "Discard changes").click();
  await button(row(page, "South"), "Archive").click();
  await refresh.click();
  await expect(button(page, "Archive name")).toHaveCount(0);
});

test("uses document navigation, resets filters and hides names on Forward after sign-out", async ({
  page,
}) => {
  const { live, path, post } = await setup(page, E2E_USERS.namesPrivacy);
  await post(profiles, { name: "Private Orbit" });
  await page.goto(live);
  const names = page.getByRole("link", { name: "Names", exact: true });
  const doc = page.waitForResponse(
    (r) => r.request().isNavigationRequest() && r.url() === BASE_URL + path,
  );
  await names.press("Enter");
  await expectPageCsp(page, await doc);
  await expect(names).toHaveAttribute("aria-current", "page");
  await page.getByLabel("Search names").fill("missing");
  const alertsSession = page.waitForResponse("/api/v1/me");
  await page.getByRole("link", { name: /^Alerts/ }).click();
  await expect(page).toHaveURL(live + "/alerts");
  expect((await alertsSession).ok()).toBe(true);
  await expect(names).toHaveAttribute("href", path);
  const session = page.waitForResponse("/api/v1/me");
  await page.goBack();
  expect((await session).ok()).toBe(true);
  await expect(page.getByLabel("Search names")).toHaveValue("");
  await expect(row(page, "Private Orbit")).toBeVisible();
  const liveSession = page.waitForResponse("/api/v1/me");
  await page.goBack();
  expect((await liveSession).ok()).toBe(true);
  expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
  await page.goForward();
  await expect(page).toHaveURL(/sign-in/);
  await expect(page.locator("body")).not.toContainText("Private Orbit");
});
