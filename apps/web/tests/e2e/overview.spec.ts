import { sampleActivity } from "./support/overview-github";
import { overviewClock, test } from "./support/overview-clock";
import { menuItem } from "./support/frame";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { herdrBaseline, herdrSignal } from "../fixtures/herdr-monitoring";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp } from "./support/fixtures";
import {
  deleteE2eUsers,
  seedGitHubRepository,
  seedWorkspacePageTeams,
  setE2eTimeZone,
  withTestDatabase,
} from "./support/test-db";
import { personal } from "./support/project-pages";
import { enrollDevice, sendObservation } from "./support/enrollment";
import { scanAccessibility } from "./support/scan-accessibility";

const owner = E2E_USERS.teamPageOwner;
const headers = { origin: BASE_URL };
const main = (page: Page) => page.getByRole("main");
const metric = (page: Page, name: string) =>
  main(page)
    .locator("dt")
    .filter({ hasText: new RegExp("^" + name + "$") })
    .locator("xpath=following-sibling::dd[1]");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const resume = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
  });
const rows = (page: Page) =>
  main(page).getByRole("list", { name: "Recent projects" }).getByRole("listitem");
const timer = (page: Page) => page.locator('[aria-label="Your timer"]');
test.beforeEach(async () => deleteE2eUsers([owner.email]));
async function capture(page: Page, label: string) {
  for (const width of [1440, 360])
    for (const colorScheme of ["dark", "light"] as const) {
      await page.setViewportSize({ width, height: 960 });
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
test("a new account can use the checklist, Log time and New project from the keyboard", async ({
  page,
}) => {
  await signUp(page, owner);
  await setE2eTimeZone(owner.email, "Europe/Sofia");
  await overviewClock(page, "2026-06-23T14:00Z");
  await expectPageCsp(page, await page.goto("/app?cursor=old"));
  await expect(timer(page)).toContainText("Ready to track");
  await expect(metric(page, "Worked this month")).toHaveText("0m");
  await expect(main(page).locator(".page-head time")).toHaveText("Tuesday, June 23, 2026");
  await expect(main(page)).toContainText("No active projects.");
  await expect(timer(page).getByRole("link")).toHaveCount(0);
  await expect(timer(page)).toContainText("Select New project to create a project.");
  await expect(button(page, "AI agents")).toBeDisabled();
  await expect(main(page).getByText("Idle or finished")).toHaveCount(0);
  await expect(main(page).getByRole("link", { name: "Enroll a Herdr device" })).toHaveAttribute(
    "href",
    /herdr-devices$/,
  );
  await expect(main(page).getByRole("link", { name: "Add a device" })).toHaveAttribute(
    "href",
    /herdr-devices$/,
  );
  await expect(metric(page, "Est. monthly earnings")).toHaveText("No amounts reported");
  await expect(main(page).getByRole("navigation", { name: "Personal workspace" })).toHaveCount(0);
  await expect(main(page)).toContainText("No saved work on this day.");
  await expect(main(page)).toContainText("No observations");
  await expect(main(page)).toContainText("No project time this month.");
  const now = main(page).getByRole("region", { name: "Daily activity" }).locator("line");
  await expect(now).toHaveCount(1);
  expect(
    await now.evaluate(
      (el) => Number(el.getAttribute("x1")) / el.parentElement!.getBoundingClientRect().width,
    ),
  ).toBeCloseTo(17 / 24, 2);
  await capture(page, "new");
  for (const width of [320, 360, 375, 390, 640, 699]) {
    await page.setViewportSize({ width, height: 844 });
    const header = main(page).locator(".page-head");
    const box = async (selector: string) => (await header.locator(selector).boundingBox())!;
    const title = await box("h1"),
      status = await box(".connection-status"),
      date = await box("time");
    const log = await box(".page-actions a"),
      create = await box(".page-actions button");
    expect(status.x).toBeGreaterThan(title.x + title.width);
    expect(status.y + status.height / 2).toBeCloseTo(title.y + title.height / 2, 0);
    expect(date.y).toBeGreaterThanOrEqual(status.y + status.height);
    expect(log.y).toBeGreaterThanOrEqual(date.y + date.height);
    expect(create.y).toBe(log.y);
    await expectNoHorizontalScroll(page);
  }
  await page.setViewportSize({ width: 700, height: 844 });
  const header = main(page).locator(".page-head");
  expect((await header.locator(".page-actions a").boundingBox())!.y).toBe(
    (await header.locator(".page-actions button").boundingBox())!.y,
  );
  await main(page).getByRole("link", { name: "Log time" }).press("Enter");
  await expect(page).toHaveURL(/\/time\/new$/);
  await page.goBack();
  await expect(button(page, "New project")).toBeEnabled();
  await button(page, "New project").press("Enter");
  const field = page.getByLabel("Project name");
  await expect(field).toBeFocused();
  await field.fill("Harbour");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await expect(rows(page)).toContainText("Harbour");
  await expect(rows(page)).toContainText("No tasks");
  await expect(rows(page)).toContainText("No work in 62 days");
  await expect(button(page, "New project")).toBeFocused();
});
async function full(page: Page) {
  const p = await personal(page, "North coast");
  const device = await enrollDevice(page, p.api + "/herdr-devices", "Studio");
  const baseline = herdrBaseline(Array.from({ length: 6 }, () => randomUUID()));
  await sendObservation(device.credential, baseline);
  await sendObservation(device.credential, herdrSignal(baseline, 1));
  const task = await page.request.post(p.project + "/tasks", {
    headers,
    data: { title: "Check route", type: "FEATURE", creationKey: randomUUID() },
  });
  expect(task.ok()).toBe(true);
  const taskId = (await task.json()).data.id;
  await withTestDatabase(async (db) => {
    await db.query(`UPDATE "Task" SET status='IN_PROGRESS' WHERE id=$1`, [taskId]);
  });
  const link = await page.request.post(p.api + "/herdr-monitoring/associations", {
    headers,
    data: {
      agent: {
        deviceId: device.id,
        streamId: baseline.streamId,
        agentSessionId: baseline.observations[1]!.agentSessionId,
      },
      target: { type: "task", projectId: p.id, taskId },
    },
  });
  expect(link.ok()).toBe(true);
  await seedWorkspacePageTeams("teamPageOwner", "Private studio", 2);
  await seedGitHubRepository(p.id, true, "teamPageOwner");
  expect(
    (
      await page.request.post(p.project + "/rates", {
        headers,
        data: { revision: 0, amount: "60", currency: "EUR" },
      })
    ).ok(),
  ).toBe(true);
  // The pilot binding in the test server belongs to a different synthetic workspace.
  await page.route(p.api + "/projects/search", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const item = json.data.items.find((row: { id: string }) => row.id === p.id);
    item.repository = { status: "connected", name: "Synthetic/Repo" };
    await route.fulfill({ response, json });
  });
  const now = new Date();
  const zone = now.getUTCHours() < 10 ? "Pacific/Kiritimati" : "UTC";
  await setE2eTimeZone(owner.email, zone);
  const day = new Date(now);
  day.setUTCHours(zone === "UTC" ? 0 : -14, 0, 0, 0);
  const names = [
    "North coast",
    "Lights",
    "Maps",
    "Maps",
    "W".repeat(200),
    "Older work",
    "Archived",
  ];
  await withTestDatabase(async (db) => {
    await db.query("BEGIN");
    for (const [index, name] of names.entries()) {
      const id = index ? randomUUID() : p.id;
      if (index)
        await db.query(
          'INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt","archivedAt") VALUES($1,$2,$3,gen_random_uuid(),now(),$4)',
          [id, p.workspaceId, name, index === 6 ? now : null],
        );
      const start = new Date(+day + index * 3600000);
      const end = new Date(+start + (7 - index) * 60000);
      const entry = randomUUID();
      const currency = ["EUR", "USD", null][index];
      await db.query(
        'INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt") VALUES($1,$2,$3,gen_random_uuid(),$4,$5,$6,now())',
        [entry, p.workspaceId, id, start, end, index < 3 ? true : index === 3 ? null : false],
      );
      if (index < 3)
        await db.query(
          'INSERT INTO "TimeEntryPriceSegment" ("workspaceId","entryId","startsAt","endsAt","rateAmount",currency,"rateRevision") VALUES($1,$2,$3,$4,$5,$6,$7)',
          [p.workspaceId, entry, start, end, currency ? 60 : null, currency, currency ? 1 : null],
        );
    }
    await db.query(
      'INSERT INTO "Task" (id,"workspaceId","projectId","creationKey",title,type,status,"updatedAt") VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),\'Plan survey\',\'FEATURE\',\'DONE\',now())',
      [p.workspaceId, p.id],
    );
    await db.query("COMMIT");
  });
  expect(
    (
      await page.request.patch(p.api + "/timer", {
        headers,
        data: {
          action: "start",
          projectId: p.id,
          requestKey: randomUUID(),
          revision: 0,
          description: "Map the northern route",
        },
      })
    ).ok(),
  ).toBe(true);
  await button(page, "Hide checklist").click();
  await expect(button(page, "Hide checklist")).toHaveCount(0);
  await expectPageCsp(page, await page.reload());
  return p;
}
test("saved time agrees with Time, Finances and Projects while active work stays separate", async ({
  page,
}) => {
  test.setTimeout(75000);
  const p = await full(page);
  await expect(rows(page)).toHaveCount(5);
  await expect(rows(page).first()).toContainText("1 / 2");
  await expect(rows(page).first().getByRole("link")).toHaveAccessibleName(/1 of 2 tasks completed/);
  await expect(rows(page).first()).toContainText("Tracking now");
  await expect(rows(page).first().getByRole("link")).toHaveAccessibleName(
    /Last saved work · Today/,
  );
  await expect(rows(page).first().locator("rect")).toHaveAttribute("width", "50");
  const session = main(page)
    .getByRole("list", { name: "Current sessions" })
    .locator("summary")
    .filter({ hasText: "Check route" });
  await expect(session).toContainText("North coast · Check route");
  await expect(session).toContainText("Codex");
  await expect(session.locator("time")).toHaveAttribute("datetime", /Z$/);
  await expect(session.locator("time")).toHaveText(/^Seen /);
  await session.press("Enter");
  await expect(session.locator("..").locator("p").last()).toHaveText(
    /Last observation · [A-Z][a-z]+ \d+ · \d\d:\d\d:\d\d (UTC|Pacific\/Kiritimati)$/,
  );
  await expect(session.locator("time")).toHaveAttribute(
    "title",
    /Last observation · [A-Z][a-z]+ \d+ · \d\d:\d\d:\d\d\.\d{3} (UTC|Pacific\/Kiritimati)/,
  );
  await expect(rows(page).first()).toContainText("Synthetic/Repo");
  await expect(rows(page).first()).toContainText("7m");
  const long = rows(page).last().getByText("W".repeat(200));
  await expect(long).toHaveAttribute("title", "W".repeat(200));
  await expect(rows(page).last().getByRole("link")).toHaveAccessibleName(/W{200}/);
  expect(
    await long.evaluate(
      (el) =>
        el.scrollHeight > el.clientHeight &&
        el.clientHeight <= 2 * parseFloat(getComputedStyle(el).lineHeight),
    ),
  ).toBe(true);
  const maps = await rows(page)
    .locator("a")
    .getByText(/^Maps · /)
    .allTextContents();
  expect(new Set(maps).size).toBe(2);
  await expect(main(page)).not.toContainText("Private studio");
  await expect(main(page).getByRole("list", { name: "Recent projects" })).not.toContainText(
    /Archived|Older work/,
  );
  const day = main(page).getByRole("region", { name: "Daily activity" });
  await day.getByRole("button", { name: "Show details" }).press("Enter");
  await day.getByRole("button", { name: "Show all 7" }).click();
  await expect(day).toContainText("1 running · 5 waiting");
  const figures = main(page).getByRole("region", { name: "Time and earnings" });
  await expect(figures).toContainText("7 records · 1 active");
  await expect(figures).not.toContainText("Loading");
  const original = await figures.innerText();
  await button(page, "Previous day").click();
  await expect(day).not.toContainText("Loading saved work");
  expect(await figures.innerText()).toBe(original);
  await button(page, "Next day").click();
  await day.getByRole("button", { name: "Show all 7" }).click();
  await expect(day).toContainText("Archived · Archived");
  await expect(day).toContainText("Older work");
  await expect(day).toContainText("Saved work · 28m");
  await expect(main(page).getByRole("region", { name: "Work activity" })).toContainText("28m");
  await expect(main(page).getByRole("region", { name: "Time by project" })).toContainText("28m");
  await expect(main(page).getByRole("link", { name: "My teams" })).toHaveCount(0);
  await expect(page.locator("aside a[href='/app/teams']")).toHaveAttribute("href", "/app/teams");
  await expect(timer(page)).toContainText("Map the northern route");
  await expect(timer(page)).toContainText(/60(\.0+)? EUR per hour/);
  await expect(main(page).getByText("Needs attention", { exact: true })).toHaveCount(5);
  for (const label of ["Worked today", "Worked this week", "Worked this month"])
    await expect(metric(page, label)).toHaveText("28m");
  await expect(metric(page, "Billable this month")).toHaveText("18m");
  await expect(main(page)).toContainText("64.3%");
  const summary = (await figures.locator("summary").boundingBox())!;
  const chart = (await main(page).getByRole("region", { name: "Work activity" }).boundingBox())!;
  expect(chart.y - summary.y - summary.height).toBe(16);
  await expect(figures.getByRole("link", { name: /Set rate/ })).toHaveAttribute(
    "href",
    p.root + "/finances",
  );
  expect((await figures.locator("summary").boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await figures.locator("summary").press("Enter");
  const amounts = figures
    .locator("details p")
    .filter({ hasText: "Estimated earnings this month" })
    .locator("span");
  await expect(amounts).toHaveText(["7.00 EUR", "6.00 USD"]);
  await expect(main(page)).toContainText("Without a billing decision · 4m");
  await expect(main(page)).toContainText("Billable work without a rate · 5m");
  await expect(metric(page, "Est. monthly earnings")).toHaveText("€7$6");
  await expect(main(page)).toContainText("Received this month");
  await expect(main(page)).not.toContainText("Loading agent history");
  await main(page).getByRole("region", { name: "Work activity" }).locator("summary").press("Enter");
  for (const name of ["Time by project", "Work activity"]) {
    const clipped = main(page)
      .getByRole("region", { name })
      .locator("li > span[title]:first-of-type")
      .filter({ hasText: "W".repeat(200) });
    await expect(clipped).toHaveAttribute("title", "W".repeat(200));
    expect(
      await clipped.evaluate(
        (el) =>
          el.clientWidth < el.scrollWidth &&
          el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight),
      ),
    ).toBe(true);
  }
  await capture(page, "long");
  await button(page, "Pause").press("Enter");
  await expect(timer(page)).toContainText("Paused");
  await expect(metric(page, "Worked this month")).toHaveText("28m");
  const total = (
    await figures
      .locator("details p")
      .filter({ hasText: /^This month ·/ })
      .innerText()
  ).split(" · ")[1]!;
  expect(total).toBe("28m");
  const estimates = await amounts.allInnerTexts();
  await page.goto(p.root + "/time?period=month");
  await expect(metric(page, "Total tracked")).toHaveText(total.replace("m", " min"));
  await page.goto(p.root + "/finances");
  const estimated = main(page)
    .locator("dl > div")
    .filter({ has: page.locator("dt").filter({ hasText: "Estimated earnings" }) });
  for (const amount of estimates) await expect(estimated).toContainText(amount);
  await page.goto(p.root + "/projects");
  await main(page).locator('summary[aria-label^="Tracked time"]').click();
  await main(page).getByRole("link", { name: "This month", exact: true }).click();
  await expect(main(page).getByRole("listitem").filter({ hasText: "North coast" })).toContainText(
    "This month7 min",
  );
});
const paths = [
  "timer",
  "daily-work",
  "finance-history",
  "projects/search",
  "herdr-monitoring",
  "work-history/search",
  "herdr-history",
];
test("a quiet minute and a return refresh the seven sources without another GitHub read", async ({
  page,
}) => {
  const p = await personal(page);
  await seedGitHubRepository(p.id, true, "teamPageOwner");
  await page.clock.install();
  await page.route(p.api + "/github-activity?*", (route) =>
    route.fulfill({
      json: {
        data: sampleActivity(
          [p.id],
          Date.parse(new URL(route.request().url()).searchParams.get("from")!),
        ),
      },
    }),
  );
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) requests.push(new URL(r.url()).pathname);
  });
  await page.goto("/app");
  async function check(n: number) {
    await expect
      .poll(() => paths.map((path) => requests.filter((r) => r === p.api + "/" + path).length))
      .toEqual(paths.map(() => n));
    await expect(main(page)).not.toContainText("Loading ");
    expect(
      requests.filter((path) => path.includes("github") || path.endsWith("project-figures")),
    ).toEqual([p.api + "/github-activity"]);
  }
  await check(1);
  const initial = requests.filter((r) => r === "/api/v1/me").length;
  await page.clock.fastForward(60000);
  await check(2);
  expect(requests.filter((r) => r === "/api/v1/me")).toHaveLength(initial);
  await page.evaluate(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    window.dispatchEvent(new Event("focus"));
  });
  await check(3);
  expect(requests.filter((r) => r === "/api/v1/me")).toHaveLength(initial + 1);
});
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}
for (const [path, label] of [
  ["work-history/search", "saved work"],
  ["herdr-history", "agent history"],
  ["timer", "the timer"],
  ["daily-work", "tracked time"],
  ["finance-history", "earnings"],
  ["projects/search", "projects"],
  ["herdr-monitoring", "AI agents"],
] as const) {
  test("slow and failed reads recover independently for " + label, async ({ page }) => {
    const p = await personal(page);
    const held = gate();
    const requests: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes(p.api)) requests.push(new URL(r.url()).pathname);
    });
    await page.route(
      (url) => url.pathname === p.api + "/" + path,
      async (route) => {
        await held.wait;
        await route.fulfill({ status: 500, json: {} });
      },
      { times: 1 },
    );
    await page.goto("/app");
    async function available(skip?: string) {
      if (skip !== "work-history/search")
        await expect(main(page)).toContainText("No saved work on this day.");
      if (skip !== "herdr-history") await expect(main(page)).toContainText("No observations");
      if (skip !== "timer") await expect(timer(page)).toContainText("Ready to track");
      if (skip !== "daily-work") await expect(metric(page, "Worked today")).toHaveText("0m");
      if (skip !== "finance-history")
        await expect(metric(page, "Est. monthly earnings")).toHaveText("No amounts reported");
      if (skip !== "projects/search") await expect(rows(page)).toContainText("Coastal survey");
      if (skip !== "herdr-monitoring") await expect(main(page)).toContainText("Add a device");
    }
    await available(path);
    if (path === "daily-work" || path === "finance-history") {
      const figures = main(page).getByRole("region", { name: "Time and earnings" });
      await expect(figures.getByRole("status")).toHaveText("Loading figures…");
      await expect(figures).not.toContainText(/Unknown|Loading work|Loading earnings/);
      const value = metric(
        page,
        path === "daily-work" ? "Worked this month" : "Est. monthly earnings",
      );
      await expect(value).toHaveText("");
      await expect(value.locator('[aria-hidden="true"]')).toBeVisible();
      expect(await value.evaluate((el) => el.clientHeight)).toBe(
        await metric(
          page,
          path === "daily-work" ? "Est. monthly earnings" : "Worked this month",
        ).evaluate((el) => el.clientHeight),
      );
    }
    const strip = main(page).locator("dl").first();
    const before = await strip.boundingBox();
    const card = main(page).getByRole("region", { name: "Daily activity" }).locator("..");
    const frame = await card.boundingBox();
    if (path === "timer") {
      await expect(card).toContainText("Loading timer");
      expect(frame!.height).toBeGreaterThanOrEqual(250);
      expect(frame!.height).toBeLessThan(265);
    }
    held.open();
    if (path === "finance-history") {
      const earnings = metric(page, "Est. monthly earnings");
      await expect(earnings).toHaveText("Could not load Try again");
      expect(await strip.boundingBox()).toEqual(before);
    } else await expect(main(page)).toContainText("Could not load " + label + ".");
    if (path === "daily-work")
      await expect(metric(page, "Worked this month")).toHaveText("Unknown");
    await expect(main(page)).not.toContainText("Loading GitHub");
    requests.length = 0;
    const retry =
      path === "daily-work" || path === "finance-history"
        ? strip.getByRole("button", { name: "Try again" })
        : button(page, "Try again");
    await retry.press("Enter");
    await available();
    if (path === "finance-history") expect(await strip.boundingBox()).toEqual(before);
    if (["timer", "herdr-history", "work-history/search"].includes(path))
      expect((await card.boundingBox())!.height).toEqual(frame!.height);
    expect(requests).toEqual([p.api + "/" + path]);
  });
}

