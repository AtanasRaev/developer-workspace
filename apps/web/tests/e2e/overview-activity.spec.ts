import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, expectNoHorizontalScroll, expectPageCsp, test } from "./support/fixtures";
import { BASE_URL, E2E_USERS } from "./support/env";
import { deleteE2eUsers, setE2eTimeZone } from "./support/test-db";
import { personal } from "./support/project-pages";
import { scanAccessibility } from "./support/scan-accessibility";

const owner = E2E_USERS.teamPageOwner;
test.beforeEach(async () => deleteE2eUsers([owner.email]));
const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const daily = (page: Page) => region(page, "Daily activity");
const bars = (page: Page) => region(page, "Work activity");
const ring = (page: Page) => region(page, "Time by project");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const day = (page: Page) => page.getByLabel("Activity day", { exact: true });
const month = (page: Page) => page.getByLabel("Activity month", { exact: true });
const resume = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

test("ten overlapping records and simultaneous agents use separate rows and omit pauses and the live timer", async ({
  page,
}) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  const date = new Date().toISOString().slice(0, 10);
  const at = (clock: string) => date + "T" + clock + ":00.000Z";
  const project = { id: p.id, name: "Coastal survey", color: "mint", archived: false };
  const items = Array.from({ length: 10 }, (_, i) => ({
    id: randomUUID(),
    kind: i ? "entry" : "session",
    project,
    description: "Route " + i,
    task: i ? null : { title: "Check maps" },
    startedAt: at("01:00"),
    endedAt: at("03:00"),
    workedSeconds: i ? 7200 : 3600,
    inRangeSeconds: i ? 7200 : 3600,
    intervalCount: i ? 1 : 2,
  }));
  const session = items[0]!;
  await page.route(p.api + "/work-history/search", (route) =>
    route.fulfill({
      json: {
        data: {
          timeZone: "UTC",
          from: date,
          to: date,
          items,
          totals: { inRangeSeconds: 68400, rows: 10 },
        },
      },
    }),
  );
  await page.route(p.project + "/completed-timer-sessions/" + session.id, (route) =>
    route.fulfill({
      json: {
        data: {
          ...session,
          intervals: [
            { startsAt: at("01:00"), endsAt: at("01:30") },
            { startsAt: at("02:30"), endsAt: at("03:00") },
          ],
        },
      },
    }),
  );
  await page.route(
    p.project + "/completed-timer-sessions/" + session.id,
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 },
  );
  const lanes = Array.from({ length: 4 }, (_, i) => ({
    agentSessionId: randomUUID(),
    agentType: "Agent",
    device: { id: randomUUID(), name: "Device " + i },
    marks: [],
    intervals: [
      { start: at("01:00"), end: at("02:00"), state: "working" },
      { start: at("02:00"), end: at("02:30"), state: "waiting" },
      { start: at("02:30"), end: at("03:00"), state: "noData" },
    ],
  }));
  await page.route(p.api + "/herdr-history?*", (route) =>
    route.fulfill({
      json: {
        data: {
          timeZone: "UTC",
          from: date,
          to: date,
          complete: true,
          days: [{ observed: true }],
          totals: {
            workingMs: 14400000,
            waitingMs: 7200000,
            idleMs: 0,
            doneMs: 0,
            noDataMs: 7200000,
          },
          detailAvailable: true,
          lanes,
        },
      },
    }),
  );
  expect(
    (
      await page.request.patch(p.api + "/timer", {
        headers: { origin: BASE_URL },
        data: { action: "start", projectId: p.id, revision: 0, requestKey: randomUUID() },
      })
    ).ok(),
  ).toBe(true);
  await page.setViewportSize({ width: 360, height: 800 });
  await expectPageCsp(page, await page.reload());
  await expect(region(page, "Your timer")).toContainText("Working");
  const area = daily(page);
  await expect(area).toContainText("Saved work · 19 h");
  await expect(area.getByRole("link")).toHaveCount(10);
  const link = area.getByRole("link", { name: /Check maps/ });
  await expect(link).toHaveAttribute("href", p.path + "/sessions/" + session.id);
  await expect(link).toContainText(
    "Only the total is shown because the intervals are unavailable.",
  );
  await expect(link.locator("rect")).toHaveCount(0);
  await area.getByRole("button", { name: "Try again" }).press("Enter");
  await expect(link).toContainText("01:00:00 – 01:30:00 · 02:30:00 – 03:00:00");
  await expect(link.locator("rect")).toHaveCount(2);
  await expect(area.getByRole("link", { name: /Route 1/ })).toHaveAttribute(
    "href",
    p.path + "/time-entries/" + items[1]!.id,
  );
  await expect(area.locator("li > svg")).toHaveCount(4);
  await expect(area).toContainText("Working · 4 h");
  await expect(area).toContainText("Waiting · 2 h");
  await expect(area).toContainText("No observations · 2 h");
  await area.locator("summary").first().press("Enter");
  await expect(area.getByText("Waiting · 02:00:00 – 02:30:00").first()).toBeVisible();
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectNoHorizontalScroll(page);
    expect(await scanAccessibility(page)).toEqual([]);
  }
  await link.press("Enter");
  await expect(page).toHaveURL(p.path + "/sessions/" + session.id);
});

