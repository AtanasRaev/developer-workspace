import { isFrameStatus } from "./support/frame";
import { goBackAndSignOut } from "./support/go-back-and-sign-out";
import { enrollDevice, sendObservation } from "./support/enrollment";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { herdrBaseline, herdrObservation, herdrSignal } from "../fixtures/herdr-monitoring";
import { E2E_USERS, BASE_URL } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";
import { scanAccessibility } from "./support/scan-accessibility";
import { deleteE2eUsers, seedAlertEvents, setE2eTimeZone } from "./support/test-db";

const headers = { origin: BASE_URL };
const eventRows = (page: Page) => page.locator("tbody tr");
const tab = (page: Page) => page.getByRole("link", { name: /^Alerts/ });
const mark = (page: Page) => page.getByRole("button", { name: "Mark all as read" });

// The frame can finish its session check before Alerts starts its summary timer.
// Only the active page can display the custom date fields.
async function waitForAlerts(page: Page) {
  const range = page.getByLabel("History range");
  const original = await range.inputValue();
  const from = page.getByLabel("From", { exact: true });
  await range.selectOption("custom");
  await expect(from).toBeVisible();
  await range.selectOption(original);
  await expect(from).toHaveCount(0);
}

async function setup(page: Page, user: { email: string; name: string }) {
  await signUp(page, user);
  const live = (await page
    .locator("main")
    .getByRole("link", { name: "AI agents" })
    .getAttribute("href"))!;
  const api = live.replace("/app/", "/api/v1/").replace("/herdr-monitoring", "");
  async function post(url: string, data: unknown) {
    const response = await page.request.post(api + url, { headers, data });
    expect(response.ok(), url).toBe(true);
    return (await response.json()).data;
  }
  const device = await enrollDevice(page, api + "/herdr-devices", "North station");
  return {
    live,
    api,
    path: live + "/alerts",
    post,
    device,
    summary: async () =>
      (await (await page.request.get(api + "/herdr-alerts/summary")).json()).data,
  };
}