test("a Monday month boundary and a changed zone invalidate both dated answers", async ({
  page,
}) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "Pacific/Kiritimati");
  const serverTime = await overviewClock(page, "2026-05-31T09:59:30Z");
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt") VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),'2026-05-31T09:00Z','2026-05-31T09:10Z',false,now())`,
      [p.workspaceId, p.id],
    ),
  );
  await page.goto("/app");
  await expect(metric(page, "Worked this week")).toHaveText("10m");
  await expect(metric(page, "Worked this month")).toHaveText("10m");
  await expect(metric(page, "Est. monthly earnings")).toHaveText("No amounts reported");
  await expect(main(page)).toContainText("Saved work · 10m");
  await expect(page.getByLabel("Activity day", { exact: true })).toHaveValue("2026-05-31");
  await expect(page.getByLabel("Activity month", { exact: true })).toHaveValue("2026-05");
  const old = gate(),
    seen = gate(),
    money = gate();
  await page.route(
    "**/daily-work?*",
    async (route) => {
      const response = await route.fetch();
      seen.open();
      await old.wait;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  // Keep the focus check from resetting the clock while it crosses midnight.
  const answers = gate();
  await page.route(/\/(timer|herdr-monitoring\?profiles=true)$/, async (route) => {
    await answers.wait;
    await route.fallback();
  });
  await resume(page);
  await seen.wait;
  await page.route(
    "**/finance-history?*",
    async (route) => {
      expect(new URL(route.request().url()).searchParams.get("from")).toBe("2026-06-01");
      await money.wait;
      await route.continue();
    },
    { times: 1 },
  );
  serverTime("2026-05-31T10:00:01Z");
  await page.clock.fastForward(31000);
  await expect(metric(page, "Worked this week")).toHaveText("0m");
  await expect(metric(page, "Est. monthly earnings")).toHaveText("");
  await expect(main(page).locator('time[datetime="2026-06"]')).toHaveText("June 2026");
  answers.open();
  old.open();
  money.open();
  await expect(metric(page, "Est. monthly earnings")).toHaveText("No amounts reported");
  await expect(metric(page, "Worked this month")).toHaveText("0m");
  await expect(rows(page)).toContainText("Yesterday");
  await expect(page.getByLabel("Activity day", { exact: true })).toHaveValue("2026-06-01");
  await expect(page.getByLabel("Activity month", { exact: true })).toHaveValue("2026-06");
  await expect(main(page)).toContainText("No saved work on this day.");
  await expect(main(page)).toContainText("No project time this month.");
  await setE2eTimeZone(owner.email, "Invalid/Zone");
  await resume(page);
  await expect(main(page)).toContainText("The server used UTC.");
  await expect(main(page)).toContainText("Saved work · 10m");
  await expect(page.getByLabel("Activity month", { exact: true })).toHaveValue("2026-05");
  await expect(metric(page, "Worked this month")).toHaveText("10m");
});
test("an earnings retry waits for the running timer after an external stop", async ({ page }) => {
  const p = await personal(page);
  // The rate must cover the entire first second of the timer.
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "ProjectRate" (id,"workspaceId","projectId",revision,amount,currency,"effectiveAt")
       VALUES (gen_random_uuid(),$1,$2,1,360,'EUR',now()-interval '1 minute')`,
      [p.workspaceId, p.id],
    ),
  );
  const api = p.api + "/timer";
  expect(
    (
      await page.request.patch(api, {
        headers,
        data: { action: "start", revision: 0, requestKey: randomUUID(), projectId: p.id },
      })
    ).ok(),
  ).toBe(true);
  const finance = p.api + "/finance-history?*";
  await page.route(finance, (route) => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.reload();
  const earnings = metric(page, "Est. monthly earnings");
  await expect(earnings).toHaveText("Could not load Try again");
  await expect(timer(page).getByRole("timer")).not.toHaveText("00:00:00");
  expect(
    (
      await page.request.patch(api, {
        headers,
        data: { action: "stop", revision: 1, requestKey: randomUUID(), billable: true },
      })
    ).ok(),
  ).toBe(true);
  const held = gate();
  await page.route(
    api,
    async (route) => {
      await held.wait;
      await route.continue();
    },
    { times: 1 },
  );
  const read = page.waitForResponse(finance);
  await earnings.getByRole("button", { name: "Try again" }).click();
  const { data } = await (await read).json();
  const amount = data.series[0].totals.estimated;
  expect(Number(amount)).toBeGreaterThan(0);
  await expect(timer(page)).toContainText("Active session");
  await expect(earnings).toHaveText("Could not load Try again");
  held.open();
  await expect(timer(page)).toContainText("Ready to track");
  await expect(earnings.locator("span[title]")).toHaveAttribute("title", amount + " EUR");
  await expect(metric(page, "Worked today")).not.toHaveText("0m");
});

test("an external stop cannot show saved work beside the old clock", async ({ page }) => {
  const p = await personal(page);
  await page.reload();
  await button(page, "Start session").press("Enter");
  await timer(page).getByRole("combobox").selectOption(p.id);
  await button(page, "Start timer").click();
  await expect(timer(page)).toContainText("Timer started.");
  await expect(timer(page).getByRole("timer")).not.toHaveText("00:00:00");
  await expect(metric(page, "Worked this month")).toHaveText("0m");
  const other = await page.context().newPage();
  await other.goto(p.root + "/time");
  await expect(button(other, "Stop")).toBeEnabled();
  await button(other, "Stop").click();
  await expect(timer(other)).toContainText("Timer stopped.");
  const held = gate();
  let reads = 0;
  page.on("request", (r) => {
    if (r.url().includes("/daily-work?")) reads++;
  });
  await page.route(
    p.api + "/timer",
    async (route) => {
      await held.wait;
      await route.continue();
    },
    { times: 1 },
  );
  await button(page, "New project").focus();
  const received = page.waitForResponse((r) => r.url().includes("/daily-work?"));
  await resume(page);
  await (await received).finished();
  await expect(timer(page)).toContainText("Active session");
  await expect(metric(page, "Worked this month")).toHaveText("0m");
  held.open();
  await expect(timer(page)).toContainText("Ready to track");
  await expect(metric(page, "Worked this month")).toHaveText("<1m");
  await expect(timer(page)).toContainText("The timer changed elsewhere. Check the current timer.");
  await expect(timer(page)).not.toContainText("Timer started.");
  await expect(button(page, "New project")).toBeFocused();
  await openSteps(page);
  await expect(step(page, "Start and stop a web timer")).toContainText("To do");
  expect(reads).toBe(2);
  const total = await metric(page, "Worked this month").innerText();
  await resume(page);
  await expect.poll(() => reads).toBe(3);
  await expect(metric(page, "Worked this month")).toHaveText(total);
  await other.close();
  await page.reload();
  await openSteps(page);
  await expect(step(page, "Start and stop a web timer")).toContainText("Done");
});
test("timer drafts survive navigation and retries preserve each change", async ({ page }) => {
  const p = await personal(page);
  await page.goto(p.root + "/projects");
  await expect(main(page).getByRole("list", { name: "Projects" })).toContainText("Coastal survey");
  await page.goto("/app");
  await button(page, "Start session").press("Enter");
  await timer(page).getByRole("combobox").selectOption(p.id);
  const description = timer(page).getByRole("textbox", { name: /Description/ });
  await description.fill("First route");
  const other = await page.context().newPage();
  await other.goto(p.settings);
  expect(
    (
      await other.request.patch(p.project, { headers, data: { revision: 0, name: "New harbour" } })
    ).ok(),
  ).toBe(true);
  await other.close();
  await button(page, "Close").click();
  await resume(page);
  await expect(rows(page)).toContainText("New harbour");
  await button(page, "Continue draft").click();
  await expect(timer(page).getByRole("combobox")).toHaveValue(p.id);
  await expect(description).toHaveValue("First route");
  await page.keyboard.press("Escape");
  const dialogs: string[] = [];
  page.on("dialog", async (d) => {
    dialogs.push(d.type());
    await d.dismiss();
  });
  await main(page).getByRole("link", { name: "Log time" }).click();
  await page.evaluate(() => location.reload());
  await expect.poll(() => dialogs.length).toBe(2);
  await page.evaluate(() => history.back());
  await expect.poll(() => dialogs.length).toBe(3);
  expect(dialogs).toEqual(["beforeunload", "beforeunload", "beforeunload"]);
  await (await menuItem(page, "Sign out")).click();
  await page.getByRole("button", { name: "Stay" }).click();
  await button(page, "Continue draft").click();
  await expect(description).toHaveValue("First route");
  async function change(name: string) {
    const attempts: string[] = [];
    const url = p.api + "/timer" + (name === "Save details" ? "/details" : "");
    await page.route(url, async (route) => {
      if (route.request().method() === "GET") return route.continue();
      attempts.push(route.request().postData()!);
      if (attempts.length === 1) return route.fulfill({ status: 409, json: {} });
      if (attempts.length === 2) {
        expect((await route.fetch()).ok()).toBe(true);
        return route.abort();
      }
      return route.continue();
    });
    await button(page, name).press("Enter");
    await expect(timer(page).getByRole("alert")).toContainText("Check the current timer");
    await expect(button(page, name)).toBeEnabled();
    if (name === "Save details" || name === "Start timer")
      await expect(
        page.getByRole("dialog").getByRole("button", { name: "Reload timer" }),
      ).toBeVisible();
    await button(page, name).press("Enter");
    await expect(timer(page).getByRole("alert")).toContainText("did not confirm");
    await button(page, "Retry timer change").press("Enter");
    await expect(button(page, "Retry timer change")).toHaveCount(0);
    expect(attempts).toHaveLength(3);
    expect(attempts[2]).toBe(attempts[1]);
    await page.unroute(url);
  }
  await page.route(p.project + "/rates?*", (route) => route.fulfill({ status: 500, json: {} }), {
    times: 1,
  });
  await change("Start timer");
  await expect(timer(page)).toContainText("New harbour");
  await expect(timer(page)).toContainText("Saved rate · Unknown");
  await expect(main(page)).toContainText("Could not load the rate.");
  await button(page, "Try again").click();
  await expect(timer(page)).toContainText("Saved rate · No rate");
  await button(page, "Edit details").click();
  await description.fill("Second route");
  await button(page, "Cancel").click();
  expect(dialogs.at(-1)).toBe("confirm");
  await resume(page);
  await expect(description).toHaveValue("Second route");
  await change("Save details");
  await change("Pause");
  await change("Resume");
  await change("Stop");
  await expect(timer(page)).toContainText("Ready to track");
});
test("checklist and project retries preserve intent, including repeated presses", async ({
  page,
}) => {
  const p = await personal(page);
  for (const [url, name, refused, lost] of [
    ["/api/v1/account/onboarding", "Hide checklist", "Could not confirm", "Could not confirm"],
    [p.api + "/projects", "Create project", "Check the values", "could not confirm"],
  ] as const) {
    const attempts: string[] = [];
    await page.route(url, async (route) => {
      attempts.push(route.request().postData()!);
      if (attempts.length === 1) return route.fulfill({ status: 400, json: {} });
      if (attempts.length === 2) {
        expect((await route.fetch()).ok()).toBe(true);
        return route.abort();
      }
      return route.continue();
    });
    if (name === "Create project") {
      await button(page, "New project").click();
      const field = page.getByLabel("Project name");
      await field.fill("Channel");
      page.once("dialog", (d) => d.dismiss());
      await field.press("Escape");
      await expect(field).toHaveValue("Channel");
    }
    const submit = button(page, name);
    await submit.press("Enter");
    await expect(main(page).getByRole("alert")).toContainText(refused);
    await submit.press("Enter");
    await expect(main(page).getByRole("alert")).toContainText(lost);
    await submit.dblclick();
    if (name === "Create project") {
      await expect(main(page).getByRole("alert")).toContainText("already saved");
      page.once("dialog", (d) => d.accept());
      await button(page, "Cancel").click();
      await expect(rows(page).filter({ hasText: "Channel" })).toHaveCount(1);
    } else await expect(submit).toHaveCount(0);
    expect(attempts).toHaveLength(3);
    expect(attempts[2]).toBe(attempts[1]);
  }
});
test("only the running project moves first and the focused row follows it", async ({ page }) => {
  const p = await personal(page, "Beacon");
  await page.clock.install();
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt")
      VALUES(gen_random_uuid(),$1,'Anchor',gen_random_uuid(),now()+interval '1 minute')`,
      [p.workspaceId],
    );
  });
  const held = gate();
  await page.route(
    p.api + "/timer",
    async (route) => {
      await held.wait;
      await route.continue();
    },
    { times: 1 },
  );
  async function change(action: string, revision: number) {
    const response = await page.request.patch(p.api + "/timer", {
      headers,
      data: {
        action,
        revision,
        requestKey: randomUUID(),
        ...(action === "start" ? { projectId: p.id } : {}),
      },
    });
    expect(response.ok()).toBe(true);
  }
  await change("start", 0);
  await page.reload();
  const anchor = rows(page).getByRole("link", { name: /Anchor/ });
  await expect(rows(page).first()).toContainText("Anchor");
  await anchor.focus();
  held.open();
  await expect(rows(page).first()).toContainText("Beacon");
  await expect(rows(page).first()).toContainText("Tracking now");
  await expect(anchor).toBeFocused();
  const waiting = gate();
  await page.route(
    p.api + "/timer",
    async (route) => {
      await waiting.wait;
      await route.continue();
    },
    { times: 1 },
  );
  await resume(page);
  await expect(rows(page).first()).toContainText("Anchor");
  await expect(main(page)).not.toContainText("Tracking now");
  waiting.open();
  await expect(rows(page).first()).toContainText("Tracking now");
  await expect(anchor).toBeFocused();
  await page.route(p.api + "/timer", (route) => route.fulfill({ status: 503, json: {} }), {
    times: 1,
  });
  await resume(page);
  await expect(main(page)).toContainText("Could not load the timer.");
  await expect(rows(page).first()).toContainText("Anchor");
  await expect(main(page)).not.toContainText("Tracking now");
  await change("pause", 1);
  await resume(page);
  await expect(timer(page)).toContainText("Paused");
  await expect(rows(page).first()).toContainText("Anchor");
  await expect(main(page)).not.toContainText("Tracking now");
  // The timer also identifies a project outside the first search page.
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt")
      SELECT gen_random_uuid(),$1,'Other '||i,gen_random_uuid(),now()+interval '1 minute'
      FROM generate_series(1,50) i`,
      [p.workspaceId],
    );
  });
  await change("resume", 2);
  await page.route(
    p.api + "/finance-history?*",
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 },
  );
  await page.reload();
  await expect(rows(page).first()).toContainText("Tracking now");
  await expect(rows(page).first().getByRole("link")).toHaveAttribute("href", p.path);
  await expect(rows(page)).toHaveCount(5);
  await expect(timer(page)).toContainText("Saved rate · No rate");
  await expect(main(page)).not.toContainText("Loading GitHub");
  const reads: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes(p.api)) reads.push(new URL(r.url()).pathname);
  });
  const earnings = metric(page, "Est. monthly earnings");
  await earnings.getByRole("button", { name: "Try again" }).click();
  await expect(earnings).toHaveText("No amounts reported");
  await expect
    .poll(() => reads.slice().sort())
    .toEqual([p.api + "/finance-history", p.project + "/rates", p.api + "/timer"].sort());
  const promoted = rows(page).getByRole("link", { name: /Beacon/ });
  for (const move of [false, true]) {
    const complete = gate();
    await page.route(
      p.api + "/timer",
      async (route) => {
        await complete.wait;
        await route.continue();
      },
      { times: 1 },
    );
    await promoted.focus();
    await page.clock.fastForward(60000);
    await expect(promoted).toHaveCount(0);
    const heading = main(page).getByRole("heading", { name: "Projects", exact: true });
    await expect(heading).toBeFocused();
    const other = button(page, "New project");
    if (move) await other.focus();
    complete.open();
    await expect(promoted).toBeVisible();
    await expect(move ? other : promoted).toBeFocused();
  }
});

test("work outside the first search page wins over updates and ties use the project name", async ({
  page,
}) => {
  const p = await personal(page, "Beacon");
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt")
 SELECT gen_random_uuid(),$1,'Idle '||i,gen_random_uuid(),now()+i*interval '1 minute' FROM generate_series(1,51) i`,
      [p.workspaceId],
    );
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt") VALUES(gen_random_uuid(),$1,'Anchor',gen_random_uuid(),now())`,
      [p.workspaceId],
    );
    await db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
 SELECT gen_random_uuid(),$1,id,gen_random_uuid(),current_date+interval '1 hour',current_date+interval '2 hours',false,now() FROM "Project" WHERE "workspaceId"=$1 AND name IN ('Beacon','Anchor')`,
      [p.workspaceId],
    );
  });
  const details: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "GET" && r.url().includes(p.api + "/projects/")) details.push(r.url());
  });
  await page.reload();
  await expect(rows(page).first()).toContainText("Anchor");
  await expect(rows(page).nth(1)).toContainText("Beacon");
  await expect(rows(page).nth(1)).toContainText("Unknown");
  await expect(rows(page).nth(2)).toContainText("Idle 51");
  await expect(rows(page).nth(2)).toContainText("No work in 62 days");
  expect(details).toHaveLength(2);
  await rows(page).nth(1).getByRole("link").press("Enter");
  await expect(page).toHaveURL(p.path);
});

test("sign-out in a second tab clears Overview before Back, Forward and another account", async ({
  page,
}) => {
  const member = E2E_USERS.teamPageMember;
  await deleteE2eUsers([member.email]);
  const p = await personal(page);
  await page.route(p.api + "/github-activity?*", (route) =>
    route.fulfill({
      json: {
        data: sampleActivity(
          [p.id],
          Date.parse(new URL(route.request().url()).searchParams.get("from")!),
        ),
      },
    }),
  );
  await page.goto(p.root + "/projects");
  await expect(main(page)).toContainText("Coastal survey");
  await page.goto("/app");
  await expect(rows(page)).toContainText("Coastal survey");
  await main(page)
    .getByRole("region", { name: "Daily activity" })
    .getByRole("button", { name: "Show details" })
    .click();
  const previous = main(page).getByRole("button", { name: "Previous day" });
  await expect(main(page).getByRole("link", { name: /Update dashboard/ })).toBeVisible();
  await previous.press("Enter");
  await expect(main(page).getByRole("link", { name: /Update dashboard/ })).toBeVisible();
  const other = await page.context().newPage();
  await other.goto("/app");
  await expect(timer(other)).toContainText("Ready to track");
  await button(page, "Start session").click();
  await timer(page).getByRole("combobox").selectOption(p.id);
  await page.getByLabel("Description · Optional").fill("Private route");
  let checks = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/v1/me") checks++;
  });
  // The account guard reloads immediately. Check the original document before it goes away.
  await page.evaluate(() => {
    window.addEventListener(
      "beforeunload",
      () => {
        const alert = document.querySelector<HTMLElement>('main [role="alert"]');
        sessionStorage.setItem("signOutNotice", alert?.innerText ?? "");
        sessionStorage.setItem(
          "projectCleared",
          String(
            !document.body.textContent?.includes("Coastal survey") &&
              !document.body.textContent?.includes("Update dashboard") &&
              !document.querySelector("dialog[open]"),
          ),
        );
      },
      { once: true },
    );
  });
  const denied = page.waitForResponse("/api/v1/me");
  await (await menuItem(other, "Sign out")).click();
  expect((await denied).status()).toBe(401);
  await expect(page).toHaveURL("/sign-in");
  expect(checks).toBe(1);
  expect(await page.evaluate(() => sessionStorage.getItem("signOutNotice"))).toBe(
    "You are signed out. Sign in again.",
  );
  expect(await page.evaluate(() => sessionStorage.getItem("projectCleared"))).toBe("true");
  await expect(other).toHaveURL("/sign-in");
  await page.goBack();
  await expect(page.locator("#page-account")).toHaveCount(0);
  await signUp(other, member);
  await page.goForward();
  await expect(page.locator("body")).not.toContainText("Coastal survey");
  await page.goto("/app");
  await expect(main(page)).toContainText("No active projects.");
  await previous.press("Enter");
  await expect(main(page).getByRole("link", { name: "Connect GitHub" })).toBeVisible();
  await main(page)
    .getByRole("region", { name: "Daily activity" })
    .getByRole("button", { name: "Show details" })
    .click();
  await expect(page.locator("body")).not.toContainText("Coastal survey");
  await expect(page.locator("body")).not.toContainText("Update dashboard");
  await expect(page.locator('input[value="Private route"]')).toHaveCount(0);
  await other.close();
  await deleteE2eUsers([member.email]);
});
const openSteps = (page: Page) =>
  page.getByRole("region", { name: "Get started" }).locator("summary").press("Enter");
const step = (page: Page, name: string) =>
  main(page)
    .getByRole("list", { name: "Get started steps" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name, exact: true }) });

function countRefreshes(page: Page) {
  let reads = 0;
  page.on("request", (r) => {
    if (r.headers().rsc === "1" && new URL(r.url()).pathname === "/app") reads++;
  });
  return () => reads;
}

test("the first project and a stopped timer update the checklist and its links once", async ({
  page,
}) => {
  await signUp(page, owner);
  await expect(button(page, "New project")).toBeEnabled();
  await openSteps(page);
  const project = step(page, "Create a project");
  const stop = step(page, "Start and stop a web timer");
  await expect(project).toContainText("To do");
  await expect(stop).toContainText("To do");
  const reads = countRefreshes(page);
  await button(page, "New project").click();
  await page.getByLabel("Project name").fill("Harbour");
  await button(page, "Create project").press("Enter");
  await expect(project).toContainText("Done");
  expect(reads()).toBe(0);
  const href = await project.getByRole("link", { name: "Open project" }).getAttribute("href");
  const id = href!.split("/").at(-1)!;
  await expect(
    step(page, "Add a task").getByRole("link", { name: "Enter a task title" }),
  ).toHaveAttribute("href", "/app/tasks?tab=personal&project=" + id);
  await button(page, "Start session").press("Enter");
  await timer(page).getByRole("combobox").selectOption(id);
  await button(page, "Start timer").click();
  await expect(timer(page)).toContainText("Timer started.");
  await expect(timer(page).getByRole("timer")).not.toHaveText("00:00:00");
  await expect(stop).toContainText("To do");
  await expect(metric(page, "Worked this month")).toHaveText("0m");
  const held = gate();
  await page.route(
    "**/daily-work?*",
    async (route) => {
      await held.wait;
      await route.continue();
    },
    { times: 1 },
  );
  await button(page, "Stop").click();
  await expect(timer(page)).toContainText("Timer stopped.");
  await expect(stop).toContainText("Done");
  await expect(stop.getByRole("link")).toHaveAttribute(
    "href",
    href + "/time-entries#project-timer",
  );
  await expect(metric(page, "Worked this month")).toHaveText("");
  held.open();
  await expect(metric(page, "Worked this month")).toHaveText("<1m");
  await resume(page);
  await expect(timer(page)).toContainText("Timer stopped.");
  expect(reads()).toBe(0);
});

test("an external project updates the visible checklist without disturbing an open draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 650 });
  await signUp(page, owner);
  await expect(main(page)).toContainText("No active projects.");
  await expect(button(page, "New project")).toBeEnabled();
  const path = (await main(page)
    .getByRole("link", { name: "View all projects" })
    .getAttribute("href"))!;
  await openSteps(page);
  await button(page, "New project").click();
  const field = page.getByLabel("Project name");
  await field.fill("Work in progress");
  await field.press("ArrowLeft");
  const other = await page.context().newPage();
  const saved = await other.request.post(path.replace("/app/", "/api/v1/"), {
    headers,
    data: { name: "Other window", creationKey: randomUUID() },
  });
  expect(saved.status()).toBe(201);
  const href = path + "/" + (await saved.json()).data.id;
  await other.close();
  const reads = countRefreshes(page);
  const scroll = await page.evaluate(() => {
    window.scrollTo(0, 125);
    return window.scrollY;
  });
  expect(scroll).toBeGreaterThan(0);
  await resume(page);
  await expect(page.getByText("Open project", { exact: true })).toHaveAttribute("href", href);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Work in progress");
  expect(reads()).toBe(0);
  await expect(step(page, "Create a project")).toContainText("Done");
  expect(await field.evaluate((el: HTMLInputElement) => el.selectionStart)).toBe(15);
  expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
  page.once("dialog", (d) => d.accept());
  await field.press("Escape");
  await expect(button(page, "New project")).toBeFocused();
});

test("a hidden checklist stays hidden after project and timer changes", async ({ page }) => {
  await signUp(page, owner);
  await expect(button(page, "Hide checklist")).toBeEnabled();
  await button(page, "Hide checklist").click();
  await expect(button(page, "Hide checklist")).toHaveCount(0);
  const reads = countRefreshes(page);
  await button(page, "New project").click();
  await page.getByLabel("Project name").fill("Beacon");
  await button(page, "Create project").click();
  await expect(rows(page)).toContainText("Beacon");
  await button(page, "Start session").press("Enter");
  await timer(page).getByRole("combobox").selectOption({ label: "Beacon" });
  await button(page, "Start timer").click();
  await expect(timer(page)).toContainText("Timer started.");
  await expect(timer(page).getByRole("timer")).not.toHaveText("00:00:00");
  await button(page, "Stop").click();
  await expect(timer(page)).toContainText("Timer stopped.");
  await expect(metric(page, "Worked this month")).toHaveText("<1m");
  await expect(button(page, "Hide checklist")).toHaveCount(0);
  expect(reads()).toBe(0);
});
async function worked(page: Page) {
  const p = await personal(page, "Leader");
  await withTestDatabase(async (db) => {
    await db.query(`UPDATE "Project" SET "updatedAt"=now()-interval '2 hours' WHERE id=$1`, [p.id]);
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt")
     SELECT gen_random_uuid(),$1,'Survey '||i,gen_random_uuid(),now()-i*interval '1 minute' FROM generate_series(1,51) i`,
      [p.workspaceId],
    );
    await db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
     SELECT gen_random_uuid(),$1,id,gen_random_uuid(),current_date+i*interval '1 hour',current_date+i*interval '61 minutes',false,now()
     FROM "Project" JOIN generate_series(1,7) i ON name=CASE WHEN i=7 THEN 'Leader' ELSE 'Survey '||i END WHERE "workspaceId"=$1`,
      [p.workspaceId],
    );
  });
  return p;
}

test("Reload projects after a lost save focuses a persistent link to the new first project", async ({
  page,
}) => {
  const p = await worked(page);
  await page.reload();
  await expect(rows(page).first()).toContainText("Leader");
  await expect(rows(page)).toHaveCount(5);
  await page.route(p.api + "/projects", async (route) => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort();
  });
  const notice = main(page).getByText(
    "We could not confirm that the project was created. If it was saved, it is first in",
  );
  for (const exit of ["Cancel", "Escape", "Reload projects"]) {
    await button(page, "New project").click();
    await expect(notice).toHaveCount(0);
    await page.getByLabel("Project name").fill("New harbour " + exit);
    await button(page, "Create project").press("Enter");
    await expect(main(page).getByRole("alert")).toContainText("could not confirm");
    const read = page.waitForResponse(p.api + "/projects/search");
    page.once("dialog", (d) => d.accept());
    if (exit === "Escape") await page.keyboard.press("Escape");
    else await button(page, exit).click();
    expect((await read).ok()).toBe(true);
    await expect(notice).toBeFocused();
    await expect(notice).toHaveText(
      "We could not confirm that the project was created. If it was saved, it is first in Projects.",
    );
    await expect(rows(page).first()).toContainText("Leader");
    await expect(main(page).getByRole("list", { name: "Recent projects" })).not.toContainText(
      "New harbour",
    );
  }
  await button(page, "Reload timer").click();
  await expect(timer(page)).toContainText("Timer reloaded.");
  await notice.getByRole("link", { name: "Projects" }).press("Enter");
  await expect(page).toHaveURL(p.root + "/projects");
  const list = main(page).getByRole("list", { name: "Projects" }).getByRole("listitem");
  await expect(list.first()).toContainText("New harbour Reload projects");
  await expect(list.filter({ hasText: "New harbour Reload projects" })).toHaveCount(1);
});

for (const scenario of ["failed detail", "archive between reads"]) {
  test("worked projects fill the fifth row after " + scenario, async ({ page }) => {
    const p = await worked(page);
    // A detail request from the sign-in visit can finish during the reload.
    let reloaded = false;
    const detail = page
      .waitForEvent("framenavigated", (frame) => frame === page.mainFrame())
      .then(() => {
        reloaded = true;
        return page.waitForRequest(p.project);
      });
    await page.route(
      (url) => reloaded && url.href === BASE_URL + p.project,
      async (route) => {
        if (scenario === "failed detail") return route.fulfill({ status: 503, json: {} });
        const result = await page.request.patch(p.project, {
          headers,
          data: { archive: true, revision: 0 },
        });
        expect(result.ok()).toBe(true);
        await route.continue();
      },
      { times: 1 },
    );
    await page.reload();
    const response = await (await detail).response();
    expect(response?.status()).toBe(scenario === "failed detail" ? 503 : 200);
    if (scenario === "failed detail")
      await expect(main(page)).toContainText("Could not load project details.");
    await expect(rows(page)).toHaveCount(5);
    for (const [index, min] of [6, 5, 4, 3, 2].entries()) {
      const row = rows(page).nth(index);
      await expect(row).toContainText("Survey " + min);
      await expect(row).toContainText(min + "m");
      await expect(row).toContainText("Today");
    }
    if (scenario === "failed detail") {
      await button(page, "Try again").click();
      await expect(rows(page).first()).toContainText("Leader");
      await expect(rows(page).first()).toContainText("7m");
    }
  });
}

test("an omitted project has unknown time only when the server grouped other projects", async ({
  page,
}) => {
  await personal(page);
  await page.route(
    "**/daily-work?*",
    async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.data.otherProjects = [{ date: json.data.to, seconds: 60 }];
      await route.fulfill({ response, json });
    },
    { times: 1 },
  );
  await page.reload();
  await expect(rows(page)).toContainText("This monthUnknownLast activityUnknown");
  await resume(page);
  await expect(rows(page)).toContainText("This month0mLast activityNo work in 62 days");
});
test("an idle timer with a new revision keeps the unfinished step without a refresh", async ({
  page,
}) => {
  const p = await personal(page);
  await page.reload();
  await expect(timer(page)).toContainText("Ready to track");
  const reads = countRefreshes(page);
  // A start and stop elsewhere without a whole second of saved work.
  await page.route(p.api + "/timer", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.revision += 2;
    await route.fulfill({ response, json });
  });
  await resume(page);
  await expect(timer(page)).toContainText("The timer changed elsewhere.");
  await expect(metric(page, "Worked this month")).toHaveText("0m");
  const next = page.waitForResponse(p.api + "/timer");
  await resume(page);
  await (await next).finished();
  await openSteps(page);
  await expect(step(page, "Start and stop a web timer")).toContainText("To do");
  expect(reads()).toBe(0);
});
test("a later daily report excludes a project archived after search", async ({ page }) => {
  const p = await personal(page);
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
      VALUES(gen_random_uuid(), $1, $2, gen_random_uuid(), current_date, current_date+interval '90 seconds',false,now())`,
      [p.workspaceId, p.id],
    );
  });
  const archived = gate();
  await page.route(
    p.api + "/projects/search",
    async (route) => {
      const search = await route.fetch();
      const result = await page.request.patch(p.project, {
        headers,
        data: { archive: true, revision: 0 },
      });
      expect(result.ok()).toBe(true);
      archived.open();
      await route.fulfill({ response: search });
    },
    { times: 1 },
  );
  await page.route(
    "**/daily-work?*",
    async (route) => {
      await archived.wait;
      await route.continue();
    },
    { times: 1 },
  );
  await page.reload();
  await expect(metric(page, "Worked today")).toHaveText("1m");
  await expect(main(page)).toContainText("Worked today · 1m 30s");
  await expect(main(page)).toContainText("No active projects.");
  await expect(rows(page)).toHaveCount(0);
});