for (const [date, start, end, hours] of [
  ["2026-03-08", "2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z", 23],
  ["2026-11-01", "2026-11-01T04:00:00Z", "2026-11-02T05:00:00Z", 25],
] as const) {
  test("midnight clipping uses " + hours + " hours on the clock change", async ({ page }) => {
    const p = await personal(page);
    await setE2eTimeZone(owner.email, "America/New_York");
    await page.clock.install({ time: new Date("2026-11-04T12:00Z") });
    await page.route(p.api + "/work-history/search", async (route) => {
      if (route.request().postDataJSON().from !== date) return route.continue();
      const item = {
        id: randomUUID(),
        project: { id: p.id, name: "Harbour" },
        kind: "entry",
        description: "Across nights",
        intervalCount: 1,
        startedAt: new Date(Date.parse(start) - 60000),
        endedAt: new Date(Date.parse(end) + 60000),
        inRangeSeconds: hours * 3600,
      };
      await route.fulfill({
        json: {
          data: {
            timeZone: "America/New_York",
            from: date,
            to: date,
            items: [item],
            totals: { rows: 1, inRangeSeconds: hours * 3600 },
          },
        },
      });
    });
    await page.reload();
    await expect(day(page)).toHaveValue("2026-11-04");
    await day(page).fill(date);
    const link = daily(page).getByRole("link", { name: /Across nights/ });
    await expect(daily(page)).toContainText(hours + " hours");
    await expect(link).toContainText(hours + " h");
    await expect(link).toContainText("Only this day is included.");
    await expect(link).toContainText(
      hours === 23 ? "00:00:00 GMT-5 – 00:00:00 GMT-4" : "00:00:00 GMT-4 – 00:00:00 GMT-5",
    );
    await expect(link.locator("rect")).toHaveAttribute("x", "0.000");
    await expect(link.locator("rect")).toHaveAttribute("width", "10000");
  });
}

test("rapid day changes discard late replies and an old selection makes no automatic reads", async ({
  page,
}) => {
  const p = await personal(page);
  await page.clock.install({ time: new Date("2026-10-15T12:00Z") });
  const pending = gate(),
    seen = gate();
  let reads = 0;
  await page.route(p.api + "/work-history/search", async (route) => {
    reads++;
    const { from } = route.request().postDataJSON();
    if (from === "2026-10-14") {
      seen.open();
      await pending.wait;
    }
    const item = {
      id: randomUUID(),
      project: { id: p.id, name: "Coast" },
      kind: "entry",
      description: "Survey " + from,
      intervalCount: 1,
      startedAt: from + "T01:00Z",
      endedAt: from + "T01:01Z",
      inRangeSeconds: 60,
    };
    await route.fulfill({
      json: {
        data: {
          timeZone: "UTC",
          from,
          to: from,
          items: [item],
          totals: { rows: 1, inRangeSeconds: 60 },
        },
      },
    });
  });
  await page.route(p.api + "/herdr-history?*", async (route) => {
    reads++;
    const date = new URL(route.request().url()).searchParams.get("date");
    await route.fulfill({
      json: {
        data: {
          timeZone: "UTC",
          from: date,
          to: date,
          days: [{ observed: true }],
          complete: false,
          truncated: true,
          detailAvailable: false,
          totals: { workingMs: 300000, waitingMs: 0, doneMs: 0, idleMs: 0, noDataMs: 0 },
        },
      },
    });
  });
  await page.reload();
  await expect(button(page, "Next day")).toBeDisabled();
  await expect(day(page)).toHaveAttribute("max", "2026-10-15");
  await expect(daily(page)).toContainText("Survey 2026-10-15");
  await button(page, "Previous day").press("Enter");
  await seen.wait;
  await button(page, "Previous day").press("Enter");
  await expect(daily(page)).toContainText("Survey 2026-10-13");
  pending.open();
  await expect(daily(page)).toContainText("Some agent data is missing");
  await expect(daily(page)).toContainText("Some sessions may be missing");
  await expect(daily(page)).toContainText("Waiting · Unknown");
  await expect(daily(page)).toContainText("Working · 5 min");
  await expect(daily(page)).toContainText("exact observations are unavailable");
  const n = reads;
  const fresh = page.waitForResponse(p.api + "/daily-work?*");
  await resume(page);
  await fresh;
  await expect(daily(page)).toContainText("Survey 2026-10-13");
  expect(reads).toBe(n);
  await day(page).fill("2024-01-01");
  await expect(daily(page)).toContainText("last 13 months");
  await expect(daily(page)).toContainText("Survey 2024-01-01");
  expect(reads).toBe(n + 1);
});