test("lists observations in server order across release, archive and revocation", async ({
  page,
}, info) => {
  const { path, api, post, device, live } = await setup(page, E2E_USERS.alertList);
  await page.goto(path);
  await expect(page.getByText("No alerts yet.")).toBeVisible();
  await expect(mark(page)).toBeDisabled();
  await expect(tab(page)).toHaveAccessibleName("Alerts");
  const project = await post("/projects", { name: "Aurora", creationKey: randomUUID() });
  const base = herdrBaseline();
  base.durableSessions = true;
  const [source, blocked] = base.observations;
  base.observations.forEach((row, i) => {
    row.status = "working";
    row.slotId = String(i).repeat(64);
    row.agentType = i ? "claude" : "codex";
    row.projectId = project.id;
  });
  async function send(data: unknown) {
    await sendObservation(device.credential, data);
  }
  await send(base);
  delete source!.projectId;
  delete blocked!.projectId;
  await send(herdrSignal(base, 1));
  await send(herdrObservation(base, blocked!, 2, "blocked", new Date().toISOString()));
  const profile = await post("/herdr-profiles", { name: "Atlas", role: "REVIEWER" });
  await post("/herdr-profiles/assignments", {
    action: "assign",
    deviceId: device.id,
    firstStreamId: base.streamId,
    agentSessionId: source!.agentSessionId,
    assignmentRevision: 0,
    profileId: profile.id,
  });
  for (const [i, status] of (["blocked", "working"] as const).entries())
    await send(herdrObservation(base, source!, i + 3, status, new Date().toISOString()));
  await page.reload();
  const rows = eventRows(page);
  await expect(rows.getByText("Aurora")).toHaveCount(2);
  expect(
    (
      await page.request.patch(api + "/herdr-profiles/" + profile.id, {
        headers,
        data: { archived: true, revision: 1 },
      })
    ).ok(),
  ).toBe(true);
  await send(herdrObservation(base, source!, 5, "done", new Date().toISOString()));
  expect(
    (
      await page.request.patch(api + "/projects/" + project.id, {
        headers,
        data: { archive: true, revision: project.revision },
      })
    ).ok(),
  ).toBe(true);
  const retired = await enrollDevice(page, api + "/herdr-devices");
  await seedAlertEvents(retired.id, new Date());
  expect(
    (await page.request.delete(api + "/herdr-devices/" + retired.id, { headers, data: {} })).ok(),
  ).toBe(true);
  await expectPageCsp(page, await page.goto(live));
  await expect(page.getByRole("link", { name: "Live", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(tab(page)).toHaveAccessibleName("Alerts 3 unread");
  await tab(page).press("Enter");
  await expect(page).toHaveURL(path);
  await expect(tab(page)).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("link", { name: "AI agents", exact: true })).toHaveAttribute(
    "aria-current",
    "location",
  );
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText(/Error reported.*OpenCode.*Revoked.*Outcome unknown/);
  await expect(rows.nth(0)).toContainText(retired.id.slice(0, 8));
  await expect(rows.nth(1)).toContainText(/Finished turn.*Unassigned.*Codex.*Aurora/);
  await expect(rows.nth(2)).toContainText(/Input requested.*Atlas.*Aurora.*Resolved/);
  await expect(rows.nth(2).locator("time")).toHaveCount(2);
  await expect(rows.nth(3)).toContainText(/Claude Code.*North station.*Current/);
  await expect(rows.nth(3)).toContainText(blocked!.agentSessionId.slice(0, 8));
  await expect(rows.getByText("Unread")).toHaveCount(4);
  await expect(
    page.getByText(
      /Notifications were off for Finished turn when this page opened.*These alerts stay in the list.*unread count uses the latest settings/,
    ),
  ).toBeVisible();
  async function views(state: string) {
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
  await views("list");
  await page.goto(path + "?from=2020-01-01&to=2020-01-02");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Current");
  await page.goto(path);
  await page.getByRole("combobox", { name: "Profile", exact: true }).selectOption(profile.id);
  const apply = page.getByRole("button", { name: "Apply filters" });
  await pressEnabled(apply);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Atlas");
  await page.getByRole("combobox", { name: "Kind", exact: true }).selectOption("finished");
  await pressEnabled(apply);
  await expect(page.getByText("No alerts match these filters.")).toBeVisible();
  await views("empty");
  await page.getByRole("link", { name: "AI agent notifications" }).click();
  await expect(page.getByRole("switch", { name: "Finished turns" })).toBeVisible();
});

test("keeps filters and the first read boundary across paging, a later arrival and a lost reply", async ({
  page,
}) => {
  const { path, api, device, summary } = await setup(page, E2E_USERS.alertPaging);
  await seedAlertEvents(device.id, new Date(Date.now() - 10000), 101);
  await seedAlertEvents(device.id, new Date(), 1, randomUUID(), "finished");
  const { newestId } = await summary();
  const search = "?state=historical&kind=error&deviceId=" + device.id + "&period=last7";
  await page.goto(path + search);
  await expect(tab(page)).toContainText("100+");
  await expect(tab(page)).toHaveAccessibleName("Alerts More than 100 unread");
  await expect(eventRows(page)).toHaveCount(50);
  await expect(page.getByRole("radio", { name: "Outcome unknown" })).toBeChecked();
  await expect(page.getByLabel("History range")).toHaveValue("last7");
  await page.getByRole("link", { name: "Next page" }).press("Enter");
  await expect(page).toHaveURL(new RegExp("cursor="));
  expect(page.url()).toContain(search + "&cursor=");
  await expect(page.getByRole("link", { name: "First page" })).toHaveAttribute(
    "href",
    path + search,
  );
  await expect(eventRows(page)).toHaveCount(50);
  const puts: string[] = [];
  await page.route("**/herdr-alerts/read", async (route) => {
    puts.push(route.request().postDataJSON().through);
    if (puts.length === 1) {
      await seedAlertEvents(device.id, new Date());
      const saved = await route.fetch();
      expect(saved.status()).toBe(200);
      await route.abort();
    } else await route.continue();
  });
  const button = mark(page);
  await button.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "did not confirm" })).toBeVisible();
  await expect(eventRows(page).getByText("Unread")).toHaveCount(50);
  await button.press("Space");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByText("Alerts changed")).toBeVisible();
  await expect(button).toBeFocused();
  await expect(eventRows(page).getByText("Unread")).toHaveCount(0);
  await button.press("Enter");
  await expect(tab(page)).toHaveAccessibleName("Alerts 1 unread");
  expect(puts).toEqual([newestId, newestId]);
  expect((await summary()).unread).toBe(1);
  const list = await (await page.request.get(api + "/herdr-alerts")).json();
  expect(list.data.slice(0, 2)).toMatchObject([
    { read: false },
    { id: newestId, kind: "finished", read: true },
  ]);
  await page.getByRole("button", { name: "Show latest" }).click();
  await expect(page).toHaveURL(path + search);
  await expect(eventRows(page).first().getByText("Unread")).toBeVisible();
});