test("a return waits for each local timer reply before announcing a change", async ({ page }) => {
  const p = await personal(page);
  await page.reload();
  await button(page, "Start session").press("Enter");
  await timer(page).getByRole("combobox").selectOption(p.id);
  const reads = countRefreshes(page);
  for (const [command, notice, state] of [
    ["Start timer", "Timer started.", "Active session"],
    ["Pause", "Timer paused.", "Paused"],
    ["Resume", "Timer resumed.", "Active session"],
    ["Save details", "Details saved.", "Route plan"],
    ["Stop", "Timer stopped.", "Ready to track"],
  ] as const) {
    if (command === "Save details") {
      await button(page, "Edit details").click();
      await timer(page)
        .getByRole("textbox", { name: /Description/ })
        .fill("Route plan");
    }
    if (command === "Pause")
      await expect(timer(page).getByRole("timer")).not.toHaveText("00:00:00");
    const saved = gate(),
      reply = gate();
    const path = p.api + "/timer" + (command === "Save details" ? "/details" : "");
    await page.route(path, async (route) => {
      if (route.request().method() === "GET") return route.continue();
      const response = await route.fetch();
      saved.open();
      await reply.wait;
      await route.fulfill({ response });
    });
    try {
      await button(page, command).click();
      await saved.wait;
      const check = page.waitForResponse(p.api + "/timer");
      await resume(page);
      await (await check).finished();
      await expect(timer(page)).toContainText(state);
      await expect(timer(page)).not.toContainText(
        /changed elsewhere|The timer changed\.|Timer started\.|Timer paused\.|Timer resumed\.|Details saved\.|Timer stopped\./,
      );
    } finally {
      reply.open();
    }
    await expect(timer(page)).toContainText(notice);
    await page.unroute(path);
  }
  await openSteps(page);
  await expect(step(page, "Start and stop a web timer")).toContainText("Done");
  expect(reads()).toBe(0);
});

