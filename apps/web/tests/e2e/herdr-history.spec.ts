import { randomUUID } from "node:crypto";
import { Temporal } from "@js-temporal/polyfill";
import type { Page, TestInfo } from "@playwright/test";
import type { HerdrHistory } from "@devws/contracts/herdr-history";
import type { Client } from "pg";
import { formatHerdrDuration } from "../../src/components/app/herdr-format";
import { herdrBaseline } from "../fixtures/herdr-monitoring";
import { installHerdrReceiptClock } from "../fixtures/herdr-receipt-clock";
import { BASE_URL, E2E_USERS, testDatabaseUrl } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import { setE2eTimeZone, withTestDatabase } from "./support/test-db";

const headers = { origin: BASE_URL };
const today = Temporal.Now.plainDateISO("UTC");
const month = today.subtract({ months: 2 }).with({ day: 1 });
const monday = month.add({ days: 8 - month.dayOfWeek });
const date = monday.toString();
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });
const field = (page: Page, name: string) =>
  name === "Date"
    ? page.getByLabel(name, { exact: true })
    : page.getByRole("combobox", { name, exact: true });
const apply = (page: Page) => page.getByRole("button", { name: "Apply", exact: true });

async function setup(page: Page, user: { name: string; email: string }) {
  await signUp(page, user);
  await setE2eTimeZone(user.email, "UTC");
  const live = (await page
    .locator("main")
    .getByRole("link", { name: "AI agents" })
    .getAttribute("href"))!;
  const api = live.replace("/app/", "/api/v1/").replace("/herdr-monitoring", "");
  async function post(url: string, data: object): Promise<string> {
    const res = await page.request.post(api + url, { headers, data });
    expect(res.status()).toBe(201);
    return (await res.json()).data.id;
  }
  async function read(search: string): Promise<HerdrHistory> {
    const response = await page.request.get(api + "/herdr-history?" + search);
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  }
  return { live, path: live + "/history", post, read };
}

async function receipts(seed: (db: Client) => Promise<void>) {
  await withTestDatabase(async (db) => {
    const restore = await installHerdrReceiptClock(db, testDatabaseUrl());
    try {
      await seed(db);
    } finally {
      await db.query(restore);
    }
  });
}

async function stream(
  db: Client,
  device: string,
  at: number,
  ids = [randomUUID()],
  {
    durable = false,
    status = "working",
    agentType = "codex",
    heartbeat = 1,
  }: {
    durable?: boolean;
    status?: "working" | "idle";
    agentType?: "codex" | "claude";
    heartbeat?: number;
  } = {},
) {
  const base = herdrBaseline(ids, new Date(at).toISOString());
  for (const [i, o] of base.observations.entries()) {
    if (durable) o.slotId = i.toString(16).padStart(64, "0");
    o.agentType = i === 1 && durable ? "claude" : agentType;
    o.status = status;
  }
  let sequence = 0;
  async function send(seconds: number, observations: typeof base.observations = []) {
    const time = new Date(at + seconds * 1000).toISOString();
    await db.query(
      `INSERT INTO "HerdrSubmission" ("workspaceId","deviceId","submissionId","streamId",
      sequence,kind,"sentAt",digest,observations,"gapBeforeBaseline","durableSessions")
      SELECT d."workspaceId",d.id,gen_random_uuid(),$2,$3,$4,$5::text::timestamptz,$6,$7,false,$8
      FROM "HerdrDevice" d CROSS JOIN set_config('herdr_test.received_at',$5::text,true) WHERE d.id=$1`,
      [
        device,
        base.streamId,
        sequence,
        sequence === 0 ? "baseline" : observations.length ? "observations" : "heartbeat",
        time,
        Buffer.alloc(32),
        JSON.stringify(
          observations.map((o) => ({ ...o, observationId: randomUUID(), observedAt: time })),
        ),
        sequence === 0 && durable,
      ],
    );
    sequence++;
  }
  await send(0, base.observations);
  await send(heartbeat);
  return { base, send };
}