test("uses local midnight, a custom period, UTC fallback and strict addresses", async ({
  page,
}) => {
  const user = E2E_USERS.alertFilters;
  const { path, device, summary, api } = await setup(page, user);
  await setE2eTimeZone(user.email, "Pacific/Honolulu");
  const midnight = new Date(Date.now() - 3 * 86400000);
  midnight.setUTCHours(10, 0, 0, 0);
  const day = midnight.toISOString().slice(0, 10);
  for (const ms of [-1, 0, 86399999, 86400000])
    await seedAlertEvents(device.id, new Date(midnight.getTime() + ms));
  const name = "N".repeat(60);
  expect(
    (
      await page.request.patch(api + "/herdr-devices/" + device.id, { headers, data: { name } })
    ).ok(),
  ).toBe(true);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(path);
  const rows = eventRows(page);
  await expect(rows).toHaveCount(4);
  await expectNoHorizontalScroll(page);
  const range = page.getByLabel("History range");
  await expect(range).toHaveValue("last30");
  await range.selectOption("custom");
  await page.getByLabel("From", { exact: true }).fill(day);
  await page.getByLabel("To", { exact: true }).fill(day);
  await pressEnabled(page.getByRole("button", { name: "Apply filters" }));
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("23:59:59");
  await expect(rows.last()).toContainText("00:00:00");
  await expect(rows.last()).toContainText(name);
  await expectNoHorizontalScroll(page);
  await range.selectOption("today");
  await pressEnabled(page.getByRole("button", { name: "Apply filters" }));
  await expect(page.getByText("No alerts match these filters.")).toBeVisible();
  expect(page.url()).toBe(BASE_URL + path + "?period=today");
  const { newestId } = await summary();
  for (const query of [
    "kind=all",
    "state=active",
    "profileId=" + randomUUID(),
    "deviceId=" + randomUUID(),
    "period=week",
    "state=current&state=resolved",
    "to=" + day,
    "from=2020-02-31&to=2020-03-01",
    "cursor=" + midnight.toISOString() + "~" + newestId,
    "other=x",
  ]) {
    await page.goto(path + "?" + query);
    await expect(page.getByText("Invalid alert filters or page.")).toBeVisible();
    await expect(page.locator("body")).not.toContainText(name);
    await expect(rows).toHaveCount(0);
  }
  await setE2eTimeZone(user.email, "Unknown/Zone");
  await page.getByRole("link", { name: "Clear filters" }).press("Enter");
  await expect(page.getByText(/time zone is unavailable.*UTC/)).toBeVisible();
  await expect(rows.last()).toContainText("09:59:59");
});

