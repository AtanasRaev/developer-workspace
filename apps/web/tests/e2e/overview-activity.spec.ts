import { overviewClock } from "./support/overview-clock";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, expectNoHorizontalScroll, expectPageCsp, test } from "./support/fixtures";
import { BASE_URL, E2E_USERS } from "./support/env";
import { deleteE2eUsers, setE2eTimeZone, withTestDatabase } from "./support/test-db";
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
const openDay = (page: Page) =>
  daily(page).getByRole("button", { name: "Show details" }).press("Enter");
const picker = (page: Page) => bars(page).getByRole("button", { name: /^Choose month/ });
async function openPicker(page: Page) {
  if (!(await month(page).isVisible())) await picker(page).press("Enter");
  await expect(month(page)).toBeVisible();
}
const month = (page: Page) => page.getByLabel("Activity month", { exact: true });
const resume = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

test("ten overlapping records and simultaneous agents use separate rows and exclude the live timer from saved work", async ({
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
    startedAt: at(i ? "01:10" : "01:00"),
    endedAt: at(i ? "03:10" : "03:00"),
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
          items: [...items].reverse(),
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
    agentType: "codex",
    device: { id: randomUUID(), name: "Device " + i },
    marks: [],
    intervals: [
      { start: at("01:00"), end: at("02:00"), state: "working" },
      { start: at("02:00"), end: at("02:30"), state: "waiting" },
      { start: at("02:30"), end: at("03:00"), state: "noData" },
    ],
  }));
  const allLanes = [
    ...lanes,
    ...[4, 5].map((i) => ({
      ...lanes[0]!,
      agentSessionId: randomUUID(),
      device: { id: randomUUID(), name: "Device " + i },
      intervals: [],
      marks: [{ time: at("03:00"), kind: "finished" }],
    })),
  ];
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
          lanes: allLanes,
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
  await expect(region(page, "Your timer")).toContainText("Active session");
  const area = daily(page);
  await expect(area).toContainText("Saved work · 19h 00m");
  const work = area.getByRole("list", { name: "Work intervals" });
  await expect(work.getByRole("listitem")).toHaveCount(5);
  await expect(work.getByRole("listitem").first()).toContainText("Running");
  expect(await work.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
  await button(page, "Show all 11").press("Enter");
  await expect(work.getByRole("listitem")).toHaveCount(11);
  await area.getByRole("button", { name: "Show fewer" }).press("Enter");
  await expect(button(page, "Show all 6 agents")).toBeVisible();
  await expect(area.getByText("Idle or finished")).toHaveCount(0);
  await expect(area.getByRole("link").and(page.locator("li a"))).toHaveCount(0);
  await openDay(page);
  const agentsToggle = area.getByRole("button", { name: "AI agents" });
  await page.setViewportSize({ width: 1440, height: 900 });
  const tracks = area.getByRole("group", { name: "Agent intervals" });
  await expect(tracks).toHaveCount(1);
  await agentsToggle.press("Enter");
  await expect(agentsToggle).toHaveAttribute("aria-expanded", "true");
  await expect(tracks).toHaveCount(5);
  await expect(tracks.nth(1).locator('[title*="No observations"]')).toHaveCSS(
    "border-top-style",
    "dashed",
  );
  await expect(tracks.nth(1).locator('[title*="Waiting"]')).toHaveCSS(
    "background-image",
    /repeating-linear-gradient/,
  );
  await agentsToggle.press("Space");
  await expect(tracks).toHaveCount(1);
  await expect(agentsToggle).toBeFocused();
  await page.setViewportSize({ width: 360, height: 800 });
  const chart = area.locator("svg:has(rect)");
  const savedBlocks = chart.locator("g:not([data-running]) > rect");
  await expect(chart.locator("[data-running]")).toHaveCount(1);
  await expect(area.getByRole("link").and(page.locator("li a"))).toHaveCount(6);
  await expect(area.getByRole("link").and(page.locator("li a")).first()).toContainText(
    "Check maps",
  );
  const expand = area.getByRole("button", { name: "Show all 10" });
  await expand.press("Enter");
  await expect(area.getByRole("link").and(page.locator("li a"))).toHaveCount(10);
  const fewer = area.getByRole("button", { name: "Show fewer" });
  await expect(fewer).toBeFocused();
  await fewer.press("Enter");
  await expect(expand).toBeFocused();
  await expect(area.getByRole("link").and(page.locator("li a"))).toHaveCount(6);
  await expand.press("Enter");
  const link = area.getByRole("link", { name: /Check maps/ });
  await expect(link).toHaveAttribute("href", p.path + "/sessions/" + session.id);
  await expect(link).toContainText(
    "Only the total is shown because the intervals are unavailable.",
  );
  await expect(savedBlocks).toHaveCount(9);
  await area.getByRole("button", { name: "Try again", exact: true }).press("Enter");
  await expect(link).toContainText("01:00:00 – 01:30:00 · 02:30:00 – 03:00:00");
  await expect(savedBlocks).toHaveCount(11);
  for (const rect of await savedBlocks.all()) {
    const size = Number(await rect.getAttribute("width")) + 1;
    const block = rect.locator("..");
    await expect(block.locator("foreignObject")).toHaveCount(size >= 40 ? 1 : 0);
    expect(
      await rect.evaluate((el) => getComputedStyle(el).fill !== getComputedStyle(el).color),
    ).toBe(true);
    await expect(block.locator("title")).toContainText("Coastal survey");
  }
  await expect(chart.locator("line")).toHaveCount(1);
  const blocks = await savedBlocks.evaluateAll((nodes) =>
    nodes.map((el) => el.getBoundingClientRect().toJSON()),
  );
  expect(new Set(blocks.map((b) => b.y)).size).toBe(10);
  expect(blocks[0].y).toBe(blocks[1].y);
  expect(blocks[0].right).toBeLessThan(blocks[1].left);
  expect(blocks.every((b) => b.width >= 3)).toBe(true);
  await fewer.press("Enter");
  await expect(savedBlocks).toHaveCount(11);
  await expand.press("Enter");
  await expect(area.getByRole("link", { name: /Route 1/ })).toHaveAttribute(
    "href",
    p.path + "/time-entries/" + items[1]!.id,
  );
  await expect(area.locator("li > svg")).toHaveCount(5);
  await expect(area.locator("summary").first()).toContainText("Codex");
  const agents = area.getByRole("button", { name: "Show all 6" }).last();
  await agents.press("Enter");
  await expect(area.locator("li > svg")).toHaveCount(6);
  const close = area.getByRole("button", { name: "Show fewer" }).last();
  await expect(close).toBeFocused();
  await close.press("Enter");
  await expect(agents).toBeFocused();
  expect((await chart.boundingBox())!.width).toBe(
    (await area.locator("li > svg").first().boundingBox())!.width,
  );
  await expect(area).toContainText("Working · 4h 00m");
  await expect(area).toContainText("Waiting · 2h 00m");
  await expect(area).toContainText("No observations · 2h 00m");
  await area.locator("summary").first().press("Enter");
  await expect(area.getByText("Waiting · 02:00:00 – 02:30:00").first()).toBeVisible();
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectNoHorizontalScroll(page);
    expect(await scanAccessibility(page)).toEqual([]);
  }
  await agents.click();
  const summary = area.locator("summary").last();
  await summary.press("Enter");
  await expect(area.locator("details[open]")).toHaveCount(2);
  const updated = page.waitForResponse(p.api + "/herdr-history?*");
  await resume(page);
  await (await updated).finished();
  await expect(area.locator("li > svg")).toHaveCount(6);
  await expect(area.locator("details[open]")).toHaveCount(2);
  await expect(summary).toBeFocused();
  await page.route(
    p.api + "/herdr-history?*",
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 },
  );
  await resume(page);
  await expect(area).toContainText("Could not load agent history.");
  await expect(area.getByRole("heading", { name: "Daily activity" })).toBeFocused();
  await resume(page);
  await expect(area.locator("details[open]")).toHaveCount(2);
  await expect(summary).toBeFocused();
  await button(page, "Previous day").click();
  await button(page, "Next day").click();
  await expect(area.locator("li > svg")).toHaveCount(5);
  await expect(area.locator("details[open]")).toHaveCount(0);
  await expect(area.getByRole("link").and(page.locator("li a"))).toHaveCount(6);
  const fifth = area.locator("summary").filter({ hasText: "Device 4" });
  await fifth.focus();
  allLanes.unshift(allLanes.pop()!);
  await resume(page);
  await expect(area.locator("li > svg")).toHaveCount(6);
  await expect(fifth).toBeFocused();
  await expect(area.locator("summary").last()).toBeFocused();
  await expect(area.getByRole("button", { name: "Show fewer" })).toBeVisible();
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
    await overviewClock(page, "2026-11-04T12:00Z");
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
    await openDay(page);
    const link = daily(page).getByRole("link", { name: /Across nights/ });
    await expect(daily(page)).toContainText(hours + " hours");
    await expect(link).toContainText(hours + "h 00m");
    await expect(link).toContainText("Only this day is included.");
    await expect(link).toContainText(
      hours === 23 ? "00:00:00 GMT-5 – 00:00:00 GMT-4" : "00:00:00 GMT-4 – 00:00:00 GMT-5",
    );
    const chart = daily(page).locator("svg:has(rect)");
    await expect(chart.locator("line")).toHaveCount(0);
    await expect(chart.locator("rect")).toHaveAttribute("x", "0");
    await expect(chart.locator("path")).toHaveCount(hours + 1);
    expect((await chart.locator("rect").boundingBox())!.width).toBeCloseTo(
      (await chart.boundingBox())!.width - 2,
    );
  });
}