async function sample(
  page: Page,
  user: typeof E2E_USERS.agentDay | typeof E2E_USERS.agentFilter,
  name: string,
) {
  const fixture = await setup(page, user);
  const { post } = fixture;
  const deviceId = await post("/herdr-devices", { name: "North station", enroll: true });
  const profileId = await post("/herdr-profiles", { name });
  const projectId = await post("/projects", { name: "Harbour", creationKey: randomUUID() });
  const id = randomUUID();
  await receipts(async (db) => {
    const at = Date.parse(date) + 8 * 3600000;
    await stream(db, deviceId, at - 3600000, [id]);
    const { base, send } = await stream(db, deviceId, at, [id, randomUUID()], { durable: true });
    const [a, b] = base.observations;
    for (let i = 1; i <= 180; i++) {
      await send(i * 60);
      if (i === 35)
        await send(i * 60 + 1, [
          { ...a!, status: "done" },
          { ...b!, status: "idle" },
        ]);
      if (i === 50) await send(i * 60 + 1, [{ ...a!, status: "unknown" }]);
      if (i === 85)
        await send(i * 60 + 1, [
          { ...a!, status: "working" },
          { ...b!, status: "working" },
        ]);
      if (i === 110) await send(i * 60 + 1, [{ ...a!, status: "blocked" }]);
    }
    await db.query(
      'UPDATE "HerdrAgentSession" SET "profileId"=$1,"releasedAt"=$2 WHERE "deviceId"=$3 AND "agentSessionId"=$4',
      [profileId, new Date(at + 3600000), deviceId, id],
    );
    await db.query('UPDATE "HerdrAgentProfile" SET "archivedAt"=now() WHERE id=$1', [profileId]);
    await db.query(
      `INSERT INTO "HerdrAssociation" ("workspaceId","userId","deviceId","streamId","agentSessionId","projectId")
      SELECT "workspaceId","userId",id,$2,$3,$4 FROM "HerdrDevice" WHERE id=$1`,
      [deviceId, base.streamId, id, projectId],
    );
  });
  return { ...fixture, deviceId, profileId, projectId, id };
}

async function views(page: Page, info: TestInfo, period: string) {
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expectNoHorizontalScroll(page);
      expect(await scanAccessibility(page)).toEqual([]);
      await page.screenshot({
        path: info.outputPath(period + "-" + width + "-" + colorScheme + ".png"),
        fullPage: true,
      });
    }
  }
}

async function totals(page: Page, report: HerdrHistory) {
  const {
    workingMs,
    waitingMs,
    idleMs,
    doneMs,
    noDataMs,
    sessions,
    finishedTurns,
    attentionEvents,
  } = report.totals;
  await expect(page.locator("main dd")).toHaveText([
    ...[workingMs, waitingMs, idleMs, doneMs, noDataMs].map(formatHerdrDuration),
    ...[sessions, finishedTurns, attentionEvents].map(String),
  ]);
  await expect(page.locator("main time")).toHaveAttribute("datetime", /Z$/);
}