test("checks only visible summaries, keeps focus and list, and clears private history", async ({
  page,
}) => {
  await page.clock.install();
  const { path, device, summary } = await setup(page, E2E_USERS.alertChanges);
  await seedAlertEvents(device.id, new Date());
  const first = await summary();
  const initialSession = page.waitForResponse("/api/v1/me");
  await page.goto(path);
  expect((await initialSession).ok()).toBe(true);
  const calls: string[] = [];
  let current = 0;
  let fail = false;
  await page.route("**/herdr-alerts/summary", async (route) => {
    if (fail) return route.fulfill({ status: 503 });
    const response = await route.fetch();
    const json = await response.json();
    if (current) json.data.current = current;
    await route.fulfill({ response, json });
  });
  const visibility = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  const tick = () => page.clock.fastForward(60001);
  const changed = page.getByText("Alerts changed", { exact: true });
  const latest = page.getByRole("button", { name: "Show latest" });
  const stale = page.getByText(/Data are old/);
  const field = page.getByLabel("History range");
  await waitForAlerts(page);
  await field.selectOption("today");
  await field.focus();
  page.on("request", (r) => {
    if (r.resourceType() === "fetch" && !isFrameStatus(page, r))
      calls.push(new URL(r.url()).pathname.split("/").pop()!);
  });
  await visibility(true);
  await tick();
  expect(calls).toEqual([]);
  current = 1;
  await visibility(false);
  await expect(changed).toBeVisible();
  expect(calls).toEqual(["me", "summary"]);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("today");
  await latest.focus();
  current = 0;
  await tick();
  await expect(changed).toHaveCount(0);
  await expect(latest).toBeFocused();
  await expect(latest).toBeDisabled();
  await field.focus();
  await expect(latest).toHaveCount(0);
  fail = true;
  await tick();
  await expect(stale).toBeVisible();
  fail = false;
  await seedAlertEvents(device.id, new Date());
  await tick();
  await expect(changed).toBeVisible();
  await expect(stale).toHaveCount(0);
  await expect(eventRows(page)).toHaveCount(1);
  await expect(tab(page)).toHaveAccessibleName("Alerts 2 unread");
  await expect(field).toBeFocused();
  expect(calls).toEqual(["me", ...Array(4).fill("summary")]);
  const write = page.waitForRequest("**/herdr-alerts/read");
  await mark(page).press("Enter");
  expect((await write).postDataJSON()).toEqual({ through: first.newestId });
  await expect(tab(page)).toHaveAccessibleName("Alerts 1 unread");
  // Complete each document's session check before starting the next one.
  // Otherwise an earlier response can satisfy the wait after Back.
  const latestSession = page.waitForResponse("/api/v1/me");
  await latest.press("Enter");
  await expect(eventRows(page)).toHaveCount(2);
  expect((await latestSession).ok()).toBe(true);
  const firstLiveSession = page.waitForResponse("/api/v1/me");
  await page.getByRole("link", { name: "Live", exact: true }).click();
  expect((await firstLiveSession).ok()).toBe(true);
  const alertsSession = page.waitForResponse("/api/v1/me");
  await tab(page).click();
  await expect(page).toHaveURL(path);
  expect((await alertsSession).ok()).toBe(true);
  await goBackAndSignOut(page, {
    check: () =>
      expect(page.getByRole("link", { name: "Live", exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      ),
  });
  await page.goForward();
  await expect(page).toHaveURL(/sign-in/);
  await expect(page.locator("body")).not.toContainText("North station");
});

test("Refresh reads the live badge, automatic observations do not, and an expired boundary reloads", async ({
  page,
}) => {
  await page.clock.install();
  await deleteE2eUsers([E2E_USERS.alertExpired.email]);
  const { path, live, device } = await setup(page, E2E_USERS.alertExpired);
  const base = herdrBaseline([randomUUID()]);
  for (const data of [base, herdrSignal(base, 1)]) await sendObservation(device.credential, data);
  await page.goto(live);
  await expect(tab(page)).toHaveAccessibleName("Alerts");
  await seedAlertEvents(device.id, new Date());
  let calls = 0;
  await page.route("**/herdr-alerts/summary", (route) =>
    ++calls === 1 ? route.fulfill({ status: 503 }) : route.continue(),
  );
  const refresh = page.getByRole("button", { name: "Refresh observations" });
  await refresh.click();
  const old = page.getByText(/Data are old/);
  await expect(old).toBeVisible();
  const automatic = page.waitForResponse("**/herdr-monitoring?profiles=true");
  await page.clock.fastForward(60001);
  await automatic;
  await expect(old).toBeVisible();
  await expect(tab(page)).toHaveAccessibleName("Alerts");
  expect(calls).toBe(1);
  await refresh.click();
  await expect(tab(page)).toHaveAccessibleName("Alerts 1 unread");
  await expect(old).toHaveCount(0);
  // Finish this session check before waiting for the one after the reload.
  const initialSession = page.waitForResponse("/api/v1/me");
  await tab(page).click();
  expect((await initialSession).ok()).toBe(true);
  await page.route("**/herdr-alerts/read", (route) =>
    route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } }),
  );
  await seedAlertEvents(device.id, new Date());
  const reload = page.waitForRequest((r) => r.isNavigationRequest() && r.url().endsWith(path));
  const session = page.waitForResponse("/api/v1/me");
  await mark(page).click();
  await reload;
  await expect(eventRows(page).getByText("Unread")).toHaveCount(2);
  expect((await session).ok()).toBe(true);
  await waitForAlerts(page);
  expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
  await page.clock.fastForward(60001);
  await expect(page).toHaveURL(/sign-in/);
  await expect(page.locator("body")).not.toContainText("North station");
});