test("rapid day changes discard late replies and an old selection makes no automatic reads", async ({
  page,
}) => {
  const p = await personal(page);
  await overviewClock(page, "2026-10-15T12:00Z");
  const pending = gate(),
    seen = gate();
  let reads = 0,
    todayReads = 0;
  await page.route(p.api + "/work-history/search", async (route) => {
    const { from } = route.request().postDataJSON();
    if (from === "2026-10-15") todayReads++;
    else reads++;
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
  // Record the request without opening the browser's native picker.
  await day(page).evaluate((input: HTMLInputElement) => {
    input.showPicker = () => {
      input.dataset.opened = String(Number(input.dataset.opened || 0) + 1);
    };
  });
  await button(page, "Open calendar for Today, Oct 15").click();
  await expect(day(page)).toHaveAttribute("data-opened", "1");
  await button(page, "Previous day").press("Tab");
  await expect(day(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(day(page)).toHaveAttribute("data-opened", "2");
  const chart = daily(page).locator("svg:has(rect)");
  await expect(chart.locator("line")).toHaveCount(1);
  await expect(chart.locator("rect")).toHaveAttribute("width", "3");
  await openDay(page);
  await expect(daily(page).getByRole("link").and(page.locator("li a"))).toContainText("1m");
  await button(page, "Previous day").press("Enter");
  await seen.wait;
  await button(page, "Previous day").press("Enter");
  await expect(daily(page)).toContainText("Survey 2026-10-13");
  await expect(chart.locator("line")).toHaveCount(0);
  pending.open();
  await expect(daily(page)).toContainText("Some agent data is missing");
  await expect(daily(page)).toContainText("Some sessions may be missing");
  await expect(daily(page)).toContainText("Waiting · Unknown");
  await expect(daily(page)).toContainText("Working · 5m");
  await expect(daily(page)).toContainText("exact observations are unavailable");
  const n = reads;
  const fresh = page.waitForResponse(p.api + "/daily-work?*");
  await resume(page);
  await fresh;
  await expect(daily(page)).toContainText("Survey 2026-10-13");
  expect(reads).toBe(n);
  expect(todayReads).toBe(2);
  await day(page).fill("2024-01-01");
  await expect(daily(page)).toContainText("last 13 months");
  await expect(daily(page)).toContainText("Survey 2024-01-01");
  expect(reads).toBe(n + 1);
});

test("one monthly response powers both charts, billing groups and the keyboard table", async ({
  page,
}) => {
  const p = await personal(page);
  await overviewClock(page, "2026-03-05T12:00Z");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload();
  await expect(month(page)).toHaveValue("2026-03");
  await openPicker(page);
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
  await expect(ring(page)).toContainText("Loading…");
  await expect(daily(page)).toContainText("No saved work");
  held.open();
  await expect(bars(page)).toContainText("Could not load monthly work.");
  await expect(ring(page)).toContainText("Could not load monthly work.");
  await bars(page).getByRole("button", { name: "Try again" }).press("Enter");
  await expect(ring(page)).toContainText("1h 18m");
  await expect(ring(page).locator("svg[viewBox] > circle")).toHaveCount(6);
  await expect(ring(page).locator("svg[viewBox] > circle").first()).toHaveClass(/a54908/);
  await expect(bars(page).locator("rect")).toHaveCount(6);
  await expect(bars(page).locator("rect").last()).toHaveAttribute("width", "26");
  await expect(bars(page).locator("rect").last()).toHaveCSS("clip-path", /round/);
  await expect(ring(page).locator("li rect").first()).toHaveAttribute("rx", "2");
  await expect(bars(page).locator("rect").first()).toHaveClass(/a54908/);
  await expect(ring(page)).toContainText("Other projects28m 35.9%");
  await expect(ring(page)).toContainText("Harbour 9 · Archived");
  const names = await ring(page).locator("li > span[title]:first-of-type").allTextContents();
  expect(new Set(names).size).toBe(6);
  await expect(picker(page)).toHaveText("February 2026");
  await expect(bars(page)).toContainText("Total time · 1h 18m");
  await expect(bars(page).getByRole("table")).toBeHidden();
  const days = bars(page).locator("button[title]");
  await expect(days).toHaveCount(28);
  await days.first().press("ArrowRight");
  await expect(days.nth(1)).toBeFocused();
  await days.nth(1).press("ArrowLeft");
  await expect(days.first()).toHaveAccessibleName(/Feb 1 · 1h 18m/);
  await bars(page).locator("summary").press("Enter");
  const fills = await bars(page)
    .locator("rect")
    .evaluateAll((els) => els.slice(0, 5).map((el) => el.getAttribute("fill")));
  expect(new Set(fills).size).toBe(5);
  const stack = await bars(page)
    .locator("rect")
    .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
  expect(stack.slice(1).every((b, i) => b.bottom < stack[i].top)).toBe(true);
  expect(
    await ring(page)
      .locator("svg[viewBox] > circle")
      .evaluateAll((nodes) =>
        nodes.reduce((sum, node) => sum + parseFloat(node.getAttribute("stroke-dasharray")!), 0),
      ),
  ).toBeLessThan(100);
  for (const [i, fill] of fills.entries()) {
    await expect(ring(page).locator("svg[viewBox] > circle").nth(i)).toHaveAttribute(
      "stroke",
      fill!.replace("-bar", "-ring"),
    );
    for (const card of [ring(page), bars(page)])
      await expect(card.locator("li svg > :is(circle,rect)").nth(i)).toHaveAttribute(
        "fill",
        fill!.replace("-bar", ""),
      );
  }
  for (const tick of ["0h", "20m", "40m", "1h", "1h 20m"])
    await expect(bars(page).getByText(tick, { exact: true })).toBeVisible();
  await expect(bars(page).locator('[aria-current="date"]')).toHaveCount(0);
  const lastDay = bars(page).locator("span").filter({ hasText: /^28$/ });
  await expect(lastDay).toBeVisible();
  expect(
    await lastDay.evaluate((el) => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight)),
  ).toBe(true);
  await expect(bars(page).getByRole("table")).toContainText("Other projects · 28m");
  const legend = bars(page).getByRole("list", { name: "Billing legend" });
  await expect(legend).toHaveCount(0);
  await bars(page).getByRole("button", { name: "Billable", exact: true }).press("Enter");
  await expect(legend.locator("li")).toHaveText(["Billable", "Not billable", "No decision"]);
  await expect(legend.locator("li span").nth(1)).toHaveClass(/text-zinc-500/);
  await expect(bars(page).locator("details li svg").nth(1)).toHaveClass(/text-zinc-500/);
  await expect(bars(page).getByRole("button", { name: "Billable", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(bars(page).locator("rect")).toHaveCount(3);
  await expect(bars(page).getByRole("table")).toContainText("No decision · 8m");
  await expect(bars(page).getByRole("table")).toContainText("Not billable · 10m");
  await expect(bars(page).getByRole("table")).toContainText("Billable · 1h 00m");
  await expect(ring(page)).toContainText("1h 18m");
  await expectNoHorizontalScroll(page);
  const refresh = page.waitForResponse(p.api + "/daily-work?*");
  await resume(page);
  await refresh;
  expect(attempts).toBe(2);
  await openPicker(page);
  await button(page, "Next month").press("Enter");
  await expect(ring(page)).toContainText("No project time");
  await expect(bars(page)).toContainText("No saved work this month.");
});

test("typing a day and month keeps temporary values across reads and requests only complete dates", async ({
  page,
}) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  await overviewClock(page, "2027-01-01T12:00Z");
  await page.reload();
  await expect(daily(page)).toContainText("No saved work");
  await expect(ring(page)).toContainText("No project time");
  const dates: string[] = [],
    months: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/work-history/search")) dates.push(r.postDataJSON().from);
    if (r.url().includes("/daily-work?")) months.push(new URL(r.url()).searchParams.get("from")!);
  });
  await button(page, "Previous day").press("Tab");
  await page.keyboard.type("12312");
  await expect(day(page)).toHaveValue("0002-12-31");
  const returned = page.waitForResponse(p.api + "/work-history/search");
  await resume(page);
  await (await returned).finished();
  await expect(day(page)).toHaveValue("0002-12-31");
  await page.keyboard.type("026");
  await page.keyboard.press("Tab");
  await expect(day(page)).toHaveValue("2026-12-31");
  await expect.poll(() => dates).toEqual(["2027-01-01", "2026-12-31"]);
  await expect(ring(page)).toContainText("No project time");
  months.length = 0;
  await openPicker(page);
  await button(page, "Previous month").press("Tab");
  await page.keyboard.type("12");
  await expect(month(page)).toHaveValue("2027-12");
  await page.keyboard.press("Tab");
  await page.keyboard.type("202");
  await expect(month(page)).toHaveValue("0202-12");
  await page.keyboard.type("6");
  await page.keyboard.press("Tab");
  await expect(month(page)).toHaveValue("2026-12");
  await expect.poll(() => months).toEqual(["2026-12-01"]);
  for (const [field, chosen, future] of [
    [day(page), "2026-12-31", "2027-01-02"],
    [month(page), "2026-12", "2027-02"],
  ] as const) {
    if ((await field.getAttribute("type")) === "month") await openPicker(page);
    await field.focus();
    await field.fill("");
    await expect(field).toHaveValue("");
    await field.press("Escape");
    await expect(field).toHaveValue(chosen);
    if ((await field.getAttribute("type")) === "month") await openPicker(page);
    await field.fill(future);
    await expect(field).toHaveValue(future);
    await field.blur();
    await expect(field).toHaveValue(chosen);
    await field.fill("");
    await field.blur();
    await expect(field).toHaveValue(chosen);
  }
  expect(dates).toEqual(["2027-01-01", "2026-12-31"]);
  expect(months).toEqual(["2026-12-01"]);
  await button(page, "Previous day").press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.type("19");
  await expect(day(page)).toHaveValue("0019-12-31");
  // Chromium tabs through the date picker button before leaving the field.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(button(page, "Next day")).toBeFocused();
  await expect(day(page)).toHaveValue("2026-12-31");
  expect(dates).toEqual(["2027-01-01", "2026-12-31"]);
  for (const [field, unit, chosen, old, min, next] of [
    [day(page), "day", "2026-12-31", "1969-12-31", "1970-01-01", "1970-01-02"],
    [month(page), "month", "2026-12", "1969-12", "1970-01", "1970-02"],
  ] as const) {
    await expect(field).toHaveAttribute("min", min);
    if ((await field.getAttribute("type")) === "month") await openPicker(page);
    await field.focus();
    await field.fill(old);
    await expect(field).toHaveValue(old);
    await field.blur();
    await expect(field).toHaveValue(chosen);
    await field.fill(next);
    await button(page, "Previous " + unit).click();
    await expect(field).toHaveValue(min);
    await expect(button(page, "Previous " + unit)).toBeDisabled();
  }
  expect(dates).toEqual(["2027-01-01", "2026-12-31", "1970-01-02", "1970-01-01"]);
  await expect.poll(() => months).toEqual(["2026-12-01", "1970-02-01", "1970-01-01"]);
});

test("a day shows each interval duration and keeps the session total in its link", async ({
  page,
}) => {
  const p = await personal(page);
  await page.setViewportSize({ width: 1550, height: 950 });
  await overviewClock(page, "2026-12-04T12:00Z");
  const date = "2026-12-03";
  const at = (hour: string) => date + "T" + hour + ":00:00Z";
  const session = {
    id: randomUUID(),
    project: { id: p.id, name: "Coast" },
    kind: "session",
    description: "Survey",
    intervalCount: 2,
    startedAt: at("09"),
    endedAt: at("13"),
    workedSeconds: 10800,
    inRangeSeconds: 10800,
  };
  await page.route(p.api + "/work-history/search", (route) =>
    route.request().postDataJSON().from !== date
      ? route.continue()
      : route.fulfill({
          json: {
            data: {
              timeZone: "UTC",
              from: date,
              to: date,
              items: [session],
              totals: { rows: 1, inRangeSeconds: 10800 },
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
            { startsAt: at("09"), endsAt: at("10") },
            { startsAt: at("11"), endsAt: at("13") },
          ],
        },
      },
    }),
  );
  await page.reload();
  await expect(day(page)).toHaveValue("2026-12-04");
  await day(page).fill(date);
  await openDay(page);
  await expect(daily(page).getByRole("link").and(page.locator("li a"))).toContainText("3h 00m");
  await expect(daily(page).locator("foreignObject")).toHaveText([/Survey1h 00m$/, /Survey2h 00m$/]);
});

test("Havana keeps server totals when the browser omits the second midnight hour", async ({
  page,
}) => {
  const p = await personal(page);
  const zone = "America/Havana",
    date = "2026-11-01";
  await setE2eTimeZone(owner.email, zone);
  await overviewClock(page, "2026-11-04T12:00Z");
  const items = [
    ["00:05", "00:15", "-04:00"],
    ["00:05", "00:15", "-05:00"],
    ["23:10", "23:40", "-05:00"],
  ].map(([start, end, offset], i) => ({
    id: randomUUID(),
    project: { id: p.id, name: "Harbour" },
    kind: "entry",
    description: "Survey " + i,
    intervalCount: 1,
    startedAt: new Date(date + "T" + start + ":00" + offset),
    endedAt: new Date(date + "T" + end + ":00" + offset),
    inRangeSeconds: i === 2 ? 1800 : 600,
  }));
  await page.route(p.api + "/work-history/search", (route) =>
    route.request().postDataJSON().from !== date
      ? route.continue()
      : route.fulfill({
          json: {
            data: {
              timeZone: zone,
              from: date,
              to: date,
              items,
              totals: { rows: 3, inRangeSeconds: 3000 },
            },
          },
        }),
  );
  await page.reload();
  await expect(day(page)).toHaveValue("2026-11-04");
  await day(page).fill(date);
  const area = daily(page);
  await expect(area).toContainText("Saved work · 50m");
  await openDay(page);
  await expect(area.getByRole("link").and(page.locator("li a"))).toHaveText([/10m/, /10m/, /30m/]);
  await expect(area).not.toContainText(/crosses midnight|intervals are unavailable/);
  // A browser with updated zone rules can draw all three intervals.
  const repeated = await page.evaluate(
    (zone) =>
      new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit" }).format(
        new Date("2026-11-01T05:05Z"),
      ) === "00",
    zone,
  );
  if (repeated) {
    await expect(area).toContainText("25 hours");
    await expect(area.locator("rect")).toHaveCount(3);
  } else {
    await expect(area).toContainText("browser and the server use different rules");
    await expect(area).not.toContainText("24 hours");
    await expect(
      area
        .locator("svg:has(rect),svg:has(path)")
        .and(area.locator("svg:not(button svg,h3 svg,[data-key] svg,a[href$='/github'] svg)")),
    ).toHaveCount(0);
  }
});

test("an external stop keeps open reports and restores the focused work link until its row disappears", async ({
  page,
}) => {
  const p = await personal(page);
  const now = new Date();
  const east = now.getUTCHours() < 10;
  await setE2eTimeZone(owner.email, east ? "Pacific/Kiritimati" : "UTC");
  now.setUTCHours(east ? -14 : 0, 0, 0, 0);
  const ids = Array.from({ length: 8 }, () => randomUUID());
  await withTestDatabase(async (db) => {
    for (const [index, id] of ids.entries()) {
      const start = +now + index * 3600000;
      await db.query(
        'INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt",description) VALUES($1,$2,$3,gen_random_uuid(),$4,$5,false,now(),$6)',
        [id, p.workspaceId, p.id, new Date(start), new Date(start + 60000), "Activity " + index],
      );
    }
  });
  expect(
    (
      await page.request.patch(p.api + "/timer", {
        headers: { origin: BASE_URL },
        data: { action: "start", projectId: p.id, revision: 0, requestKey: randomUUID() },
      })
    ).ok(),
  ).toBe(true);
  await page.reload();
  await expect(region(page, "Your timer")).toContainText("Active session");
  await openDay(page);
  await button(page, "Show all 8").click();
  const table = bars(page).getByRole("table");
  await bars(page).locator("summary").press("Enter");
  await expect(table).toBeVisible();
  const last = daily(page).getByRole("link", { name: /Activity 7/ });
  await last.focus();
  const other = await page.context().newPage();
  await other.goto(p.root + "/time");
  await expect(region(other, "Your timer").getByRole("timer")).not.toHaveText("00:00:00");
  await button(other, "Stop").click();
  await expect(region(other, "Your timer")).toContainText("Timer stopped.");
  await resume(page);
  await expect(region(page, "Your timer")).toContainText("Ready to track");
  await expect(daily(page).locator("rect")).toHaveCount(9);
  await expect(daily(page).getByRole("link").and(page.locator("li a"))).toHaveCount(9);
  await expect(last).toBeFocused();
  await expect(table).toBeVisible();
  await other.close();
  await withTestDatabase(async (db) => {
    await db.query('DELETE FROM "TimeEntry" WHERE id=$1', [ids[7]]);
  });
  await resume(page);
  await expect(last).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Daily activity" })).toBeFocused();
  await expect(daily(page).getByRole("link").and(page.locator("li a"))).toHaveCount(8);
  await openPicker(page);
  await button(page, "Previous month").click();
  await button(page, "Next month").click();
  await expect(bars(page).locator("summary")).toBeVisible();
  await expect(table).toBeHidden();
});

test("the month menu follows the control and changes both charts and Daily values", async ({
  page,
}) => {
  const p = await personal(page);
  await overviewClock(page, "2026-03-05T12:00Z");
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
      VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),'2026-01-02 12:00','2026-01-02 12:11',false,now()),
      (gen_random_uuid(),$1,$2,gen_random_uuid(),'2026-02-02 12:00','2026-02-02 12:12',false,now())`,
      [p.workspaceId, p.id],
    );
  });
  await page.reload();
  await expect(ring(page)).toContainText("No project time");
  for (const [width, monthName, time] of [
    [1440, "Feb", "12m"],
    [390, "Jan", "11m"],
  ] as const) {
    const height = width === 1440 ? 1000 : 844;
    await page.setViewportSize({ width, height });
    await picker(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
    await openPicker(page);
    const menu = page.locator("#month-picker");
    await expect
      .poll(async () => {
        const a = (await picker(page).boundingBox())!,
          b = (await menu.boundingBox())!;
        return (
          b.x >= 0 &&
          b.y >= 0 &&
          b.x + b.width <= width &&
          b.y + b.height <= height &&
          Math.abs(a.x + a.width - b.x - b.width) < 2 &&
          Math.abs(
            (a.y + a.height + b.height + 8 <= height
              ? b.y - a.y - a.height
              : a.y - b.y - b.height) - 4,
          ) < 2
        );
      })
      .toBe(true);
    if (width === 390) {
      await page.keyboard.press("Tab");
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(picker(page)).not.toBeInViewport();
      await expect(menu).toBeHidden();
      await picker(page).evaluate((el) => el.scrollIntoView({ block: "center" }));
      await openPicker(page);
    }
    await button(page, monthName).click();
    await expect(menu).toBeHidden();
    await expect(ring(page).locator("strong")).toContainText(time);
    await expect(bars(page).locator("button[title]").nth(1)).toHaveAccessibleName(
      new RegExp(monthName + " 2 · " + time),
    );
    const summary = bars(page).locator("summary");
    expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await summary.press("Enter");
    await expect(bars(page).getByRole("table").getByRole("row").nth(2)).toContainText(time);
    await button(page, "Billable").click();
    await expect(bars(page).getByRole("list", { name: "Billing legend" }).locator("li")).toHaveText(
      ["Billable", "Not billable"],
    );
    await expect(bars(page)).not.toContainText("No decision");
  }
});

test("double text leaves room for names and totals, and tiny shares stay visible", async ({
  page,
}) => {
  const p = await personal(page, "Atlas");
  await setE2eTimeZone(owner.email, "UTC");
  await overviewClock(page, "2026-03-05T12:00Z");
  await withTestDatabase(async (db) => {
    for (let i = 0; i < 5; i++) {
      const id = i ? randomUUID() : p.id;
      if (i)
        await db.query(
          'INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt") VALUES($1,$2,$3,gen_random_uuid(),now())',
          [id, p.workspaceId, "Ocean mapping " + i],
        );
      for (const [month, seconds] of [
        [1, 3725],
        [2, i ? 2 : 28800],
      ] as const) {
        if (month === 2 && i > 1) continue;
        const start = Date.UTC(2026, month - 1, 4, 8 + i * (month === 1 ? 2 : 9));
        await db.query(
          'INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt") VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),$3,$4,false,now())',
          [p.workspaceId, id, new Date(start), new Date(start + seconds * 1000)],
        );
      }
    }
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.reload();
  await expect(month(page)).toHaveValue("2026-03");
  await openPicker(page);
  await month(page).fill("2026-02");
  await expect(ring(page).locator("li")).toHaveText([/8h 00m >99.9%/, /<1m <0.1%/]);
  await expect(bars(page)).toContainText("8h 00m 2s");
  const tiny = bars(page).locator("rect").last();
  expect((await tiny.boundingBox())!.height).toBeGreaterThanOrEqual(1.95);
  const arc = ring(page).locator("svg[viewBox] > circle").last();
  expect(
    await arc.evaluate(
      (el) =>
        (parseFloat(el.getAttribute("stroke-dasharray")!) / 100) *
        Math.PI *
        el.getBoundingClientRect().width,
    ),
  ).toBeGreaterThanOrEqual(2);
  await month(page).fill("2026-01");
  const total = ring(page).locator("strong");
  await expect(total).toHaveText("5h 10mTotal time");
  await bars(page).locator("summary").press("Enter");
  await expect(bars(page)).toContainText("Total time · 5h 10m 25s");
  await page.evaluate(() => (document.documentElement.style.fontSize = "32px"));
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const card of [bars(page), ring(page)]) {
      const names = card.locator("li > span[title]:first-of-type");
      await expect(names).toHaveCount(5);
      expect(
        await names.evaluateAll((nodes) =>
          nodes.every(
            (el) =>
              el.clientWidth >= 60 &&
              el.getBoundingClientRect().bottom <=
                el.nextElementSibling!.getBoundingClientRect().top,
          ),
        ),
      ).toBe(true);
    }
    const chart = (await ring(page).locator("svg[viewBox]").boundingBox())!;
    expect((await total.boundingBox())!.y).toBeGreaterThan(chart.y + chart.height);
    await expectNoHorizontalScroll(page);
  }
});

test("six paused sessions refresh when an interval moves without a change to the work history row", async ({
  page,
}) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  const date = "2026-03-05";
  await overviewClock(page, date + "T12:00Z");
  const at = (i: number, m: number) =>
    new Date(Date.parse(date + "T01:00Z") + (i * 60 + m) * 60000).toISOString();
  const items = Array.from({ length: 6 }, (_, i) => ({
    id: randomUUID(),
    project: { id: p.id, name: "Coast" },
    kind: "session",
    description: "Survey " + i,
    intervalCount: 3,
    startedAt: at(i, 0),
    endedAt: at(i, 50),
    workedSeconds: 1800,
    inRangeSeconds: 1800,
  }));
  await page.route(p.api + "/work-history/search", (route) =>
    route.fulfill({
      json: {
        data: {
          timeZone: "UTC",
          from: date,
          to: date,
          items,
          totals: { rows: 6, inRangeSeconds: 10800 },
        },
      },
    }),
  );
  const reads = items.map(() => 0);
  let moved = false;
  for (const [i, item] of items.entries()) {
    await page.route(p.project + "/completed-timer-sessions/" + item.id, (route) => {
      reads[i] = reads[i]! + 1;
      const intervals = [0, moved && i === 0 ? 25 : 20, 40].map((m) => ({
        startsAt: at(i, m),
        endsAt: at(i, m + 10),
      }));
      return route.fulfill({ json: { data: { ...item, intervals } } });
    });
  }
  await page.reload();
  await openDay(page);
  const first = daily(page).getByRole("link").and(page.locator("li a")).first();
  await expect(first).toContainText("01:20:00 – 01:30:00");
  const check = async (n: number) => expect.poll(() => reads).toEqual(items.map(() => n));
  await check(1);
  await page.clock.fastForward(60000);
  await check(2);
  await resume(page);
  await check(3);
  moved = true;
  await page.clock.fastForward(60000);
  await check(4);
  await expect(first).toContainText("01:25:00 – 01:35:00");
  await expect(daily(page)).toContainText("Saved work · 3h 00m");
});

test("moving left from a partial year never selects the padded year", async ({ page }) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  await overviewClock(page, "2027-01-01T12:00Z");
  await withTestDatabase(async (db) => {
    for (const date of ["2026-11-30", "2026-12-30", "2026-12-31"])
      await db.query(
        'INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt") VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),$3,$4,false,now())',
        [p.workspaceId, p.id, date + "T08:00Z", date + "T09:00Z"],
      );
  });
  await page.reload();
  await expect(day(page)).toHaveValue("2027-01-01");
  await button(page, "Previous day").click();
  await openPicker(page);
  await button(page, "Previous month").click();
  await expect(daily(page)).toContainText("Saved work · 1h 00m");
  await expect(picker(page)).toHaveText("December 2026");
  await expect(bars(page)).toContainText("Total time · 2h 00m");
  const reads: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/work-history/search") || r.url().includes("/daily-work?"))
      reads.push(r.url());
  });
  for (const [field, unit, partial, chosen] of [
    [day(page), "day", "0020-12-30", "2026-12-31"],
    [month(page), "month", "0020-11", "2026-12"],
  ] as const) {
    if (unit === "month") await openPicker(page);
    await button(page, "Previous " + unit).press("Tab");
    if (unit === "day") await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.type("20");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowDown");
    await expect(field).toHaveValue(partial);
    if (unit === "day") await field.press("Escape");
    await field.blur();
    await expect(field).toHaveValue(chosen);
  }
  await expect(daily(page)).toContainText("Saved work · 1h 00m");
  await expect(picker(page)).toHaveText("December 2026");
  await expect(bars(page)).toContainText("Total time · 2h 00m");
  expect(reads).toEqual([]);
});

test("an earlier entry keeps the sixth link focused in the expanded list", async ({ page }) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  await overviewClock(page, "2026-03-05T12:00Z");
  const insert = async (clock: string) =>
    withTestDatabase(async (db) => {
      const start = Date.parse("2026-03-05T" + clock + "Z");
      await db.query(
        'INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt") VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),$3,$4,false,now())',
        [p.workspaceId, p.id, new Date(start), new Date(start + 60000)],
      );
    });
  for (let i = 1; i <= 6; i++) await insert("0" + i + ":00");
  await page.reload();
  await openDay(page);
  const links = daily(page).getByRole("link").and(page.locator("li a"));
  await expect(links).toHaveCount(6);
  const target = links.filter({ hasText: "06:00:00" });
  await target.focus();
  await insert("00:01");
  await resume(page);
  await expect(daily(page)).toContainText("Saved work · 7m");
  await expect(links).toHaveCount(7);
  await expect(target).toBeFocused();
  await expect(links.last()).toBeFocused();
  await expect(button(page, "Show fewer")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(button(page, "Show fewer")).toBeFocused();
  await button(page, "Show fewer").press("Enter");
  await expect(links).toHaveCount(6);
  await expect(button(page, "Show all 7")).toBeFocused();
});

test("a correction across midnight retries the day and inconsistent starts keep Try again", async ({
  page,
}) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  await overviewClock(page, "2026-12-04T12:00Z");
  const date = "2026-12-03";
  const at = (clock: string) =>
    (clock.startsWith("00") ? "2026-12-04" : date) + "T" + clock + ":00Z";
  const id = randomUUID();
  let histories = 0,
    details = 0,
    wrongStart = false;
  await page.route(p.api + "/work-history/search", (route) => {
    if (route.request().postDataJSON().from !== date) return route.continue();
    const corrected = ++histories > 1;
    const item = {
      id,
      project: { id: p.id, name: "Coast" },
      kind: "session",
      description: "Survey",
      intervalCount: 2,
      startedAt: new Date(at("08:00")),
      endedAt: new Date(at(corrected ? "00:30" : "00:00")),
      workedSeconds: 7200,
      inRangeSeconds: corrected ? 5400 : 7200,
    };
    const items = [item];
    // Even a second row with a different clipped total cannot prove a clock change yet.
    if (wrongStart)
      items.push({
        ...item,
        id: randomUUID(),
        description: "Late work",
        intervalCount: 1,
        startedAt: new Date(at("23:15")),
        endedAt: new Date(at("00:15")),
        workedSeconds: 3600,
        inRangeSeconds: 3600,
      });
    const inRangeSeconds = items.reduce((sum, row) => sum + row.inRangeSeconds, 0);
    return route.fulfill({
      json: {
        data: {
          timeZone: "UTC",
          from: date,
          to: date,
          items,
          totals: { rows: items.length, inRangeSeconds },
        },
      },
    });
  });
  await page.route(p.project + "/completed-timer-sessions/" + id, (route) => {
    details++;
    const intervals = [
      { startsAt: at(wrongStart ? "08:10" : "08:00"), endsAt: at(wrongStart ? "09:10" : "09:00") },
      { startsAt: at("23:30"), endsAt: at("00:30") },
    ];
    return route.fulfill({
      json: { data: { id, project: { id: p.id }, workedSeconds: 7200, intervals } },
    });
  });
  await page.reload();
  await expect(day(page)).toHaveValue("2026-12-04");
  await day(page).fill(date);
  const area = daily(page);
  await openDay(page);
  const survey = area.getByRole("link").and(page.locator("li a")).filter({ hasText: "Survey" });
  await expect(area).toContainText("Saved work · 1h 30m");
  await expect(survey).toContainText("23:30:00 – 00:00:00");
  await expect(area.locator("rect")).toHaveCount(2);
  expect([histories, details]).toEqual([2, 2]);
  wrongStart = true;
  await button(page, "Next day").click();
  await button(page, "Previous day").click();
  await expect(survey).toContainText("intervals are unavailable");
  await expect(area).not.toContainText("clock change");
  await expect(area.locator("rect")).toHaveCount(0);
  expect([histories, details]).toEqual([4, 4]);
  wrongStart = false;
  await area.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(survey).toContainText("08:00:00 – 09:00:00");
  await expect(area.locator("rect")).toHaveCount(2);
  expect([histories, details]).toEqual([5, 5]);
});

test("adjacent seconds and simultaneous work stay visible on an eight-hour scale", async ({
  page,
}) => {
  const p = await personal(page);
  await overviewClock(page, "2026-12-04T12:00Z");
  await setE2eTimeZone(owner.email, "UTC");
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt",description)
    SELECT gen_random_uuid(),$1,$2,gen_random_uuid(),t,t+interval '1 second',false,now(),'Brief'
    FROM (SELECT '2026-12-03T08:00Z'::timestamptz+n*interval '1 second' t FROM unnest(ARRAY[0,0,1]) n) parts`,
      [p.workspaceId, p.id],
    ),
  );
  await page.reload();
  await button(page, "Previous day").press("Enter");
  const work = daily(page).getByRole("group", { name: "Saved intervals" });
  await expect(work.locator("rect")).toHaveCount(3);
  await expect(work.locator("path")).toHaveCount(9);
  const blocks = await work
    .locator("rect")
    .evaluateAll((nodes) => nodes.map((el) => el.getBoundingClientRect().toJSON()));
  expect(blocks.every((b) => b.width >= 3)).toBe(true);
  expect(new Set(blocks.map((b) => b.y)).size).toBe(3);
  await openDay(page);
  await expect(daily(page).getByRole("link").and(page.locator("li a"))).toHaveCount(3);
});