test("shows parallel runs, marks, gaps, name release and a separate legacy run", async ({
  page,
}, info) => {
  const { read, path, live, deviceId, id, post, profileId } = await sample(
    page,
    E2E_USERS.agentDay,
    "Orion",
  );
  const query = "date=" + date + "&groupBy=role";
  await expectPageCsp(page, await page.goto(path + "?" + query));
  await totals(page, await read(query));
  await expect(link(page, "History")).toHaveAttribute("aria-current", "page");
  await expect(page.locator("tbody th")).toHaveText(["Unassigned", "Unspecified"]);
  const lanes = page.getByRole("article");
  await expect(lanes).toHaveCount(3);
  const named = lanes.filter({ hasText: "Orion" });
  const layers = await named
    .locator("svg[viewBox='0 0 10000 24'] path")
    .evaluateAll((paths) =>
      paths
        .slice(1)
        .map((p) =>
          p.getAttribute("stroke-width") === "3"
            ? "mark"
            : p.hasAttribute("stroke")
              ? "short"
              : "fill",
        ),
    );
  expect(layers).toContain("fill");
  expect(layers.lastIndexOf("fill")).toBeLessThan(layers.indexOf("short"));
  expect(layers.lastIndexOf("short")).toBeLessThan(layers.indexOf("mark"));
  await expect(named.getByRole("link")).toHaveAttribute(
    "href",
    live + "/agents/" + deviceId + "/" + id + "?durable=true",
  );
  await expect(named).toContainText("Name released at");
  await expect(lanes.filter({ hasText: "Stream" }).getByRole("link")).toHaveCount(0);
  await expect(lanes.filter({ hasText: "Stream" })).toContainText(id.slice(0, 8));
  await expect(named.locator("details p")).toBeHidden();
  await views(page, info, "day");
  const show = named.locator("summary");
  await expect(show).toHaveAccessibleName(/^Show times for Orion/);
  await show.press("Enter");
  for (const text of ["Finished turn", "Input request", "Working", "Blocked", "No observations"])
    await expect(named.locator("details p")).toContainText(text);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(path + "?" + query + "&period=week");
  await totals(page, await read(query + "&period=week"));
  await expect(page.locator("tbody").first().locator("tr")).toHaveCount(7);
  await expect(page.getByRole("table", { name: "Days" }).locator("svg")).toHaveCount(7);
  await expect(page.locator("tbody tr").first().locator("td")).toHaveText(
    await page.locator("main dd").allTextContents(),
    { useInnerText: true },
  );
  await expect(page.locator("tbody").first().locator("tr").nth(1).locator("td")).toHaveText([
    "No observations",
  ]);
  await views(page, info, "week");
  const other = await post("/herdr-profiles", { name: "Orion" });
  await withTestDatabase(async (db) => {
    await db.query('UPDATE "HerdrAgentProfile" SET "archivedAt"=now() WHERE id=$1', [other]);
  });
  await page.goto(path + "?date=" + date + "&groupBy=profile&profileId=" + profileId);
  const selected = "Orion · Archived · " + profileId.slice(-8);
  await expect(field(page, "Name").locator("option:checked")).toHaveText(selected);
  await expect(page.locator("tbody th")).toHaveText([selected]);
});