test("restores applied alert controls on Back, Forward and reload", async ({ page }) => {
  const { path, post, device } = await setup(page, E2E_USERS.alertHistory);
  const profile = await post("/herdr-profiles", { name: "Atlas", role: "REVIEWER" });
  await seedAlertEvents(device.id, new Date());
  await page.goto(path);
  const select = (name: string) => page.getByRole("combobox", { name, exact: true });
  const state = (name: string) => page.getByRole("radio", { name, exact: true });
  const from = page.getByLabel("From", { exact: true });
  const to = page.getByLabel("To", { exact: true });
  async function check(custom: boolean) {
    await expect(select("History range")).toHaveValue(custom ? "custom" : "last30");
    await expect(select("Kind")).toHaveValue(custom ? "finished" : "");
    await expect(select("Device")).toHaveValue(custom ? device.id : "");
    await expect(select("Profile")).toHaveValue(custom ? profile.id : "");
    await expect(state(custom ? "Outcome unknown" : "All")).toBeChecked();
    if (custom) {
      await expect(from).toHaveValue("2025-01-03");
      await expect(to).toHaveValue("2025-01-07");
      await expect(page.getByText("No alerts match these filters.")).toBeVisible();
    } else {
      await expect(from).toHaveCount(0);
      await expect(to).toHaveCount(0);
      await expect(eventRows(page)).toHaveCount(1);
    }
  }
  await select("History range").selectOption("custom");
  await from.fill("2025-01-03");
  await to.fill("2025-01-07");
  await select("Kind").selectOption("finished");
  await select("Device").selectOption(device.id);
  await select("Profile").selectOption(profile.id);
  await state("Outcome unknown").press("Space");
  await pressEnabled(page.getByRole("button", { name: "Apply filters" }));
  await expect(page).toHaveURL(/period=custom/);
  const applied = page.url();
  await check(true);
  await select("Kind").selectOption("attention");
  await select("Device").selectOption("");
  await select("Profile").selectOption("");
  await state("Current").press("Space");
  await select("History range").selectOption("today");
  await page.goBack();
  await expect(page).toHaveURL(path);
  await check(false);
  await page.goForward();
  await expect(page).toHaveURL(applied);
  await check(true);
  await from.fill("2025-01-04");
  await to.fill("2025-01-05");
  await page.reload();
  await check(true);
});

test("distinguishes settings at page load from the latest unread count", async ({ page }) => {
  await page.clock.install();
  const { path, device } = await setup(page, E2E_USERS.alertSettings);
  await seedAlertEvents(device.id, new Date(), 1, randomUUID(), "finished");
  await page.goto(path);
  await expect(tab(page)).toHaveAccessibleName("Alerts");
  await waitForAlerts(page);
  const change = await page.request.patch("/api/v1/account/herdr-alerts", {
    headers,
    data: { finished: true },
  });
  expect(change.ok()).toBe(true);
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.resourceType() === "fetch" && !isFrameStatus(page, r))
      calls.push(new URL(r.url()).pathname.split("/").pop()!);
  });
  await page.clock.fastForward(60001);
  await expect(tab(page)).toHaveAccessibleName("Alerts 1 unread");
  expect(calls).toEqual(["summary"]);
  const notice = page.getByText(
    /Notifications were off for Finished turn when this page opened.*unread count uses the latest settings/,
  );
  await expect(notice).toBeVisible();
  await mark(page).click();
  await expect(tab(page)).toHaveAccessibleName("Alerts");
  await expect(notice).toBeVisible();
});