test("one monthly response powers both charts, billing groups and the keyboard table", async ({
  page,
}) => {
  const p = await personal(page);
  await page.clock.install({ time: new Date("2026-03-05T12:00Z") });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload();
  await expect(month(page)).toHaveValue("2026-03");
  await expect(button(page, "Next month")).toBeDisabled();
  await expect(ring(page)).toContainText("No project time");
  const held = gate(),
    seen = gate();
  let attempts = 0;
  await page.route(p.api + "/daily-work?*", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("from") !== "2026-02-01") return route.continue();
    expect(url.searchParams.get("to")).toBe("2026-02-28");
    if (++attempts === 1) {
      seen.open();
      await held.wait;
      return route.fulfill({ status: 500, json: {} });
    }
    const totals = Array.from({ length: 28 }, (_, i) => ({
      date: "2026-02-" + String(i + 1).padStart(2, "0"),
      seconds: i ? 0 : 4680,
      billableSeconds: i ? 0 : 3600,
      nonBillableSeconds: i ? 0 : 600,
      undecidedSeconds: i ? 0 : 480,
    }));
    const projects = Array.from({ length: 12 }, (_, i) => ({
      id: randomUUID(),
      name: i >= 10 ? "Maps" : "Harbour " + i,
      archived: i === 9,
      color: "orange",
      days: [{ date: totals[0]!.date, seconds: 60 * (i + 1) }],
    }));
    return route.fulfill({
      json: { data: { timeZone: "UTC", from: "2026-02-01", to: "2026-02-28", totals, projects } },
    });
  });
  await button(page, "Previous month").press("Enter");
  await seen.wait;
  await expect(bars(page)).toContainText("Loading monthly work");
  await expect(ring(page)).not.toContainText("March");
  await expect(daily(page)).toContainText("No saved work");
  held.open();
  await expect(bars(page)).toContainText("Could not load monthly work.");
  await bars(page).getByRole("button", { name: "Try again" }).press("Enter");
  await expect(ring(page)).toContainText("1 h 18 min");
  await expect(ring(page).locator("circle")).toHaveCount(6);
  await expect(ring(page).locator("circle").first()).toHaveClass(/a54908/);
  await expect(bars(page).locator("rect")).toHaveCount(6);
  await expect(bars(page).locator("rect").first()).toHaveClass(/a54908/);
  await expect(ring(page)).toContainText("Other projects28 min · 35.9%");
  await expect(ring(page)).toContainText("Harbour 9 · Archived");
  const names = await ring(page).locator("li > span:first-child").allTextContents();
  expect(new Set(names).size).toBe(6);
  await expect(bars(page)).toContainText("February 2026 · 1 h 18 min");
  const lastDay = bars(page).locator("span").filter({ hasText: /^28$/ });
  await expect(lastDay).toBeVisible();
  expect(
    await lastDay.evaluate((el) => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight)),
  ).toBe(true);
  await bars(page).locator("summary").press("Enter");
  await expect(bars(page).getByRole("table")).toContainText("Other projects · 28 min");
  await bars(page).getByRole("combobox").selectOption("billing");
  await expect(bars(page).locator("rect")).toHaveCount(3);
  await expect(bars(page).getByRole("table")).toContainText("No decision · 8 min");
  await expect(bars(page).getByRole("table")).toContainText("Not billable · 10 min");
  await expect(bars(page).getByRole("table")).toContainText("Billable · 1 h");
  await expect(ring(page)).toContainText("1 h 18 min");
  await expectNoHorizontalScroll(page);
  const refresh = page.waitForResponse(p.api + "/daily-work?*");
  await resume(page);
  await refresh;
  expect(attempts).toBe(2);
  await button(page, "Next month").press("Enter");
  await expect(ring(page)).toContainText("No project time");
  await expect(bars(page)).toContainText("No saved work this month.");
});