test("keeps all filters and groups in documents, including before scripts and after Back", async ({
  page,
  browser,
}, info) => {
  const name = "W".repeat(60);
  const { live, path, deviceId, profileId, projectId, read, post } = await sample(
    page,
    E2E_USERS.agentFilter,
    name,
  );
  const filters = { deviceId, profileId, projectId, role: "UNSPECIFIED", agentType: "codex" };
  const search = new URLSearchParams({ date, ...filters });
  const off = await browser.newPage({
    storageState: await page.context().storageState(),

    baseURL: BASE_URL,
  });
  try {
    await off.route("**/*.js*", (route) => route.abort());
    await off.goto(path);
    await field(off, "Period").selectOption("week");
    await field(off, "Date").fill(date);
    await apply(off).click();
    await expect(link(off, date)).toBeVisible();
  } finally {
    await off.close();
  }
  await page.setViewportSize({ width: 360, height: 700 });
  const hydrated = page.waitForResponse("/api/v1/me");
  await page.goto(path + "?date=" + date);
  expect((await hydrated).ok()).toBe(true);
  await expect(link(page, "Refresh")).toBeVisible();
  await expect(page.locator("tbody th")).toHaveText(["Claude Code", "Codex"]);
  await expect(page.locator("main form")).toHaveAttribute("autocomplete", "off");
  await link(page, "Refresh").focus();
  for (let i = 0; i < 24; i++) {
    await page.keyboard.press("Tab");
    // The native calendar button has focus inside the date input's shadow tree.
    const focused = await page.evaluate(() => {
      const el = document.activeElement!;
      const rects = Array.from(el.getClientRects());
      const visible = rects.some((r) =>
        el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
      );
      return { tag: el.tagName, visible: Boolean(visible && el.closest("main")) };
    });
    expect(focused).toMatchObject({ visible: true });
    if (focused.tag === "SUMMARY") break;
  }
  await expect(page.locator("article summary").first()).toBeFocused();
  for (const [key, value] of Object.entries(filters))
    await page.locator('[name="' + key + '"]').selectOption(value);
  await field(page, "Group by").selectOption("profile");
  await field(page, "Period").selectOption("month");
  await apply(page).press("Enter");
  await expect(page.getByRole("table", { name: "By name" }).locator("tbody th")).toHaveText([
    name + " · Archived",
  ]);
  await expectNoHorizontalScroll(page);
  await expect(link(page, month.toString()).locator("../..").locator("..")).toContainText(
    "No observations",
  );
  await link(page, date).click();
  await totals(page, await read(search.toString()));
  await expect(page.locator("article")).toHaveCount(1);
  await expect(page.locator("article strong")).toHaveText("Working · 35 min");
  const summary = page.locator("main form + p").filter({ hasText: /^Filters:/ });
  await expect(summary).toHaveText(
    `Filters: Device North station, Name ${name} · Archived, Role Unspecified, Project Harbour, Agent type Codex`,
  );
  await expect(summary.locator("bdi")).toHaveText([
    "North station",
    name + " · Archived",
    "Unspecified",
    "Harbour",
    "Codex",
  ]);
  await expectNoHorizontalScroll(page);
  await expect(page.locator("article details p")).not.toContainText("Input request");
  for (const [key, value] of Object.entries(filters))
    expect(new URL(page.url()).searchParams.get(key)).toBe(value);
  await expect(field(page, "Period")).toHaveValue("day");
  await field(page, "Role").selectOption("WORKER");
  await apply(page).click();
  await expect(page.getByText("No observations", { exact: true })).toBeVisible();
  await page.goBack();
  await expect(field(page, "Role")).toHaveValue("UNSPECIFIED");
  await page.reload();
  await expect(field(page, "Name")).toHaveValue(profileId);
  await link(page, "Clear filters").click();
  await expect(page.getByText(/^Filters:/)).toHaveCount(0);
  await expect(field(page, "Group by")).toHaveValue("profile");
  await expect(page.locator("article")).toHaveCount(3);
  for (const [by, label] of [
    ["device", "North station"],
    ["project", "Harbour"],
  ] as const) {
    await field(page, "Group by").selectOption(by);
    await apply(page).click();
    await expect(page.locator("tbody th").filter({ hasText: label })).toHaveCount(1);
    if (by === "project") await expect(page.locator("tbody th").first()).toHaveText("Unassigned");
  }
  await expect(page.locator("tbody th svg").first()).toBeVisible();
  await expect(
    field(page, "Project").getByRole("option", { name: "Harbour", exact: true }),
  ).toHaveCount(1);
  const other = await post("/projects", { name: "Harbour", creationKey: randomUUID() });
  await page.reload();
  for (const id of [projectId, other]) {
    const label = "Harbour · " + id.slice(-8);
    await field(page, "Project").selectOption(id);
    await apply(page).click();
    await expect(field(page, "Project").locator("option:checked")).toHaveText(label);
    await expect(summary).toHaveText("Filters: Project " + label);
    if (id === projectId) {
      await expect(page.locator("tbody th")).toHaveText([label]);
      await expect(page.locator("article")).toHaveCount(1);
      await expect(page.locator("article")).toContainText(label);
    } else await expect(page.getByText("No observations", { exact: true })).toBeVisible();
  }
  const copy = await post("/projects", {
    name: "Harbour · " + projectId.slice(-8),
    creationKey: randomUUID(),
  });
  await post("/projects", { name: "All", creationKey: randomUUID() });
  await page.reload();
  const projects = field(page, "Project");
  const options = await projects.locator("option").allTextContents();
  expect(new Set(options).size).toBe(options.length);
  for (const id of [copy, projectId]) {
    await projects.selectOption(id);
    await apply(page).click();
    const text = await projects.locator("option:checked").innerText();
    await expect(summary.locator("bdi")).toHaveText(text);
    await expect(page.locator("article")).toHaveCount(id === copy ? 0 : 1);
    if (id === projectId) await expect(page.locator("tbody th")).toHaveText([text]);
  }
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectNoHorizontalScroll(page);
    await page.screenshot({
      path: info.outputPath("filtered-day-360-" + colorScheme + ".png"),
      fullPage: true,
    });
  }
  await withTestDatabase(async (db) => {
    await db.query('UPDATE "Project" SET name=$1 WHERE id=$2', ["Harbour Operations", projectId]);
  });
  const spaced = await post("/projects", {
    name: "Harbour  Operations",
    creationKey: randomUUID(),
  });
  await page.reload();
  for (const id of [projectId, spaced]) {
    const label = "Harbour Operations · " + id.slice(-8);
    await projects.selectOption(id);
    await apply(page).click();
    await expect(projects.locator("option:checked")).toHaveText(label);
    await expect(summary).toHaveText("Filters: Project " + label, { useInnerText: true });
    await expect(page.locator("article")).toHaveCount(id === projectId ? 1 : 0);
  }
  for (const [key, value] of Object.entries({
    profileId: await post("/herdr-profiles", { name: "Vega" }),
    deviceId: await post("/herdr-devices", { name: "Other", enroll: true }),
    projectId: await post("/projects", { name: "Lake", creationKey: randomUUID() }),
    agentType: "pi",
  })) {
    await page.goto(path + "?date=" + date + "&" + key + "=" + value);
    await expect(page.getByText("No observations", { exact: true })).toBeVisible();
    await expect(page.locator("article, main dd")).toHaveCount(0);
  }
  await page.goto(live + "/names");
  await page.getByRole("button", { name: "Archived", exact: true }).click();
  const doc = page.waitForResponse(
    (r) => r.request().isNavigationRequest() && r.url().includes("/history?"),
  );
  const historyReady = page.waitForResponse("/api/v1/me");
  await link(page, "History for " + name).press("Enter");
  expect((await doc).ok()).toBe(true);
  expect((await historyReady).ok()).toBe(true);
  await expect(field(page, "Period")).toHaveValue("month");
  await expect(field(page, "Name")).toHaveValue(profileId);
  await expect(field(page, "Date")).toHaveValue(today.toString());
  const check = page.waitForResponse("/api/v1/me");
  await page.goBack();
  expect((await check).ok()).toBe(true);
  expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
  await page.goForward();
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.locator("body")).not.toContainText(name);
});