test("a lost first creation updates the step on read and keeps the recovery message", async ({
  page,
}) => {
  await signUp(page, owner);
  await expect(main(page)).toContainText("No active projects.");
  const reads = countRefreshes(page);
  let id = "";
  await page.route("**/api/v1/workspaces/*/projects", async (route) => {
    const response = await route.fetch();
    id = (await response.json()).data.id;
    await route.abort();
  });
  await openSteps(page);
  await button(page, "New project").click();
  await page.getByLabel("Project name").fill("Channel");
  await button(page, "Create project").click();
  await expect(main(page).getByRole("alert")).toContainText("could not confirm");
  page.once("dialog", (d) => d.accept());
  await button(page, "Reload projects").click();
  const project = step(page, "Create a project");
  await expect(project).toContainText("Done");
  await expect(project.getByRole("link")).toHaveAttribute("href", new RegExp("/" + id + "$"));
  await expect(
    main(page).getByText("We could not confirm that the project was created.", { exact: false }),
  ).toBeFocused();
  expect(reads()).toBe(0);
});

test("a web stop needs this page's start and evidence of saved seconds", async ({ page }) => {
  const p = await personal(page);
  await page.reload();
  await openSteps(page);
  const item = step(page, "Start and stop a web timer");
  const reads = countRefreshes(page);
  await button(page, "Start session").press("Enter");
  await timer(page).getByRole("combobox").selectOption(p.id);
  // Keep the entire first timer inside one server second.
  let revision = 0;
  const url = p.api + "/timer";
  await page.route(url, async (route) => {
    const response = await page.request.get(url);
    const json = await response.json();
    if (route.request().method() === "PATCH") revision++;
    Object.assign(json.data, { revision, serverNow: "2026-03-01T10:00:00.500Z" });
    if (revision === 1)
      Object.assign(json.data, {
        state: "running",
        projectId: p.id,
        projectName: "Coastal survey",
        runningSince: "2026-03-01T10:00:00Z",
      });
    await route.fulfill({ response, json });
  });
  await button(page, "Start timer").click();
  await expect(timer(page)).toContainText("Timer started.");
  await button(page, "Stop").click();
  await expect(timer(page)).toContainText("Nothing was saved.");
  await expect(item).toContainText("To do");
  expect(reads()).toBe(0);
  // Let the timer read after Stop finish before switching to the real timer.
  await page.unrouteAll({ behavior: "wait" });
  expect(
    (
      await page.request.patch(url, {
        headers,
        data: { action: "start", projectId: p.id, revision: 0, requestKey: randomUUID() },
      })
    ).ok(),
  ).toBe(true);
  await page.reload();
  await openSteps(page);
  await expect(timer(page)).toContainText("Active session");
  await expect(timer(page).getByRole("timer")).not.toHaveText("00:00:00");
  await button(page, "Stop").click();
  await expect(timer(page)).toContainText("Timer stopped.");
  await expect(metric(page, "Worked this month")).toHaveText("<1m");
  await expect(item).toContainText("To do");
  expect(reads()).toBe(0);
});