test("only today's confirmed running interval grows and all totals exclude it", async ({
  page,
}) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  const setServerTime = await overviewClock(page, "2026-10-15T12:15:00Z");
  await page.setViewportSize({ width: 1440, height: 940 });
  let state = "running",
    revision = 1;
  let serverNow = "2026-10-15T12:15:00Z";
  let since = "2026-10-15T10:00:00Z";
  const api = p.api + "/timer";
  await page.route(api, (route) => {
    if (route.request().method() === "PATCH") {
      const { action } = route.request().postDataJSON();
      state = action === "pause" ? "paused" : action === "stop" ? "idle" : "running";
      revision++;
    }
    const idle = state === "idle";
    return route.fulfill({
      json: {
        data: {
          state,
          revision,
          serverNow,
          runningSince: state === "running" ? since : null,
          recordedSeconds: 0,
          projectId: idle ? null : p.id,
          projectName: idle ? null : "Coastal survey",
          projectColor: idle ? null : "mint",
          task: idle ? null : { id: p.id, title: "Check maps" },
          description: null,
        },
      },
    });
  });
  await page.goto("/app");
  const area = daily(page);
  const live = area.locator("[data-running]");
  const block = live.locator("rect");
  await expect(live.locator("foreignObject")).toHaveText("Coastal surveyCheck mapsRunning");
  await expect(live).toHaveClass(/086c54/);
  await expect(block).toHaveAttribute("stroke", "currentColor");
  await expect(block).toHaveAttribute("rx", "4");
  await expect(block).not.toHaveCSS("fill", "rgb(0, 0, 0)");
  const width = async () => Number(await block.getAttribute("width"));
  const first = await width();
  await page.clock.fastForward(30000);
  await expect.poll(width).toBeGreaterThan(first);
  await expect(area).toContainText("0m");
  const figures = region(page, "Time and earnings");
  await expect(figures).toContainText("0 records · 1 active");
  await expect(figures.locator("dd:nth-of-type(1)")).toHaveText([
    "0m",
    "0m",
    "0m",
    "0m",
    "No amounts reported",
  ]);
  await expect(ring(page)).toContainText("No project time");
  await button(page, "Previous day").click();
  await expect(live).toHaveCount(0);
  await expect(figures).toContainText("0 records · 1 active");
  await button(page, "Next day").click();
  await expect(live).toHaveCount(1);
  // The repeated server time must not erase the 30 seconds that elapsed.
  await expect(page.getByRole("timer")).toHaveText(/02:15:3\d/);
  await page.route(api, (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await button(page, "Reload timer").click();
  await expect(region(page, "Your timer")).toContainText("Could not read the timer");
  await expect(live).toHaveCount(0);
  await button(page, "Reload timer").click();
  await expect(live).toHaveCount(1);
  await page.route(api, (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await resume(page);
  await expect(page.getByText("Could not load the timer.", { exact: false })).toBeVisible();
  await expect(live).toHaveCount(0);
  await button(page, "Try again").click();
  await expect(live).toHaveCount(1);
  const delayed = gate(),
    seen = gate();
  await page.route(
    api,
    async (route) => {
      seen.open();
      await delayed.wait;
      await route.fulfill({
        json: {
          data: {
            state: "running",
            revision: 1,
            projectId: p.id,
            projectName: "Old",
            runningSince: since,
            serverNow: since,
            recordedSeconds: 0,
            task: null,
            description: null,
          },
        },
      });
    },
    { times: 1 },
  );
  await resume(page);
  await seen.wait;
  await expect(live).toHaveCount(0);
  await button(page, "Pause").click();
  await expect(button(page, "Resume")).toBeVisible();
  delayed.open();
  await expect(live).toHaveCount(0);
  since = "2026-10-15T11:10:00Z";
  serverNow = "2026-10-15T23:59:55Z";
  await button(page, "Resume").click();
  await expect(live.locator("title")).toContainText("11:10:00");
  const nextDay = gate();
  await page.route(
    api,
    async (r) => {
      await nextDay.wait;
      await r.fallback();
    },
    { times: 1 },
  );
  serverNow = "2026-10-16T00:01:00Z";
  setServerTime(serverNow);
  await page.clock.fastForward(10000);
  await expect(live).toHaveCount(0);
  nextDay.open();
  await resume(page);
  await expect(day(page)).toHaveValue("2026-10-16");
  await expect(block).toHaveAttribute("x", "0");
  await button(page, "Stop").click();
  await expect(button(page, "Start session")).toBeVisible();
  await expect(live).toHaveCount(0);
});

test("ordered agents share five rows, project colors and exact gaps at both widths", async ({
  page,
}) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  await overviewClock(page, "2026-10-15T12:15:00Z");
  const date = "2026-10-15";
  const at = (m: number) => new Date(Date.parse(date + "T08:00Z") + 60000 * m).toISOString();
  const id = randomUUID(),
    streamId = randomUUID();
  const lanes = Array.from({ length: 11 }, (_, i) => ({
    agentSessionId: randomUUID(),
    streamId,
    agentType: "codex",
    profile: { name: "Agent " + i },
    device: { id, name: "Studio" },
    marks: [],
    projects: i ? [{ id: p.id, name: "Coast", color: "mint" }] : [],
    intervals: [
      { start: at(0), end: at(1), state: "noData" },
      { start: at(1), end: at(31 + i), state: i === 9 ? "done" : i === 8 ? "idle" : "working" },
      { start: at(31 + i), end: at(75 + i), state: "noData" },
    ],
  }));
  await page.route(p.api + "/herdr-monitoring?profiles=true", (route) =>
    route.fulfill({
      json: {
        data: {
          checkedAt: at(255),
          associations: [],
          devices: [
            {
              id,
              streamId,
              coverage: "current",
              activity: { byProject: [] },
              readings: [
                {
                  agentSessionId: lanes[0]!.agentSessionId,
                  agentType: "codex",
                  status: "working",
                  observedAt: at(255),
                },
              ],
            },
          ],
        },
      },
    }),
  );
  await page.route(p.api + "/herdr-history?*", (route) =>
    route.fulfill({
      json: {
        data: {
          timeZone: "UTC",
          from: date,
          to: date,
          complete: true,
          detailAvailable: true,
          days: [{ observed: true }],
          lanes,
          totals: {
            workingMs: 18660000,
            waitingMs: 0,
            idleMs: 2280000,
            doneMs: 2340000,
            noDataMs: 29700000,
          },
        },
      },
    }),
  );
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/app");
  const area = daily(page);
  const tracks = area.getByRole("group", { name: "Agent intervals" });
  const toggle = area.getByRole("button", { name: "AI agents" });
  const first = tracks.first();
  await expect(first.locator("[title]").first()).toHaveAttribute("title", /Agent 0 · Working/);
  await expect(first.locator("[title]").first()).toHaveClass(/text-muted-foreground/);
  await expect(first.locator('[title*="No observations"]')).toHaveCount(3);
  await expect(first.locator('[title*="Agent 7 · Coast · Working"]')).toHaveCount(1);
  await expect(first.locator('[title*="Idle"],[title*="Done"]')).toHaveCount(0);
  await expect(area.getByText("1 running", { exact: true })).toHaveCSS("top", "-4px");
  await expect(button(page, "Show all 11 agents")).toBeVisible();
  await expect(area.getByText("Idle or finished")).toBeVisible();
  await toggle.focus();
  await expect(toggle).toHaveCSS("outline-offset", "-2px");
  for (const width of [768, 1024, 1180, 1200, 1440]) {
    await page.setViewportSize({ width, height: 960 });
    expect((await area.boundingBox())!.height).toBe(252);
    if (width >= 1180) expect((await area.locator("..").boundingBox())!.height).toBe(254);
    // The timer shares the row at these widths. The key moves into Show details.
    const compact = width === 1180 || width === 1200;
    if (compact) await openDay(page);
    await expect(area.getByText("Idle or finished")).toBeVisible();
    if (compact) await area.getByRole("button", { name: "Hide details" }).press("Enter");
  }
  await page.setViewportSize({ width: 700, height: 960 });
  const header = page.locator("main .page-head");
  expect((await header.locator(".page-actions a").boundingBox())!.y).toBe(
    (await header.locator(".page-actions button").boundingBox())!.y,
  );
  await page.setViewportSize({ width: 1440, height: 960 });
  await toggle.press("Enter");
  await expect(tracks).toHaveCount(6);
  await expect(tracks.nth(2).locator("[title]").first()).toHaveAttribute(
    "title",
    /Agent 10 · Coast/,
  );
  await expect(tracks.nth(2).locator("[title]").first()).toHaveClass(/086c54/);
  await expect(tracks.nth(3).locator("[title]").first()).toHaveCSS("height", "3px");
  await expect(tracks.nth(4).locator("[title]").first()).toHaveCSS("height", "3px");
  const pair = tracks.nth(1).locator("[title]");
  await expect(pair).toHaveCount(2);
  expect((await pair.first().boundingBox())!.y).toBe((await pair.last().boundingBox())!.y);
  await button(page, "Show all 11 agents").press("Enter");
  await expect(tracks).toHaveCount(12);
  await expect(tracks.locator('[title*="No observations"]')).toHaveCount(14);
  await expect(tracks.last().locator("[title]").first()).toHaveAttribute(
    "title",
    /Agent 1 · Coast/,
  );
  await toggle.click();
  await page.setViewportSize({ width: 320, height: 844 });
  const list = area.getByRole("list", { name: "Agent sessions" });
  await expect(list.locator("strong")).toHaveText(
    [0, 10, 9, 8, 7].map((i) => "Codex · Agent " + i),
  );
  await expect(list.getByText("No observations")).toHaveCount(5);
  await toggle.click();
  await expect(tracks).toHaveCount(0);
  await expect(list.getByRole("listitem")).toHaveCount(5);
  await button(page, "Show all 11 agents").click();
  await expect(list.getByRole("listitem")).toHaveCount(11);
  await expectNoHorizontalScroll(page);
  await toggle.click();
  await openDay(page);
  await expect(area.locator("summary")).toHaveCount(5);
  await expect(area.locator("summary").first()).toContainText("Agent 0");
  await expect(area.locator("summary").nth(1)).toContainText("Agent 10");
  await area.locator("summary").first().click();
  await expect(area.getByText("No observations · 08:00:00 – 08:01:00").first()).toBeVisible();
});

for (const skew of [5, -2]) {
  test(
    "a device clock offset of " + skew + " minutes cannot change the running interval",
    async ({ page }) => {
      const p = await personal(page);
      await setE2eTimeZone(owner.email, "UTC");
      await page.clock.install({ time: new Date(Date.now() + skew * 60000) });
      await page.goto("/app");
      await button(page, "Start session").click();
      await page.getByLabel("Timer project").selectOption(p.id);
      await button(page, "Start timer").click();
      const live = daily(page).locator("[data-running] title");
      await expect(page.getByRole("timer")).toHaveText("00:00:01");
      await expect(live).toHaveCount(1);
      const [start, end] = (await live.textContent())!.match(/\d\d:\d\d:\d\d/g)!;
      const seconds = (value: string) => Date.parse("2000-01-01T" + value + "Z") / 1000;
      expect(seconds(end!) - seconds(start!)).toBeLessThanOrEqual(2);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(daily(page).getByRole("list", { name: "Work intervals" })).toContainText(
        "Running",
      );
    },
  );
}

test("a repeated hour keeps both offsets in the phone list", async ({ page }) => {
  const p = await personal(page);
  await overviewClock(page, "2026-11-04T12:00Z");
  const timeZone = "America/New_York",
    date = "2026-11-01";
  await setE2eTimeZone(owner.email, timeZone);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(p.api + "/herdr-history?*date=" + date + "*", (route) =>
    route.fulfill({
      json: {
        data: {
          timeZone,
          from: date,
          to: date,
          complete: true,
          detailAvailable: true,
          days: [{ observed: true }],
          lanes: [
            {
              agentSessionId: randomUUID(),
              agentType: "codex",
              device: { id: randomUUID(), name: "Studio" },
              marks: [],
              intervals: [
                { start: date + "T05:59:50Z", end: date + "T06:00:10Z", state: "working" },
              ],
            },
          ],
          totals: { workingMs: 20000, waitingMs: 0, doneMs: 0, idleMs: 0, noDataMs: 0 },
        },
      },
    }),
  );
  await page.goto("/app");
  await day(page).fill(date);
  await expect(daily(page).getByRole("list", { name: "Agent sessions" })).toContainText(
    "01:59 GMT-4 – 01:00 GMT-5",
  );
  await expectNoHorizontalScroll(page);
});

async function startElsewhere(page: Page) {
  const p = await personal(page);
  const started = await page.request.patch(p.api + "/timer", {
    headers: { origin: BASE_URL },
    data: { action: "start", projectId: p.id, revision: 0, requestKey: randomUUID() },
  });
  expect(started.ok()).toBe(true);
  return p;
}

test("selecting today checks for a stop on another device before showing saved work", async ({
  page,
}) => {
  const p = await startElsewhere(page);
  await setE2eTimeZone(owner.email, new Date().getUTCHours() === 0 ? "Asia/Tokyo" : "UTC");
  await withTestDatabase((db) =>
    db.query(
      `UPDATE "ProjectTimer" SET "runningSince"="runningSince"-interval '20 minutes',
       "lastTransitionAt"="lastTransitionAt"-interval '20 minutes' WHERE "workspaceId"=$1`,
      [p.workspaceId],
    ),
  );
  await page.goto("/app");
  const live = daily(page).locator("[data-running]");
  const figures = region(page, "Time and earnings");
  await expect(live).toHaveCount(1);
  await expect(figures).toContainText("0 records · 1 active");
  await button(page, "Previous day").click();
  await expect(daily(page)).toContainText("No saved work on this day.");
  const stopped = await page.request.patch(p.api + "/timer", {
    headers: { origin: BASE_URL },
    data: { action: "stop", revision: 1, requestKey: randomUUID(), billable: false },
  });
  expect(stopped.ok()).toBe(true);
  const held = gate();
  await page.route(p.api + "/timer", async (route) => {
    await held.wait;
    await route.continue();
  });
  const history = page.waitForResponse(p.api + "/work-history/search");
  await button(page, "Next day").click();
  await (await history).finished();
  await expect.soft(live).toHaveCount(0);
  await expect.soft(daily(page)).toContainText("Loading saved work…");
  held.open();
  await expect(daily(page)).toContainText("You20m");
  await expect(live).toHaveCount(0);
  await expect(figures.locator("dd").first()).toHaveText("20m");
  await expect(figures.locator("dd").nth(1)).toHaveText("1 record");
});

test("selecting today includes time added on another device in both totals", async ({ page }) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  const date = new Date().toISOString().slice(0, 10);
  async function add(start: string, end: string) {
    const entry = await page.request.post(p.project + "/time-entries", {
      headers: { origin: BASE_URL },
      data: {
        creationKey: randomUUID(),
        startsAt: date + "T" + start + ":00:00Z",
        endsAt: date + "T" + end + ":00:00Z",
        billable: false,
      },
    });
    expect(entry.status()).toBe(201);
  }
  await add("01", "02");
  await page.goto("/app");
  const figures = region(page, "Time and earnings");
  await expect(figures).toContainText("1 record");
  await expect(figures.locator("dd").first()).toHaveText("1h 00m");
  await button(page, "Previous day").click();
  await expect(daily(page)).toContainText("No saved work on this day.");
  await add("02", "04");
  const held = gate();
  await page.route(p.api + "/work-history/search", async (route) => {
    await held.wait;
    await route.continue();
  });
  await button(page, "Next day").click();
  await expect.soft(daily(page)).toContainText("Loading saved work…");
  held.open();
  await expect(daily(page)).toContainText("You3h 00m");
  await expect(figures.locator("dd").first()).toHaveText("3h 00m");
  await expect(figures.locator("dd").nth(1)).toHaveText("2 records");
});

test("a late agent reply supplies data without reversing a reloaded timer", async ({ page }) => {
  const p = await startElsewhere(page);
  const held = gate(),
    seen = gate();
  await page.route(p.api + "/herdr-monitoring?profiles=true", async (route) => {
    const response = await route.fetch();
    seen.open();
    await held.wait;
    await route.fulfill({ response });
  });
  await page.goto("/app");
  await seen.wait;
  const digits = page.getByRole("timer");
  await expect(digits).toHaveText(/00:00:0[3-9]/);
  const reload = button(page, "Reload timer");
  const refreshed = page.waitForResponse(p.api + "/timer");
  await reload.click();
  await (await refreshed).finished();
  await expect(reload).toBeEnabled();
  const live = daily(page).locator("[data-running] title");
  const interval = await live.textContent();
  held.open();
  await expect(daily(page)).toContainText("Enroll a Herdr device");
  expect(await live.textContent()).toBe(interval);
  expect(await digits.textContent()).toMatch(/00:00:0[3-9]/);
});

test("a quiet minute on yesterday reads only today's totals", async ({ page }) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
    SELECT gen_random_uuid(),$1,$2,gen_random_uuid(),current_date+i*interval '1 minute',current_date+(i+1)*interval '1 minute',false,now()
    FROM generate_series(1,54) i`,
      [p.workspaceId, p.id],
    ),
  );
  await page.clock.install();
  await page.goto("/app");
  await expect(region(page, "Time and earnings")).toContainText("54 records");
  await button(page, "Previous day").click();
  await expect(daily(page)).toContainText("No saved work on this day.");
  await expect(daily(page)).toContainText("No observations");
  // Finish the delayed read for the selected day before counting the minute refresh.
  await expect(daily(page)).toContainText("Connect GitHub");
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
    VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),current_date+interval '2 hours',current_date+interval '3 hours',false,now())`,
      [p.workspaceId, p.id],
    ),
  );
  const reads: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes(p.api + "/"))
      reads.push(new URL(r.url()).pathname.slice(p.api.length + 1));
  });
  const result = page.waitForResponse(p.api + "/work-history/search");
  await page.clock.fastForward(60000);
  await (await result).finished();
  await expect(region(page, "Time and earnings")).toContainText("55 records");
  const minute = reads.splice(0);
  await button(page, "Next day").click();
  await expect(daily(page)).toContainText("Show all 55");
  expect(reads.filter((path) => path === "work-history/search")).toHaveLength(2);
  expect(minute).toContain("projects/search");
  expect(minute).not.toContain("github-activity");
  expect(minute).toHaveLength(6);
  expect(minute.filter((path) => path === "work-history/search")).toHaveLength(1);
});