async function checkAxis(page: Page) {
  for (const width of [640, 690, 1279, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const boxes = await page
      .getByText(/Upper marks show/)
      .locator("+ div > span:visible")
      .evaluateAll((spans) =>
        spans.map((span) => {
          const { left, right } = span.getBoundingClientRect();
          return { left, right };
        }),
      );
    expect(boxes).toHaveLength(width < 1280 ? 2 : 5);
    for (let i = 1; i < boxes.length; i++)
      expect(boxes[i]!.left).toBeGreaterThan(boxes[i - 1]!.right);
  }
}

test("handles empty history, date limits, bad filters and both Sofia clock changes", async ({
  page,
}, info) => {
  const { path, post, read } = await setup(page, E2E_USERS.agentDates);
  await page.goto(path);
  await expect(page.getByText("No observations", { exact: true })).toBeVisible();
  await expect(page.locator("main dd")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();
  const earliest = today.subtract({ months: 13 });
  await page.goto(path + "?date=" + earliest.toString());
  await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled();
  await link(page, "Next").click();
  await expect(field(page, "Date")).toHaveValue(earliest.add({ days: 1 }).toString());
  for (const period of ["week", "month"]) {
    await page.goto(path + "?period=" + period + "&date=" + date);
    await link(page, "Today").click();
    await expect(link(page, today.toString())).toBeVisible();
    await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();
    await link(page, "Previous").click();
    await expect(link(page, "Next")).toBeVisible();
  }
  for (const item of [
    "deviceId=" + randomUUID(),
    "profileId=" + randomUUID(),
    "projectId=" + randomUUID(),
    "role=BAD",
    "agentType=bad",
    "deviceId=no",
    "groupBy=x",
    "period=day&period=week",
    "date=" + today.add({ days: 1 }).toString(),
    "date=" + earliest.subtract({ days: 1 }).toString(),
  ]) {
    await page.goto(path + "?" + item);
    await expect(link(page, "Back to History")).toHaveAttribute("href", path);
    await expect(page.locator("main form,main time")).toHaveCount(0);
  }
  const device = await post("/herdr-devices", { name: "West", enroll: true });
  const params = { period: "week", groupBy: "device", agentType: "codex", deviceId: device };
  await setE2eTimeZone(E2E_USERS.agentDates.email, "Pacific/Pago_Pago");
  await page.goto(path + "?" + new URLSearchParams(params));
  const previous = await field(page, "Date").inputValue();
  await setE2eTimeZone(E2E_USERS.agentDates.email, "Pacific/Kiritimati");
  expect(
    new URL((await link(page, "Refresh").getAttribute("href"))!, BASE_URL).searchParams.get("date"),
  ).toBe(previous);
  await link(page, "Today").click();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual(params);
  const current = (await read("")).from;
  expect(previous).not.toEqual(current);
  await expect(field(page, "Date")).toHaveValue(current);
  await link(page, "Refresh").click();
  expect(new URL(page.url()).searchParams.get("date")).toBe(current);
  const zone = "Europe/Sofia";
  await setE2eTimeZone(E2E_USERS.agentDates.email, zone);
  const changes = [3, 10]
    .map((m) => {
      let last = today.with({ month: m, day: 31 });
      if (Temporal.PlainDate.compare(last, today) >= 0) last = last.subtract({ years: 1 });
      return last.subtract({ days: last.dayOfWeek % 7 });
    })
    .sort(Temporal.PlainDate.compare);
  await receipts(async (db) => {
    for (const day of changes) {
      const adjacent = day === changes[0];
      const { send, base } = await stream(
        db,
        device,
        day.toZonedDateTime(zone).epochMilliseconds + (adjacent ? 3422000 : 3601000),
        undefined,
        { heartbeat: 0, status: adjacent ? "idle" : "working" },
      );
      const observation = base.observations[0]!;
      if (adjacent) {
        await send(60);
        await send(120);
        await send(179, [{ ...observation, status: "working" }]);
        await send(180);
        await send(182, [observation]);
        for (const second of [242, 302, 362, 422]) await send(second);
      }
      await send(adjacent ? 439 : 3, [{ ...observation, status: "unknown" }]);
    }
  });
  for (const day of changes) {
    await page.goto(path + "?date=" + day.toString());
    await expect(
      page.getByRole("heading", { name: "Timeline · " + (day.month === 3 ? 23 : 25) + " h" }),
    ).toBeVisible();
    await checkAxis(page);
    if (day === changes[0]) {
      await expect(page.locator("article details p")).toContainText(
        /00:57:02 .*Idle.*01:00:01 .*01:00:04 .*Working.*01:04:21 .*Idle/s,
      );
      await inspectIntervals(page, info, "adjacent");
      const svg = page.locator("article svg");
      await expect(svg.locator("path").last()).toHaveAttribute(
        "class",
        (await svg.locator('path[fill="currentColor"]').first().getAttribute("class"))!,
      );
    }
  }
  await expect(page.locator("article details p")).toContainText(/01:00:01 .*01:00:04 .*Working/);
  await inspectIntervals(page, info, "short");
  await setE2eTimeZone(E2E_USERS.agentDates.email, "UTC");
  await link(page, "Refresh").click();
  await expect(page.getByText(/extends beyond this day/)).toBeVisible();
  await expect(page.locator("main time").locator("..")).toContainText("UTC");
  await checkAxis(page);
});

async function inspectIntervals(page: Page, info: TestInfo, example: string) {
  await expect(
    page.getByText(/Very short intervals are drawn wider than they are\./),
  ).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  const lane = page.locator("article").first();
  const paths = lane.locator('svg path[fill="currentColor"]');
  const states = example === "short" ? 1 : example === "adjacent" ? 2 : 3;
  await expect(paths).toHaveCount(states);
  for (const path of await paths.all()) await expect(path).not.toHaveAttribute("stroke");
  const strokes = lane.locator('svg path[fill="none"]');
  await expect(strokes).toHaveCount(states);
  for (const path of await strokes.all()) {
    await expect(path).toHaveAttribute("stroke", "currentColor");
    await expect(path).toHaveAttribute("vector-effect", "non-scaling-stroke");
    await expect(path).toHaveCSS("stroke-width", "1px");
  }
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await lane.screenshot({ path: info.outputPath(example + "-" + colorScheme + ".png") });
  }
}

test("refresh continues pending days and explains missing detail, oversized dates and device limits", async ({
  page,
}, info) => {
  const { path, post } = await setup(page, E2E_USERS.agentLimits);
  const device = await post("/herdr-devices", { name: "South", enroll: true });
  const second = await post("/herdr-devices", { name: "South", enroll: true });
  const revoked = await post("/herdr-devices", { name: "North", enroll: true });
  const saturday = monday.add({ days: 5 }).toString();
  const sunday = monday.add({ days: 6 }).toString();
  await receipts(async (db) => {
    for (let i = 0; i < 5; i++)
      await stream(db, device, Date.parse(date) + 86400000 * i, undefined, { agentType: "claude" });
    for (const day of [saturday, sunday])
      await stream(db, second, Date.parse(day), undefined, { status: "idle" });
    await stream(db, revoked, Date.parse(sunday));
    await db.query('UPDATE "HerdrDevice" SET "revokedAt"=now() WHERE id=$1', [revoked]);
  });
  await page.goto(path + "?period=week&date=" + date);
  const pending = page.getByText(monday.add({ days: 2 }).toString() + " · Refresh to continue.");
  await expect(pending).toBeVisible();
  await link(page, "Refresh").click();
  await expect(pending).toHaveCount(0);
  await withTestDatabase(async (db) => {
    await db.query('DELETE FROM "HerdrSubmission" WHERE "deviceId"=$1', [device]);
    await db.query(
      `INSERT INTO "HerdrHistoryDay" ("workspaceId","deviceId","startAt","endAt",date,"timeZone",complete)
      SELECT "workspaceId",id,$2::date,$2::date+1,$2::date,'UTC',false FROM "HerdrDevice" WHERE id=$1`,
      [device, saturday],
    );
  });
  await link(page, date).click();
  await expect(page.getByText("Exact times are not available for this day.")).toBeVisible();
  await expect(page.locator("dd").first()).toHaveText("1 min 30 s");
  await page.goto(path + "?period=week&groupBy=device&date=" + date);
  await expect(page.getByText(saturday + " · This day is too large to calculate.")).toBeVisible();
  const dayRow = (day: string) => page.getByRole("row").filter({ has: link(page, day) });
  const incompleteIdle = [
    "Unknown",
    "Unknown",
    "1 min 30 s",
    "Unknown",
    "1 s",
    "1",
    "Unknown",
    "Unknown",
  ];
  const heading = (name: string) => page.getByRole("heading", { name, exact: true });
  await expect(heading("Agent time · Incomplete")).toBeVisible();
  await expect(heading("By device · Incomplete")).toBeVisible();
  await expect(page.getByRole("rowheader", { name: "North · Revoked", exact: true })).toBeVisible();
  await expect(page.locator("dd").nth(1)).toHaveText("Unknown");
  await expect(dayRow(saturday)).toContainText("Incomplete");
  await expect(dayRow(saturday).locator("td")).toHaveText(incompleteIdle, { useInnerText: true });
  await expect(dayRow(sunday)).not.toContainText("Incomplete");
  await expect(dayRow(sunday).locator("td")).toHaveText(
    ["1 min 30 s", "0 s", "1 min 30 s", "0 s", "2 s", "2", "0", "0"],
    { useInnerText: true },
  );
  for (const id of [device, second]) {
    const label = "South · " + id.slice(-8);
    await expect(field(page, "Device").locator('option[value="' + id + '"]')).toHaveText(label);
    await expect(page.getByRole("rowheader", { name: label })).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: label }).locator("td").nth(1)).toHaveText(
      "Unknown",
      { useInnerText: true },
    );
  }
  await views(page, info, "incomplete-week");
  await withTestDatabase(async (db) => {
    await db.query('UPDATE "HerdrDevice" SET name=$1 WHERE id=$2', ["North", second]);
  });
  await page.reload();
  for (const label of ["North", "North · Revoked"]) {
    await expect(
      field(page, "Device").getByRole("option", { name: label, exact: true }),
    ).toHaveCount(1);
    await expect(page.getByRole("rowheader", { name: label, exact: true })).toBeVisible();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await withTestDatabase(async (db) => {
    // Isolate the device limit from the oversized date.
    await db.query(
      'DELETE FROM "HerdrHistoryDay" WHERE "deviceId"=$1 AND date=$2::date AND NOT complete',
      [device, saturday],
    );
    await db.query(
      `INSERT INTO "HerdrDevice" ("workspaceId","userId","credentialDigest")
      SELECT "workspaceId","userId",$2 FROM "HerdrDevice",generate_series(1,18) WHERE id=$1`,
      [device, Buffer.alloc(32)],
    );
  });
  await page.goto(path + "?period=month&agentType=codex&date=" + sunday);
  await expect(page.getByText(/too large to calculate/)).toHaveCount(0);
  await expect(page.getByText(/Choose one device/)).toBeVisible();
  await expect(page.getByText(/not shown/)).toBeVisible();
  await expect(dayRow(sunday)).toContainText("Incomplete");
  await expect(dayRow(sunday).locator("td")).toHaveText(incompleteIdle, { useInnerText: true });
  await expect(dayRow(month.toString()).locator("td")).toHaveText(Array(8).fill("Unknown"), {
    useInnerText: true,
  });
  for (const period of ["month", "day"]) {
    if (period === "day") await link(page, sunday).click();
    await expect(heading("Agent time · Incomplete")).toBeVisible();
    await expect(heading("By agent type · Incomplete")).toBeVisible();
    const values =
      period === "day"
        ? incompleteIdle
        : ["Unknown", "Unknown", "3 min", "Unknown", "2 s", "2", "Unknown", "Unknown"];
    await expect(page.locator("main dd")).toHaveText(values);
    await expect(page.getByRole("row").filter({ hasText: "Codex" }).locator("td")).toHaveText(
      values,
      { useInnerText: true },
    );
  }
  await field(page, "Device").selectOption(revoked);
  await apply(page).click();
  await expect(page.getByText(/Choose one device|not shown/)).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("Incomplete");
  await expect(page.locator("dd")).toHaveText([
    "1 min 30 s",
    "0 s",
    "0 s",
    "0 s",
    "1 s",
    "1",
    "0",
    "0",
  ]);
});