for (const scope of ["Personal", "Project"]) {
  test(scope + " figures keep their height during loading and after Stop", async ({ page }) => {
    const p = await personal(page);
    const held = gate();
    for (const path of [
      "**/finance-history?*",
      "**/daily-work?*",
      "**/work-history/search",
      "**/github-repository",
    ])
      await page.route(path, async (route) => {
        await held.wait;
        await route.continue();
      });
    const project = scope === "Project";
    await page.goto(project ? p.path : "/app");
    const figures = main(page).locator("dl").first();
    const sizes = async () => {
      const values = [];
      for (const width of [320, 360, 400]) {
        await page.setViewportSize({ width, height: 720 });
        values.push(await figures.evaluate((el) => el.clientHeight));
      }
      return values;
    };
    const before = await sizes();
    held.open();
    await expect(figures).toContainText("No amounts reported");
    if (project) await expect(figures).toContainText("Not connected");
    await expect(figures).toContainText(project ? "0 s" : "0m");
    expect(await sizes()).toEqual(before);
    if (!project) await button(page, "Start session").click();
    if (!project) await timer(page).getByRole("combobox").selectOption(p.id);
    await button(page, "Start timer").click();
    if (project) await expect(main(page)).toContainText(/Elapsed work [1-9]/);
    else await expect(timer(page).getByRole("timer")).not.toHaveText("00:00:00");
    await button(page, project ? "Stop timer" : "Stop").click();
    await expect(metric(page, project ? "Tracked this month" : "Worked this month")).toHaveText(
      project ? /^[1-9]/ : "<1m",
    );
    await expect(figures).toContainText("No amounts reported");
    expect(await sizes()).toEqual(before);
  });
}