test("Overview renders the server date before scripts run and corrects it across midnight", async ({
  page,
}) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  await overviewClock(page, "2026-09-10T12:00Z");
  await page.clock.setSystemTime(new Date("2026-09-11T12:00Z"));
  const held = gate();
  for (const path of ["/timer", "/herdr-monitoring?profiles=true"]) {
    await page.route(p.api + path, async (route) => {
      await held.wait;
      await route.fallback();
    });
  }
  const html = await (await page.goto("/app"))!.text();
  const today = new Date().toISOString().slice(0, 10);
  const initial = await page.evaluate((html) => {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const field = doc.querySelector<HTMLInputElement>('[aria-label="Activity day"]')!;
    return [
      doc.querySelector("main .page-head time[datetime]")?.getAttribute("datetime"),
      field.value,
      field.disabled,
    ];
  }, html);
  expect(initial).toEqual([today, today, true]);
  await expect(page.getByText("Loading timer…")).toBeVisible();
  await expect(day(page)).toHaveValue(today);
  await expect(page.locator(".page-head time[datetime]")).toHaveAttribute("datetime", today);
  held.open();
  await expect(day(page)).toHaveValue("2026-09-10");
  await expect(page.locator(".page-head time[datetime]")).toHaveAttribute("datetime", "2026-09-10");
});