test("waits for activation and handles direct native filter requests", async ({ page }) => {
  const { path, device } = await setup(page, E2E_USERS.alertNative);
  await seedAlertEvents(device.id, new Date());
  await seedAlertEvents(
    device.id,
    new Date(Date.now() - 15 * 86400000),
    1,
    randomUUID(),
    "finished",
  );
  const kind = page.getByRole("combobox", { name: "Kind", exact: true });
  const period = page.getByLabel("History range");
  const from = page.getByLabel("From", { exact: true });
  const to = page.getByLabel("To", { exact: true });
  const apply = page.getByRole("button", { name: "Apply filters" });
  async function submitNatively() {
    await expect(apply).toBeDisabled();
    await apply.evaluate((button: HTMLButtonElement) => button.form!.submit());
  }
  // Keep the document scripts that display the streamed HTML, but block hydration.
  await page.route("**/*.js*", (route) => route.abort());
  await page.goto(path);
  await kind.selectOption("finished");
  await submitNatively();
  const query = path + "?state=&kind=finished&deviceId=&profileId=&period=";
  await expect(page).toHaveURL(query + "last30");
  await expect(eventRows(page)).toHaveCount(1);
  await expect(eventRows(page)).toContainText("Finished turn");
  await period.selectOption("custom");
  await expect(from).toHaveCount(0);
  await expect(to).toHaveCount(0);
  await submitNatively();
  await expect(page).toHaveURL(query + "custom");
  await expect(period).toHaveValue("last30");
  await expect(kind).toHaveValue("finished");
  await expect(eventRows(page)).toHaveCount(1);
  await expect(eventRows(page)).toContainText("Finished turn");

  await page.goto(path + "?period=last7&from=2025-01-01");
  await expect(period.locator("option:checked")).toHaveText("Last 7 days");
  await expect(from).toHaveCount(0);
  await expect(to).toHaveCount(0);
  await expect(eventRows(page)).toHaveCount(1);
  await expect(eventRows(page)).not.toContainText("Finished turn");

  await page.goto(path + "?period=custom&from=2025-01-01&to=2025-01-01");
  await expect(eventRows(page)).toHaveCount(0);
  await period.selectOption("today");
  await submitNatively();
  await expect(period).toHaveValue("today");
  await expect(from).toHaveCount(0);
  await expect(to).toHaveCount(0);
  await expect(eventRows(page)).toHaveCount(1);
  await expect(eventRows(page)).not.toContainText("Finished turn");

  await page.unroute("**/*.js*");
  let resume!: () => void;
  const scripts = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route("**/*.js*", async (route) => {
    await scripts;
    await route.continue();
  });
  await page.goto(path, { waitUntil: "commit" });
  try {
    await period.selectOption("custom");
    await expect(apply).toBeDisabled();
    await expect(from).toHaveCount(0);
    await expect(to).toHaveCount(0);
  } finally {
    resume();
  }
  await expect(from).toHaveAttribute("required", "");
  await expect(to).toHaveAttribute("required", "");
  await expect(period).toHaveValue("custom");
  await expect(apply).toBeEnabled();
  await from.fill("2025-01-03");
  await to.fill("2025-01-07");
  await apply.press("Enter");
  await expect(page.getByText("No alerts match these filters.")).toBeVisible();

  for (const range of ["custom", "last30"]) {
    await page.goto(path + "?state=&kind=&deviceId=&profileId=&period=" + range + "&from=&to=");
    await expect(period).toHaveValue("last30");
    await expect(from).toHaveCount(0);
    await expect(to).toHaveCount(0);
    await expect(eventRows(page)).toHaveCount(2);
  }
  for (const invalid of [
    "period=custom&from=2025-01-01",
    "period=custom&from=&to=2025-01-01",
    "period=custom&from=2025-02-30&to=2025-03-01",
    "state=&state=current",
    "kind=%20",
    "period=",
    "cursor=",
    "other=",
  ]) {
    await page.goto(path + "?" + invalid);
    await expect(page.getByText("Invalid alert filters or page.")).toBeVisible();
    await expect(eventRows(page)).toHaveCount(0);
  }
});