test("the day and month use the same project marks in both themes", async ({ page }) => {
  test.setTimeout(75000);
  const p = await personal(page, "Atlas");
  await setE2eTimeZone(owner.email, "Europe/Sofia");
  await button(page, "Hide checklist").click();
  await expect(button(page, "Hide checklist")).toHaveCount(0);
  await overviewClock(page, "2026-06-23T14:00Z");
  const date = "2026-06-22";
  const at = (clock: string) => date + "T" + clock + ":00+03:00";
  const projects = [
    ["Atlas", "purple"],
    ["Beacon", "mint"],
    ["Studio", "blue"],
    ["Orbit", "orange"],
    ["Tide", "purple"],
    ["Summit", "pink"],
  ].map(([name, color], i) => ({ name, color, id: i ? randomUUID() : p.id }));
  await withTestDatabase(async (db) => {
    await db.query("BEGIN");
    await db.query('UPDATE "Project" SET color=$2 WHERE id=$1', [p.id, projects[0]!.color]);
    for (const { id, name, color } of projects.slice(1)) {
      await db.query(
        'INSERT INTO "Project" (id,"workspaceId",name,color,"creationKey","updatedAt") VALUES($1,$2,$3,$4,gen_random_uuid(),now())',
        [id, p.workspaceId, name, color],
      );
    }
    const add = async (
      project: number,
      start: string,
      end: string,
      description: string | null,
      session?: string,
    ) => {
      const entry = randomUUID();
      await db.query(
        'INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt",description,"completedSessionId") VALUES($1,$2,$3,gen_random_uuid(),$4,$5,$6,now(),$7,$8)',
        [
          entry,
          p.workspaceId,
          projects[project]!.id,
          start,
          end,
          project < 4,
          description,
          session,
        ],
      );
      if (project < 4)
        await db.query(
          'INSERT INTO "TimeEntryPriceSegment" ("workspaceId","entryId","startsAt","endsAt","rateAmount",currency,"rateRevision") VALUES($1,$2,$3,$4,60,$5,1)',
          [p.workspaceId, entry, start, end, "EUR"],
        );
    };
    for (const [index, d] of [1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 15, 16, 17, 18, 19].entries()) {
      const prefix = "2026-06-" + String(d).padStart(2, "0") + "T";
      for (let i = 0; i < 3; i++) {
        const start = Date.parse(prefix + "06:00Z") + i * 3 * 3600000;
        const minutes = 30 + ((index * 7 + i * 2) % 11) * 15;
        await add(
          (index + i) % 5,
          new Date(start).toISOString(),
          new Date(start + minutes * 60000).toISOString(),
          "Planning",
        );
      }
    }
    await add(0, at("08:00"), at("10:30"), "Map editor");
    await add(1, at("10:00"), at("10:45"), "Review");
    await add(2, at("10:45"), at("11:05"), "Team call");
    const session = randomUUID(),
      key = randomUUID();
    await db.query(
      'INSERT INTO "ProjectTimerRequest" ("workspaceId","requestKey","projectId","inputRevision",action) VALUES($1,$2,$3,0,$4)',
      [p.workspaceId, key, projects[4]!.id, "start"],
    );
    await db.query(
      'INSERT INTO "CompletedTimerSession"(id,"workspaceId","projectId","startRequestKey","stoppedAt",description) VALUES($1,$2,$3,$4,$5,$6)',
      [session, p.workspaceId, projects[4]!.id, key, at("13:15"), "API tests"],
    );
    await add(4, at("11:05"), at("12:00"), null, session);
    await add(4, at("12:30"), at("13:15"), null, session);
    await add(3, at("13:30"), at("15:30"), "New filters");
    await add(5, at("15:30"), at("16:00"), "Sync");
    await add(1, at("16:00"), at("18:00"), "Dashboard");
    await add(2, at("18:00"), at("18:30"), "Handover");
    await db.query("COMMIT");
  });
  const lanes = ["codex", "claude", "opencode", "pi"].map((agentType, i) => {
    const start = Date.parse(at("08:00")) + i * 45 * 60000;
    const instant = (m: number) => new Date(start + m * 60000).toISOString();
    return {
      agentType,
      device: { id: p.id, name: "Studio" },
      streamId: randomUUID(),
      agentSessionId: randomUUID(),
      marks: [],
      intervals: [
        { start: instant(0), end: instant(115), state: "working" },
        { start: instant(115), end: instant(145), state: "waiting" },
        { start: instant(145), end: instant(163), state: "noData" },
        { start: instant(163), end: instant(293), state: "working" },
      ],
    };
  });
  await page.route(p.api + "/herdr-history?*", async (route) => {
    if (new URL(route.request().url()).searchParams.get("date") !== date) return route.continue();
    await route.fulfill({
      json: {
        data: {
          timeZone: "Europe/Sofia",
          from: date,
          to: date,
          complete: true,
          days: [{ observed: true }],
          totals: {
            workingMs: 980 * 60000,
            waitingMs: 120 * 60000,
            noDataMs: 72 * 60000,
            idleMs: 0,
            doneMs: 0,
          },
          detailAvailable: true,
          lanes,
        },
      },
    });
  });
  await expectPageCsp(page, await page.reload());
  const day = page.getByRole("region", { name: "Daily activity" });
  const bars = page.getByRole("region", { name: "Work activity" });
  await expect(day.locator("line")).toHaveCount(1);
  await expect(bars.locator('[aria-current="date"] > span:first-child')).toHaveText("23");
  await button(page, "Previous day").click();
  await expect(day.getByRole("button", { name: "Show all 8" })).toBeHidden();
  await day.getByRole("button", { name: "Show details" }).press("Enter");
  await expect(day.getByRole("button", { name: "Show all 8" })).toBeVisible();
  await expect(day.locator("line")).toHaveCount(0);
  await expect(day.locator("summary")).toHaveCount(4);
  await expect(day.locator("rect")).toHaveCount(9);
  await expect(day.getByRole("link").and(page.locator("li a")).first()).toContainText("Atlas");
  await expect(day.getByRole("link").and(page.locator("li a")).nth(3)).toContainText(
    "Gaps are pauses.",
  );
  await page.setViewportSize({ width: 1440, height: 960 });
  await expect(day.locator("foreignObject").first()).toContainText("Map editor");
  await day.getByRole("button", { name: "Hide details" }).click();
  expect((await timer(page).boundingBox())!.height).toBe((await day.boundingBox())!.height);
  const hatch = await day.locator('rect[fill^="url"]').first().getAttribute("fill");
  await expect(bars.locator('rect[fill^="url"]').first()).toHaveAttribute(
    "fill",
    hatch!.replace(")", "-bar)"),
  );
  await expect(rows(page)).toHaveCount(5);
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 960 });
    const monthCell = rows(page).first().getByText("This month", { exact: true }).locator("..");
    if (width === 1440) await expect(monthCell).toHaveCSS("text-align", "right");
    else await expect(monthCell).toHaveCSS("text-align", /^(start|left)$/);
    await button(page, "Start session").click();
    const select = timer(page).getByLabel("Timer project");
    expect((await select.boundingBox())!.width).toBeGreaterThan(220);
    expect(
      (await timer(page).getByRole("button", { name: "Start timer" }).boundingBox())!.height,
    ).toBeLessThan(50);
    await page.keyboard.press("Escape");
  }
  await capture(page, "full");
});