test("restoring Overview counts elapsed time but waits for timer confirmation", async ({
  page,
}) => {
  const p = await personal(page);
  await page.clock.install();
  await page.goto("/app");
  await button(page, "Start session").click();
  await page.getByLabel("Timer project").selectOption(p.id);
  await button(page, "Start timer").click();
  const live = daily(page).locator("[data-running]");
  await expect(live).toHaveCount(1);
  const held = gate();
  await page.route(/\/(timer|herdr-monitoring\?profiles=true)$/, async (route) => {
    await held.wait;
    await route.continue();
  });
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })),
  );
  await page.clock.fastForward(15000);
  // A cancelled reload resumes the document after the account check.
  await page.evaluate(() => {
    document.body.hidden = false;
    window.dispatchEvent(new Event("devaxis:page-ready"));
  });
  await expect(page.getByRole("timer")).toHaveText(/00:00:1[5-9]/);
  await expect(live).toHaveCount(0);
  held.open();
  await expect(live).toHaveCount(1);
});

test("ten timer ticks render the monthly charts once", async ({ page }) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
    VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),current_date,current_date+interval '1 minute',false,now())`,
      [p.workspaceId, p.id],
    ),
  );
  await page.clock.install();
  await page.goto("/app");
  await expect(ring(page).locator("circle").first()).toBeVisible();
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 500)));
  await button(page, "Start session").click();
  await page.getByLabel("Timer project").selectOption(p.id);
  await button(page, "Start timer").click();
  await expect(region(page, "Time and earnings")).toContainText("1 active");
  await expect(ring(page).locator("circle").first()).toBeVisible();
  await expect(page.locator("[data-timer]")).toContainText("Saved rate · No rate");
  const digits = page.getByRole("timer");
  await expect(digits).toHaveText("00:00:00");
  // Monthly checks popover support once per render, even when the SVG stays identical.
  const count = await page.evaluateHandle(() => {
    let renders = 0;
    CSS.supports = new Proxy(CSS.supports, {
      apply(target, receiver, args) {
        if (args[0] === "selector(:popover-open)") renders++;
        return Reflect.apply(target, receiver, args);
      },
    });
    return () => renders;
  });
  const renders = () => count.evaluate((read) => read());
  for (let second = 1; second <= 10; second++) {
    await page.clock.runFor(1000);
    await expect(digits).toHaveText("00:00:" + String(second).padStart(2, "0"));
    if (second < 10) expect(await renders()).toBe(0);
  }
  await expect.poll(renders).toBe(1);
});

test("the phone card keeps its height until the next day loads and fits a short list", async ({
  page,
}) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "UTC");
  await page.setViewportSize({ width: 390, height: 844 });
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
       SELECT gen_random_uuid(),$1,$2,gen_random_uuid(),current_date+i*interval '1 minute',current_date+(i+1)*interval '1 minute',false,now()
       FROM generate_series(-1,4) i`,
      [p.workspaceId, p.id],
    ),
  );
  await page.goto("/app");
  const area = daily(page);
  const entries = area.getByRole("list", { name: "Saved work" }).getByRole("listitem");
  await expect(entries).toHaveCount(5);
  await expect(area).toContainText("Connect GitHub");
  const height = async () => (await area.boundingBox())!.height;
  const full = await height();
  const held = gate();
  await page.route(p.api + "/work-history/search", async (route) => {
    await held.wait;
    await route.continue();
  });
  await button(page, "Previous day").press("Enter");
  await expect(area).toContainText("Loading saved work");
  expect(await height()).toBe(full);
  held.open();
  await expect(entries).toHaveCount(1);
  await expect(area).toContainText("Connect GitHub");
  expect(await height()).toBeLessThan(full - 180);
  const agents = area.getByRole("heading", { name: "AI agents" });
  const last = (await entries.boundingBox())!;
  expect((await agents.boundingBox())!.y - last.y - last.height).toBeLessThan(16);
});