test("keeps 3000 intervals in 60 keyboard-accessible lanes", async ({ page }, info) => {
  const { path, post, read } = await setup(page, E2E_USERS.agentLarge);
  const device = await post("/herdr-devices", { name: "East", enroll: true });
  await receipts(async (db) => {
    const { base, send } = await stream(
      db,
      device,
      Date.parse(date),
      Array.from({ length: 60 }, () => randomUUID()),
    );
    for (let i = 2; i <= 49; i++)
      await send(
        i,
        base.observations.map((o) => ({ ...o, status: i % 2 ? "working" : "idle" })),
      );
  });
  const result = await read("date=" + date + "&detail=true");
  expect(result.lanes!.reduce((sum, l) => sum + l.intervals.length, 0)).toBe(3000);
  const ready = page.waitForResponse("/api/v1/me");
  await page.goto(path + "?date=" + date);
  expect((await ready).ok()).toBe(true);
  await totals(page, result);
  await expect(page.locator("article")).toHaveCount(60);
  await expect(page.locator("article svg path")).toHaveCount(60 * 7);
  const last = page.locator("article").last();
  await expect(last.locator("summary")).toBeVisible();
  await last.locator("summary").scrollIntoViewIfNeeded();
  await last.locator("summary").focus();
  await expect(last.locator("summary")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(last.locator("details p")).toBeVisible();
  expect((await last.locator("details p").innerText()).split("\n")).toHaveLength(50);
  await inspectIntervals(page, info, "capacity");
  const other = await post("/herdr-devices", { name: "Extra", enroll: true });
  await receipts(async (db) => {
    await stream(db, other, Date.parse(date));
  });
  await page.reload();
  await expect(page.getByText(/not shown/)).toBeVisible();
  await expect(page.locator("main")).not.toContainText("Incomplete");
  await totals(page, await read("date=" + date));
});