test("the session dialog keeps drafts and stops only the selected project", async ({ page }) => {
  const p = await personal(page, "Beacon");
  const task = await page.request.post(p.project + "/tasks", {
    headers,
    data: { title: "Check maps", type: "FEATURE", creationKey: randomUUID() },
  });
  expect(task.ok()).toBe(true);
  await withTestDatabase((db) =>
    db.query(
      'INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt") VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),now())',
      [p.workspaceId, "Beacon"],
    ),
  );
  await page.reload();
  const press = (name: string) => button(page, name).press("Enter");
  await press("Start session");
  const dialog = page.getByRole("dialog", { name: "Start session" });
  const project = dialog.getByRole("combobox");
  await expect(project).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(page, "Start session")).toBeFocused();
  await press("Start session");
  await project.selectOption(p.id);
  await project.selectOption("");
  await press("Close");
  await expect(button(page, "Start session")).toBeVisible();
  await press("Start session");
  await project.selectOption(p.id);
  const choice = await project.locator("option:checked").innerText();
  expect(choice).toMatch(/^Beacon · /);
  await press("Select task");
  await press("Check maps");
  const description = page.getByRole("dialog").getByLabel("Description · Optional");
  await description.fill("First route");
  page.once("dialog", (d) => d.dismiss());
  await press("Cancel");
  await expect(description).toHaveValue("First route");
  const starts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().endsWith("/timer") && r.postDataJSON().action === "start")
      starts.push(r.postDataJSON().projectId);
  });
  await press("Start timer");
  await page.keyboard.press("Enter");
  await expect(timer(page).getByRole("link", { name: choice })).toHaveAttribute(
    "href",
    p.path + "/time-entries",
  );
  await expect(timer(page)).toContainText("Check maps");
  expect(starts).toEqual([p.id]);
  await expect(timer(page).getByRole("timer")).not.toHaveText("00:00:00");
  for (const name of ["Edit details", "Reload timer"]) {
    const icon = button(page, name);
    await expect(icon).toHaveAttribute("title", name);
    const box = (await icon.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
  }
  await page.setViewportSize({ width: 2024, height: 1080 });
  await expect(timer(page)).toContainText("Timer started.");
  const geometry = () =>
    timer(page)
      .locator(":scope > div:first-child")
      .evaluate((card) =>
        Array.from(card.querySelectorAll("a, button")).map((el) => [
          el.getBoundingClientRect().toJSON(),
          getComputedStyle(el).backgroundColor,
        ]),
      );
  const before = await geometry();
  const checkCard = async () => {
    const height = (await timer(page).boundingBox())!.height;
    expect(height).toBeGreaterThanOrEqual(252);
    expect(height).toBeLessThanOrEqual(254);
    const since = (await timer(page)
      .getByText(/^Running since/)
      .boundingBox())!;
    expect(
      (await button(page, "Pause").boundingBox())!.y - since.y - since.height,
    ).toBeGreaterThanOrEqual(10);
  };
  await press("Edit details");
  await expect(description).toBeFocused();
  expect(await geometry()).toEqual(before);
  await expect(button(page, "Reload timer")).toHaveCount(0);
  await expect(button(page, "Close")).toHaveAttribute("title", "Close and keep draft");
  await press("Close");
  await expect(button(page, "Continue draft")).toHaveCount(0);
  await checkCard();
  await press("Edit details");
  await description.fill("Temporary");
  await press("Close");
  await checkCard();
  await press("Continue draft");
  await description.fill("First route");
  await press("Close");
  await page.setViewportSize({ width: 320, height: 844 });
  const projectLink = (await timer(page).getByRole("link").boundingBox())!;
  const active = (await timer(page).getByText("Active session").boundingBox())!;
  expect(projectLink.y).toBeGreaterThanOrEqual(active.y + active.height);
  expect(projectLink.x).toBe(active.x);
  await press("Edit details");
  await description.fill("Temporary");
  await description.fill("First route");
  await page.keyboard.press("Escape");
  await expect(button(page, "Edit details")).toBeVisible();
  await press("Edit details");
  await description.fill("Second route");
  await page.getByRole("dialog").getByRole("button", { name: "Pause" }).press("Enter");
  await expect(description).toHaveValue("Second route");
  await press("Close");
  await expect(timer(page)).toContainText("Paused session");
  await expect(timer(page)).not.toContainText("Running since");
  await expect(button(page, "Stop")).toBeDisabled();
  await press("Continue draft");
  await press("Save details");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(timer(page)).toContainText("Details saved.");
  await press("Resume");
  await expect(timer(page)).toContainText("Running since");
  await timer(page).getByRole("checkbox", { name: "Billable" }).check();
  const stop = page.waitForRequest((r) => r.method() === "PATCH" && r.url().endsWith("/timer"));
  await press("Stop");
  expect((await stop).postDataJSON()).toMatchObject({ action: "stop", billable: true });
  await expect(button(page, "Start session")).toBeVisible();
  const saved = await page.request.get(p.project + "/completed-timer-sessions");
  expect((await saved.json()).data).toEqual([
    expect.objectContaining({
      description: "Second route",
      task: expect.objectContaining({ id: (await task.json()).data.id }),
    }),
  ]);
});

test("a timer on a later project page can select tasks after reload", async ({ page }) => {
  const p = await personal(page);
  const task = await page.request.post(p.project + "/tasks", {
    headers,
    data: { title: "Map river", type: "FEATURE", creationKey: randomUUID() },
  });
  expect(task.ok()).toBe(true);
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt")
    SELECT gen_random_uuid(),$1,'Idle '||i,gen_random_uuid(),now()+i*interval '1 minute' FROM generate_series(1,51) i`,
      [p.workspaceId],
    ),
  );
  await page.reload();
  await button(page, "Start session").click();
  await button(page, "Load more timer projects").click();
  await page.getByLabel("Timer project").selectOption(p.id);
  await button(page, "Start timer").click();
  await expect(button(page, "Edit details")).toBeVisible();
  await page.reload();
  await button(page, "Edit details").click();
  await expect(button(page, "Select task")).toBeEnabled();
  await button(page, "Select task").click();
  await button(page, "Map river").click();
  await button(page, "Save details").click();
  await expect(timer(page)).toContainText("Details saved.");
  expect((await (await page.request.get(p.api + "/timer")).json()).data.task.id).toBe(
    (await task.json()).data.id,
  );
  await button(page, "Pause").click();
  await expect(button(page, "Resume")).toBeVisible();
  await page.goto(p.root + "/time");
  await button(page, "Edit details").click();
  await button(page, "Remove task").click();
  await button(page, "Select task").click();
  await expect(button(page, "Map river")).toBeVisible();
});
