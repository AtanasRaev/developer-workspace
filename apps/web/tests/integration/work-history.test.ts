import { createHash, randomUUID } from "node:crypto";
import type {
  AllWorkHistory,
  WorkIntervals,
  WorkDays,
  DailyWork,
  DevelopmentCostReport,
  ProjectCurrency,
  ProjectFigures,
  TimeSummary,
  WorkHistory,
} from "@devws/contracts";
import { Client, type QueryConfig, type QueryResult } from "pg";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { GET as projectFigures } from "@/app/api/v1/workspaces/[id]/project-figures/route";
import { GET as dailyWork } from "@/app/api/v1/workspaces/[id]/daily-work/route";
import { GET as timeSummary } from "@/app/api/v1/workspaces/[id]/time-summary/route";
import { GET as costReport } from "@/app/api/v1/workspaces/[id]/development-cost-report/route";
import { POST as searchAll } from "@/app/api/v1/work-history/search/route";
import { GET, POST } from "@/app/api/v1/workspaces/[id]/work-history/search/route";
import { DELETE as remove, PATCH as transfer } from "@/app/api/v1/workspaces/[id]/members/route";
import { POST as issue } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { PATCH as correct } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import { PATCH as timer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { dayBounds } from "@/lib/calendar-range";
import { getDb } from "@/lib/db";
import { historyGitHub } from "@/modules/github-repositories/work-history";
import * as clock from "@/modules/invoices/clock";
import { API_BASE_URL, apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());
const headers = { origin: BASE_URL, "content-type": "application/json" };
const day = { from: "2025-01-02", to: "2025-01-02" };
const at = (seconds: number) => new Date(Date.parse(day.from) + seconds * 1000);
const instant = (seconds: number) => at(seconds).toISOString().replace(".000Z", "Z");
const emptyTotals = { rows: 0, inRangeSeconds: 0, amounts: [], hasMissingRate: false };
type Scope = { workspaceId: string; projectId: string };
type Query = Record<string, string | boolean>;
type Detail = {
  taskId?: string;
  description?: string;
  timerUserId?: string;
  completedSessionId?: string;
  billable?: boolean | null;
};
type Price = [until: number, currency?: ProjectCurrency, rate?: string];

async function project(workspaceId: string) {
  const { id: projectId } = await db.project.create({
    data: { workspaceId, creationKey: randomUUID(), name: "Work" },
  });
  const scope = { workspaceId, projectId };
  const task = await db.task.create({
    data: { ...scope, creationKey: randomUUID(), type: "FEATURE", title: "Überprüfung 🦊" },
  });
  return { scope, task };
}
async function fixture(team = false) {
  const owner = await createSignedInUser(db, "owner@example.com");
  const id = team
    ? await createTeamWorkspace(db, owner.userId)
    : (await db.workspace.findFirstOrThrow({ where: { ownerId: owner.userId } })).id;
  const { scope, task } = await project(id);
  const path = `/workspaces/${id}/work-history/search`;
  const read = (
    query: Query = day,
    cookie: string | undefined = owner.cookie,
    authorization?: string,
  ) =>
    apiRequest(
      (request, context) => {
        expect(request.url).toBe(API_BASE_URL + path);
        return POST(request, context);
      },
      path,
      {
        method: "POST",
        params: { id },
        cookie: authorization ? undefined : cookie,
        headers: authorization ? { ...headers, authorization } : headers,
        body: JSON.stringify(query),
      },
    );
  const history = async (query: Query = day, cookie?: string): Promise<WorkHistory> => {
    const response = await read(query, cookie);
    const body = await response.json();
    expect(response.status, JSON.stringify(body.error)).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return body.data;
  };
  const readDaily = (query: Record<string, string>, cookie?: string, authorization?: string) =>
    apiRequest(dailyWork, `/workspaces/${id}/daily-work?${new URLSearchParams(query)}`, {
      params: { id },
      cookie,
      headers: authorization ? { authorization } : {},
    });
  const daily = async (
    query: Record<string, string> = day,
    cookie = owner.cookie,
  ): Promise<DailyWork> => {
    const response = await readDaily(query, cookie);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return (await response.json()).data;
  };
  return { owner, id, scope, task, history, read, path, readDaily, daily };
}
function readFigures(id: string, cookie?: string, ids: string[] = [], authorization?: string) {
  const query = new URLSearchParams(ids.map((value) => ["projectId", value]));
  return apiRequest(projectFigures, `/workspaces/${id}/project-figures?${query}`, {
    params: { id },
    cookie,
    headers: authorization ? { authorization } : {},
  });
}

async function figures(id: string, cookie: string, ids?: string[]): Promise<ProjectFigures> {
  const response = await readFigures(id, cookie, ids);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("set-cookie")).toBeNull();
  return (await response.json()).data;
}

async function session(scope: Scope, { timerUserId, description, taskId }: Detail = {}) {
  const requestKey = randomUUID();
  await db.projectTimerRequest.create({
    data: {
      ...scope,
      requestKey,
      inputRevision: 0,
      action: "start",
      timerUserId,
      memberRequestKey: timerUserId ? randomUUID() : null,
    },
  });
  return db.completedTimerSession.create({
    data: { ...scope, startRequestKey: requestKey, stoppedAt: at(300), description, taskId },
  });
}
async function entry(
  scope: Scope,
  from: number,
  to: number,
  detail: Detail = {},
  prices: Price[] = [],
) {
  let start = from;
  return db.timeEntry.create({
    data: {
      ...scope,
      creationKey: randomUUID(),
      startsAt: at(from),
      endsAt: at(to),
      billable: prices.length > 0,
      ...detail,
      priceSegments: {
        create: prices.map(([until, currency, rateAmount]) => {
          const startsAt = at(start);
          start = until;
          return {
            startsAt,
            endsAt: at(until),
            currency,
            rateAmount,
            rateRevision: currency ? 1 : null,
          };
        }),
      },
    },
  });
}
it("clips work and saved prices at both limits but returns the whole mixed session", async () => {
  const { scope, task, history } = await fixture();
  const linked = await session(scope, { taskId: task.id, description: "Investigation" });
  const link = { completedSessionId: linked.id };
  await entry(scope, -60, 120, link, [[30, "EUR", "60"], [90, "EUR", "120"], [120]]);
  await entry(scope, 180, 240, { ...link, billable: false }, [[240, "USD", "50"]]);
  await entry(scope, 86340, 86460, link, [[86460, "JPY", "90"]]);
  const whole = await history();
  expect(whole.totals).toEqual({
    rows: 1,
    inRangeSeconds: 240,
    hasMissingRate: true,
    amounts: [
      { currency: "EUR", amount: "2.50" },
      { currency: "JPY", amount: "2" },
    ],
  });
  expect(whole.items).toEqual([
    {
      kind: "session",
      id: linked.id,
      project: { id: scope.projectId, name: "Work", color: null, icon: null, archived: false },
      task: { id: task.id, title: task.title, archived: false },
      description: "Investigation",
      startedAt: at(-60).toISOString(),
      endedAt: at(86460).toISOString(),
      workedSeconds: 360,
      pausedSeconds: 86160,
      intervalCount: 3,
      inRangeSeconds: 240,
      invoice: null,
      billable: null,
      hasMissingRate: true,
      amounts: [
        { currency: "EUR", amount: "3.50" },
        { currency: "JPY", amount: "3" },
      ],
    },
  ]);
  for (const billable of [true, false])
    expect((await history({ ...day, billable })).totals).toEqual(emptyTotals);
  const prior = await history({ from: "2025-01-01", to: "2025-01-01", missingRate: true });
  expect(prior.items[0]).toEqual({ ...whole.items[0], inRangeSeconds: 60 });
  expect(prior.totals).toEqual({
    rows: 1,
    inRangeSeconds: 60,
    hasMissingRate: false,
    amounts: [{ currency: "EUR", amount: "1.00" }],
  });
});

it("checks combined filters against independent sums and rounds once across rows", async () => {
  const { scope, task, history } = await fixture();
  const details = { taskId: task.id, description: "match" };
  const linked = await session(scope, details);
  const link = { completedSessionId: linked.id };
  const seconds = [9, 7, 5];
  await entry(scope, -10, 10, link, [[9, "EUR", "1.0001"], [10]]);
  await entry(scope, 20, 28, link, [[27, "EUR", "1.0001"], [28]]);
  const manual = await entry(scope, 30, 36, details, [[35, "EUR", "1.0001"], [36]]);
  await entry(scope, 40, 50, { ...details, description: "different" }, [[50]]);
  await entry(scope, 50, 60, { description: "match" }, [[60]]);
  await entry(scope, 60, 70, details, [[70, "EUR", "99"]]);
  await entry(scope, 70, 80, { ...details, billable: false }, [[80]]);
  await entry(scope, 86400, 86410, details, [[86410]]);
  const other = await project(scope.workspaceId);
  await entry(other.scope, 80, 90, { description: "match" }, [[90]]);
  const filters = {
    ...day,
    projectId: scope.projectId,
    taskId: task.id,
    q: "MATCH",
    billable: true,
    missingRate: true,
  };
  const result = await history(filters);
  expect(result.items.map((item) => item.id)).toEqual([manual.id, linked.id]);
  expect(result.items[0]).toMatchObject({
    kind: "entry",
    description: "match",
    task: { id: task.id },
    billable: true,
    amounts: [{ currency: "EUR", amount: "0.00" }],
  });
  const sum = seconds.reduce((a, b) => a + b, 0);
  expect(result.totals).toEqual({
    rows: 2,
    inRangeSeconds: sum + seconds.length,
    hasMissingRate: true,
    amounts: [{ currency: "EUR", amount: ((sum * 1.0001) / 3600).toFixed(2) }],
  });
  expect((await history({ ...day, projectId: other.scope.projectId })).totals).toEqual({
    rows: 1,
    inRangeSeconds: 10,
    hasMissingRate: true,
    amounts: [],
  });
  expect((await history({ ...day, billable: false })).totals).toEqual({
    ...emptyTotals,
    rows: 1,
    inRangeSeconds: 10,
  });
  expect((await history({ ...day, taskId: task.id })).totals?.rows).toBe(5);
});

it("uses corrected intervals, ignores pauses and skips sessions without entries", async () => {
  const { id, owner, scope, history } = await fixture();
  await session(scope, { description: "Old stop" });
  const linked = await session(scope);
  const link = { completedSessionId: linked.id };
  await entry(scope, -100, 0, link);
  const moved = await entry(scope, 86400, 86500, link);
  const legacy = await entry(scope, 100, 110, { billable: null });
  const before = await history();
  expect(before.items).toMatchObject([
    {
      id: legacy.id,
      kind: "entry",
      billable: null,
      task: null,
      description: null,
      intervalCount: 1,
    },
  ]);
  const { projectId } = scope;
  expect(
    (
      await apiRequest(
        correct,
        `/workspaces/${id}/projects/${projectId}/time-entries/${moved.id}`,
        {
          params: { id, projectId, entryId: moved.id },
          cookie: owner.cookie,
          method: "PATCH",
          headers,
          body: JSON.stringify({ revision: 0, startsAt: instant(120), endsAt: instant(150) }),
        },
      )
    ).status,
  ).toBe(200);
  expect((await history()).items).toMatchObject([
    {
      id: linked.id,
      endedAt: at(150).toISOString(),
      workedSeconds: 130,
      inRangeSeconds: 30,
      pausedSeconds: 120,
      intervalCount: 2,
    },
    { id: legacy.id },
  ]);
});
it("searches literal substrings in current titles and descriptions, including archived work", async () => {
  const { scope, task, history, read } = await fixture();
  await db.project.update({ where: { id: scope.projectId }, data: { color: "blue", icon: "sun" } });
  const linked = await session(scope, { taskId: task.id, description: "A%Q A_Q A\\Q 🔬🦊" });
  await entry(scope, 0, 10, { completedSessionId: linked.id });
  const manual = await entry(scope, 10, 20, { taskId: task.id, description: "Werkstatt" });
  await entry(scope, 20, 30, { description: "AxQ AQ" });
  const find = async (q: string) => (await history({ ...day, q })).items.map((item) => item.id);
  for (const q of ["a%q", "A_q", "a\\q", "🔬🦊"]) expect(await find(q)).toEqual([linked.id]);
  expect(await find("  ÜBERPRÜFUNG 🦊  ")).toEqual([manual.id, linked.id]);
  expect(await find("KSTATT")).toEqual([manual.id]);
  const archivedAt = new Date();
  await db.task.update({ where: { id: task.id }, data: { archivedAt, title: "Änderung" } });
  await db.project.update({
    where: { id: scope.projectId },
    data: { archivedAt, name: "Renamed", color: "mint", icon: "orbit" },
  });
  expect(await find("über")).toEqual([]);
  const renamed = await history({ ...day, q: "änder" });
  expect(renamed.items).toHaveLength(2);
  for (const row of renamed.items)
    expect(row).toMatchObject({
      task: { title: "Änderung", archived: true },
      project: { archived: true, name: "Renamed", color: "mint", icon: "orbit" },
    });
  expect(await find("🦊".repeat(100))).toEqual([]);
  for (const q of [" ", " 🦊 ", "🦊".repeat(101), "a\0b"])
    expect((await read({ q })).status).toBe(400);
});

it("keeps search text in the POST body and out of URLs, logs and errors", async () => {
  const { id, owner, read, path } = await fixture();
  const options = { params: { id }, cookie: owner.cookie };
  const get = await apiRequest(GET, path, options);
  expect(get.status).toBe(405);
  expect(get.headers.get("allow")).toBe("POST, OPTIONS");
  const post = (body: string, requestHeaders: Record<string, string> = headers) =>
    apiRequest(POST, path, { ...options, method: "POST", headers: requestHeaders, body });
  expect((await post("{}", { "content-type": "application/json" })).status).toBe(403);
  expect((await post("{}", { ...headers, origin: "https://example.net" })).status).toBe(403);
  expect((await post("{}", { ...headers, "content-type": "text/plain" })).status).toBe(400);
  expect((await post("{}".padEnd(4096))).status).toBe(200);
  expect((await post("{}".padEnd(4097))).status).toBe(413);
  const where = { userId: owner.userId };
  const expiresAt = new Date(Date.now() + 60_000);
  await db.session.updateMany({ where, data: { expiresAt } });
  const logs = captureLogs();
  try {
    const text = "PrivateSearchValue";
    for (const [q, status] of [
      [text, 200],
      [text.repeat(8), 400],
    ] as const) {
      const response = await read({ q });
      expect(response.status).toBe(status);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(await response.text()).not.toContain(text);
    }
    const requests = logs.lines().filter((line) => line.event === "api.request");
    expect(requests).toHaveLength(2);
    expect(await db.session.count({ where: { ...where, expiresAt } })).toBe(1);
    for (const request of requests)
      expect(request).toMatchObject({
        method: "POST",
        route: "/api/v1/workspaces/[id]/work-history/search",
      });
    expect(logs.text()).not.toMatch(/PrivateSearchValue|\?q=/);
  } finally {
    logs.restore();
  }
});

it("matches both forms of Greek sigma in titles, descriptions and totals", async () => {
  const { scope, task, history } = await fixture();
  await db.task.update({ where: { id: task.id }, data: { title: "ΚΟΣΜΟΣ" } });
  const linked = await session(scope, { taskId: task.id });
  await entry(scope, 0, 10, { completedSessionId: linked.id });
  const manual = await entry(scope, 10, 30, { description: "ΚΟΣΜΟΣ" });
  const other = await entry(scope, 30, 40, { description: "φως" });
  for (const q of ["ΚΟΣ", "κος", "κοσ", "ΚοΣ", "κοσμοσ", "κοσμος"]) {
    const { items, totals } = await history({ ...day, q });
    expect(
      items.map((item) => item.id),
      q,
    ).toEqual([manual.id, linked.id]);
    expect(totals).toEqual({ ...emptyTotals, rows: 2, inRangeSeconds: 30 });
  }
  for (const q of ["ΦΩΣ", "φωσ"]) {
    expect((await history({ ...day, q })).items.map((item) => item.id)).toEqual([other.id]);
  }
});

it("pages equal end times, distinguishes equal IDs across kinds and binds every filter", async () => {
  const { scope, task, history, read, owner } = await fixture();
  const linked = await session(scope);
  // Place the two rows with the same ID on opposite sides of the first cursor.
  const keys = Array.from({ length: 101 }, (_, i) =>
    i === 49 ? linked.id : (i < 49 ? "ffffffff" : "00000000") + randomUUID().slice(8),
  )
    .sort()
    .reverse();
  await db.timeEntry.createMany({
    data: keys.map((id) => ({
      ...scope,
      id,
      creationKey: randomUUID(),
      startsAt: at(0),
      endsAt: at(10),
      billable: false,
    })),
  });
  await entry(scope, 0, 10, { completedSessionId: linked.id });
  const first = await history();
  expect(first.items).toHaveLength(50);
  expect(first.totals).toEqual({ ...emptyTotals, rows: 102, inRangeSeconds: 1020 });
  const cursor = first.nextCursor!;
  const changedFilters: Query[] = [
    { from: "2025-01-01" },
    { to: "2025-01-03" },
    { projectId: scope.projectId },
    { taskId: task.id },
    { q: "hi" },
    { billable: false },
    { missingRate: true },
    { cursor: cursor.slice(1) },
  ];
  for (const changes of changedFilters) {
    expect((await read({ ...day, cursor, ...changes })).status).toBe(400);
  }
  await entry(scope, 10, 20);
  const second = await history({ ...day, cursor });
  const third = await history({ ...day, cursor: second.nextCursor! });
  expect(second.items).toHaveLength(50);
  expect(third.items).toHaveLength(2);
  expect(third.nextCursor).toBeNull();
  expect(second).not.toHaveProperty("totals");
  expect(third).not.toHaveProperty("totals");
  expect(
    [...first.items, ...second.items, ...third.items].map(({ id, kind }) => [id, kind]),
  ).toEqual(
    keys.flatMap((id) =>
      id === linked.id
        ? [
            [id, "session"],
            [id, "entry"],
          ]
        : [[id, "entry"]],
    ),
  );
  await db.userPreferences.update({
    where: { userId: owner.userId },
    data: { timezone: "Europe/Sofia" },
  });
  expect((await read({ ...day, cursor })).status).toBe(400);
});

it("uses the caller's time zone, clips both clock changes and validates local dates", async () => {
  const { scope, owner, history, read } = await fixture();
  const zone = (timezone: string) =>
    db.userPreferences.update({ where: { userId: owner.userId }, data: { timezone } });
  for (const [timezone, date, hours] of [
    ["America/New_York", "2025-03-09", 23],
    ["Europe/Sofia", "2025-10-26", 25],
  ] as const) {
    await zone(timezone);
    const midnight = Date.parse(date);
    await db.timeEntry.create({
      data: {
        ...scope,
        creationKey: randomUUID(),
        startsAt: new Date(midnight - 86400000),
        endsAt: new Date(midnight + 172800000),
      },
    });
    const single = await history({ from: date, to: date });
    const combined = await all(owner.cookie, {
      from: date,
      to: date,
      workspaceId: scope.workspaceId,
    });
    expect(combined.items).toMatchObject(single.items);
    expect(combined.days).toMatchObject([{ rows: 1, inRangeSeconds: hours * 3600 }]);
    expect(combined.totals.inRangeSeconds).toBe(hours * 3600);
    expect(single).toMatchObject({
      timeZone: timezone,
      timeZoneFallback: false,
      from: date,
      to: date,
      totals: { rows: 1, inRangeSeconds: hours * 3600 },
      items: [{ workedSeconds: 72 * 3600, inRangeSeconds: hours * 3600 }],
    });
  }
  for (const [timezone, date] of [
    ["America/New_York", "0000-12-31"],
    ["Asia/Kathmandu", "0000-12-31"],
    ["Asia/Kathmandu", "0001-01-01"],
  ] as const) {
    await zone(timezone);
    expect(await history({ from: date, to: date })).toMatchObject({
      timeZone: timezone,
      from: date,
      to: date,
      totals: emptyTotals,
      items: [],
    });
  }
  await zone("Pacific/Apia");
  const skip = Date.parse("2011-12-30T10:00:00Z");
  await db.timeEntry.create({
    data: {
      ...scope,
      creationKey: randomUUID(),
      startsAt: new Date(skip - 1000),
      endsAt: new Date(skip + 1000),
    },
  });
  expect((await history({ from: "2011-12-30", to: "2011-12-30" })).totals).toEqual(emptyTotals);
  await zone("Not/AZone");
  expect(await history(day)).toMatchObject({ ...day, timeZone: "UTC", timeZoneFallback: true });
  const invalidQueries: Query[] = [
    { to: "2025-02-29" },
    { ...day, to: "2025-01-01" },
    { ...day, to: "2026-01-03" },
    { missingRate: false },
    { missingRate: "true" },
    { billable: "true" },
    { billable: "false" },
    { unexpected: "text" },
  ];
  for (const query of invalidQueries) {
    expect((await read(query)).status).toBe(400);
  }
  const defaults = await history({});
  expect(Date.parse(defaults.to) - Date.parse(defaults.from)).toBe(29 * 86400000);
  expect(defaults.to).toBe(new Date().toISOString().slice(0, 10));
});
it("restricts Team work to its recorder, checks removal and transfer, and hides Owner fields", async () => {
  const { scope, id, owner, history, read, task, daily, readDaily } = await fixture(true);
  const a = await createSignedInUser(db, "first@example.com");
  const b = await createSignedInUser(db, "second@example.com");
  const other = await createSignedInUser(db, "other@example.com");
  for (const user of [a, b])
    await db.workspaceMember.create({
      data: { workspaceId: id, userId: user.userId, role: "MEMBER" },
    });
  const mine = await session(scope, { timerUserId: a.userId, description: "First" });
  const theirs = await session(scope, { timerUserId: b.userId, description: "Second" });
  await entry(scope, 0, 10, { timerUserId: a.userId, completedSessionId: mine.id }, [
    [10, "EUR", "36"],
  ]);
  await entry(scope, 0, 10, { timerUserId: b.userId, completedSessionId: theirs.id }, [[10]]);
  const old = await entry(scope, 10, 20, {
    timerUserId: a.userId,
    taskId: task.id,
    description: "Owner note",
  });
  await entry(scope, 20, 30, { description: "Owner manual" });
  const all = await history();
  expect(all.totals).toEqual({
    rows: 4,
    inRangeSeconds: 40,
    amounts: [{ currency: "EUR", amount: "0.10" }],
    hasMissingRate: true,
  });
  for (const user of [a, b, owner]) {
    expect(JSON.stringify(all)).not.toContain(user.userId);
    expect(JSON.stringify(all)).not.toContain(user.email);
  }
  expect(JSON.stringify(all)).not.toMatch(/Test User|timerUserId|userId|creator|recorder/);
  const own = await history(day, a.cookie);
  expect(own.items[0]).toMatchObject({ description: null, task: null });
  expect((await history({ ...day, q: "Owner note" }, a.cookie)).items).toEqual([]);
  expect((await history({ ...day, taskId: task.id }, a.cookie)).items).toEqual([]);
  expect((await history({ ...day, taskId: task.id })).items).toMatchObject([
    { id: old.id, description: "Owner note" },
  ]);
  expect(own.totals).toEqual({ rows: 2, inRangeSeconds: 20 });
  expect(own.items.map((row) => row.id)).toEqual([old.id, mine.id]);
  expect((await history(day, b.cookie)).items.map((row) => row.id)).toEqual([theirs.id]);
  expect((await history({ ...day, q: "Second" }, a.cookie)).items).toEqual([]);
  expect(JSON.stringify(own)).not.toMatch(
    /billable|amount|currency|rate|invoice|price|userId|"Second"|manual|Owner note/i,
  );
  const ownerFilters: Query[] = [{ billable: false }, { billable: true }, { missingRate: true }];
  for (const filter of ownerFilters)
    expect((await read({ ...day, ...filter }, a.cookie)).status).toBe(403);
  expect((await read(day, other.cookie)).status).toBe(404);
  const foreign = await project(
    (await db.workspace.findFirstOrThrow({ where: { ownerId: other.userId } })).id,
  );
  await entry(foreign.scope, 0, 30, { taskId: foreign.task.id });
  for (const [key, value] of [
    ["projectId", foreign.scope.projectId],
    ["taskId", foreign.task.id],
  ] as const) {
    for (const user of [a, owner]) {
      const absent = await history({ ...day, [key]: randomUUID() }, user.cookie);
      expect(absent.items).toEqual([]);
      expect(await history({ ...day, [key]: value }, user.cookie)).toEqual(absent);
    }
  }
  const dailyAll = await daily();
  expect(dailyAll.totals).toEqual([workDay(day.from, 20, 20, 0)]);
  const mineOnly = await daily(day, a.cookie);
  const ownDays = [{ date: day.from, seconds: 20 }];
  expect(mineOnly).toEqual({
    ...day,
    timeZone: "UTC",
    timeZoneFallback: false,
    projects: [
      {
        id: scope.projectId,
        name: "Work",
        archived: false,
        color: null,
        icon: null,
        days: ownDays,
      },
    ],
    otherProjects: [],
    totals: ownDays,
  });
  expect((await daily(day, b.cookie)).totals).toEqual([{ date: day.from, seconds: 10 }]);
  expect((await readDaily(day, other.cookie)).status).toBe(404);
  for (const user of [a, owner]) {
    const absent = await daily({ ...day, projectId: randomUUID() }, user.cookie);
    expect(absent.projects).toEqual([]);
    expect(absent.totals[0]!.seconds).toBe(0);
    expect(await daily({ ...day, projectId: foreign.scope.projectId }, user.cookie)).toEqual(
      absent,
    );
  }
  const change = async (method: "DELETE" | "PATCH", userId: string, cookie = owner.cookie) => {
    const { membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    const response = await apiRequest(
      method === "DELETE" ? remove : transfer,
      `/workspaces/${id}/members`,
      {
        params: { id },
        method,
        headers,
        cookie,
        body: JSON.stringify({ userId, membershipVersion }),
      },
    );
    expect(response.status).toBe(200);
  };
  expect((await readFigures(id, a.cookie)).status).toBe(403);
  const before = await figures(id, owner.cookie);
  expect(before.projects[0]?.trackedSeconds.allTime).toBe(40);
  await change("DELETE", a.userId);
  expect((await readFigures(id, a.cookie)).status).toBe(404);
  expect((await read(day, a.cookie)).status).toBe(404);
  expect((await readDaily(day, a.cookie)).status).toBe(404);
  expect(await daily()).toEqual(dailyAll);
  await change("PATCH", b.userId);
  expect((await readFigures(id, owner.cookie)).status).toBe(403);
  expect((await figures(id, b.cookie)).projects).toEqual(before.projects);
  expect(await daily(day, b.cookie)).toEqual(dailyAll);
  expect(await daily()).toEqual({
    ...mineOnly,
    projects: [],
    totals: [{ date: day.from, seconds: 0 }],
  });

  expect(await history(day, b.cookie)).toEqual(all);
  expect((await history()).totals).toEqual({ rows: 0, inRangeSeconds: 0 });
  expect((await read({ ...day, billable: true })).status).toBe(403);
  await change("PATCH", owner.userId, b.cookie);
  expect(await daily()).toEqual(dailyAll);
  expect((await daily(day, b.cookie)).totals).toEqual([{ date: day.from, seconds: 10 }]);
});

it("excludes unfinished work and rejects a terminal token or mixed credentials", async () => {
  const { id, owner, scope, history, read, path, daily, readDaily } = await fixture();
  const { projectId } = scope;
  const response = await apiRequest(
    issue,
    `/workspaces/${id}/projects/${projectId}/terminal-tokens`,
    {
      params: { id, projectId },
      method: "POST",
      headers,
      cookie: owner.cookie,
      body: JSON.stringify({ purpose: "TIMER", control: true }),
    },
  );
  expect(response.status).toBe(201);
  const authorization = "Bearer " + (await response.json()).data.token;
  expect((await readFigures(id, undefined, [], authorization)).status).toBe(401);
  expect((await readFigures(id, owner.cookie, [], authorization)).status).toBe(400);
  expect((await readDaily(day, undefined, authorization)).status).toBe(401);
  expect((await readDaily(day, owner.cookie, authorization)).status).toBe(400);
  expect((await read({}, undefined, authorization)).status).toBe(401);
  expect(
    (
      await apiRequest(POST, path, {
        method: "POST",
        params: { id },
        cookie: owner.cookie,
        headers: { ...headers, authorization },
        body: "{}",
      })
    ).status,
  ).toBe(400);
  const start = await apiRequest(timer, `/workspaces/${id}/timer`, {
    params: { id },
    cookie: owner.cookie,
    headers,
    method: "PATCH",
    body: JSON.stringify({
      action: "start",
      requestKey: randomUUID(),
      revision: 0,
      projectId,
      description: "Private draft",
    }),
  });
  expect(start.status).toBe(200);
  expect((await figures(id, owner.cookie)).projects).toStrictEqual([
    { projectId, trackedSeconds: { today: 0, week: 0, month: 0, allTime: 0 } },
  ]);
  const today = new Date().toISOString().slice(0, 10);
  expect((await daily({ from: today, to: today })).totals).toEqual([workDay(today, 0, 0, 0)]);
  expect(await history({})).toMatchObject({ items: [], totals: emptyTotals });
});

function workDay(
  date: string,
  billableSeconds: number,
  nonBillableSeconds: number,
  undecidedSeconds: number,
) {
  return {
    date,
    seconds: billableSeconds + nonBillableSeconds + undecidedSeconds,
    billableSeconds,
    nonBillableSeconds,
    undecidedSeconds,
  };
}

it("splits daily work at local midnight and both limits, with current names, archives and zero days", async () => {
  const { owner, scope, id, daily } = await fixture();
  const second = await project(id);
  await db.userPreferences.update({
    where: { userId: owner.userId },
    data: { timezone: "Asia/Kathmandu" },
  });
  const start = -20700;
  const midnight = start + 86400;
  const end = start + 4 * 86400;
  await entry(scope, start - 30, start + 1);
  await entry(scope, midnight - 2, midnight + 3, {}, [[midnight + 3]]);
  await entry(second.scope, end - 4, end + 5, { billable: null });
  await entry(scope, end, end + 1);
  await db.project.update({
    where: { id: scope.projectId },
    data: { archivedAt: new Date(), name: "Past", color: "mint", icon: "orbit" },
  });
  const query = { from: day.from, to: "2025-01-05" };
  const totals = [
    workDay(day.from, 2, 1, 0),
    workDay("2025-01-03", 3, 0, 0),
    workDay("2025-01-04", 0, 0, 0),
    workDay(query.to, 0, 0, 4),
  ];
  const past = {
    id: scope.projectId,
    name: "Past",
    archived: true,
    color: "mint",
    icon: "orbit",
    days: totals.slice(0, 2),
  };
  expect(await daily(query)).toEqual({
    ...query,
    timeZone: "Asia/Kathmandu",
    timeZoneFallback: false,
    totals,
    projects: [
      past,
      {
        id: second.scope.projectId,
        name: "Work",
        archived: false,
        color: null,
        icon: null,
        days: totals.slice(3),
      },
    ],
    otherProjects: [],
  });
  expect(await daily({ ...query, projectId: scope.projectId })).toMatchObject({
    projects: [past],
    totals: [...totals.slice(0, 3), workDay(query.to, 0, 0, 0)],
    otherProjects: [],
  });
});

it("counts 23 and 25 hours, a missing midnight, a skipped day and the correct seconds east and west", async () => {
  const { owner, scope, daily } = await fixture();
  for (const [timezone, date, start, hours] of [
    ["America/New_York", "2025-03-09", "2025-03-09T05:00Z", 23],
    ["Europe/Sofia", "2025-10-26", "2025-10-25T21:00Z", 25],
    ["America/Sao_Paulo", "2018-11-04", "2018-11-04T03:00Z", 23],
    ["Pacific/Kiritimati", "2025-02-01", "2025-01-31T10:00Z", 24],
    ["Pacific/Pago_Pago", "2025-04-01", "2025-04-01T11:00Z", 24],
    ["Pacific/Apia", "2011-12-30", "2011-12-30T10:00Z", 0],
  ] as const) {
    await db.userPreferences.update({ where: { userId: owner.userId }, data: { timezone } });
    const first = (Date.parse(start) - at(0).getTime()) / 1000;
    await entry(scope, first, first + hours * 3600 + 1);
    const total = workDay(date, 0, hours * 3600, 0);
    const result = await daily({ from: date, to: date });
    expect(result).toMatchObject({ timeZone: timezone, timeZoneFallback: false, totals: [total] });
    expect(result.projects.flatMap((p) => p.days)).toEqual(hours ? [total] : []);
    const range = { from: date, to: date };
    expect((await all(owner.cookie, { ...range, view: "days" })).totals).toEqual([total]);
    const intervals = await all(owner.cookie, { ...range, view: "intervals" });
    expect(intervals.items.map((i) => [i.date, i.seconds])).toEqual(
      hours ? [[date, total.seconds]] : [],
    );
  }
  expect(
    (await daily({ from: "2011-12-29", to: "2011-12-31" })).totals.map((d) => d.seconds),
  ).toEqual([0, 0, 1]);
});

it("requires both daily dates, accepts 92 days, rejects 93 and reports UTC fallback", async () => {
  const { owner, daily, readDaily } = await fixture();
  await db.userPreferences.update({
    where: { userId: owner.userId },
    data: { timezone: "Not/AZone" },
  });
  const from = "2025-01-01";
  const result = await daily({ from, to: "2025-04-02" });
  expect(result).toMatchObject({
    timeZone: "UTC",
    timeZoneFallback: true,
    projects: [],
    otherProjects: [],
  });
  expect(result.totals).toHaveLength(92);
  expect(result.totals.at(-1)).toEqual(workDay("2025-04-02", 0, 0, 0));
  for (const to of ["2024-12-31", "2025-04-03", "2026-04-03"]) {
    const response = await readDaily({ from, to }, owner.cookie);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({
      code: "VALIDATION_ERROR",
      details: [{ path: ["to"], code: to < from ? "reversed_range" : "range_too_long" }],
    });
  }
  const invalid: Record<string, string>[] = [
    { from },
    { to: from },

    { from, to: "2025-02-29" },
    { ...day, projectId: "bad" },
    { ...day, billable: "true" },
  ];
  for (const query of invalid) {
    expect((await readDaily(query, owner.cookie)).status).toBe(400);
  }
});

it("orders 101 projects by seconds, name and ID and includes the last project in daily totals", async () => {
  const { id, daily, scope, owner } = await fixture(true);
  const member = await createSignedInUser(db, "worker@example.com");
  const timerUserId = member.userId;
  await db.workspaceMember.create({
    data: { workspaceId: id, userId: timerUserId, role: "MEMBER" },
  });
  const ids = Array.from({ length: 100 }, () => randomUUID()).sort();
  await db.project.createMany({
    data: ids.map((projectId, i) => ({
      id: projectId,
      workspaceId: id,
      creationKey: randomUUID(),
      name: i === 99 ? "Alpha" : "Work",
    })),
  });
  await db.timeEntry.createMany({
    data: ids.map((projectId) => ({
      workspaceId: id,
      projectId,
      timerUserId,
      creationKey: randomUUID(),
      startsAt: at(0),
      endsAt: at(2),
      billable: false,
    })),
  });
  await entry(scope, 2, 5, { timerUserId, billable: null });
  const result = await daily();
  expect(result.projects.map((p) => p.id)).toEqual([scope.projectId, ids[99], ...ids.slice(0, 98)]);
  expect(result.otherProjects).toEqual([workDay(day.from, 0, 2, 0)]);
  expect(result.totals).toEqual([workDay(day.from, 0, 200, 3)]);
  expect(await all(owner.cookie, { ...day, view: "days" })).toMatchObject(result);
  const filtered = await daily({ ...day, projectId: ids[98]! });
  expect(filtered.totals).toEqual(result.otherProjects);
  expect(filtered.otherProjects).toEqual([]);
  const own = await daily(day, member.cookie);
  expect(own.otherProjects).toEqual([{ date: day.from, seconds: 2 }]);
  expect(own.totals).toEqual([{ date: day.from, seconds: 203 }]);
  expect(JSON.stringify(own)).not.toMatch(
    /billable|undecided|amount|price|rate|currency|invoice|userId/i,
  );
});

it("checks both recorder IDs and uses the member's local date for daily work", async () => {
  const { id, scope, daily, owner } = await fixture(true);
  const member = await createSignedInUser(db, "worker@example.com");
  const timerUserId = member.userId;
  await db.workspaceMember.create({
    data: { workspaceId: id, userId: timerUserId, role: "MEMBER" },
  });
  await db.userPreferences.update({
    where: { userId: timerUserId },
    data: { timezone: "Asia/Tokyo" },
  });
  const mine = await session(scope, { timerUserId });
  const other = await session(scope, { timerUserId: owner.userId });
  await entry(scope, -30, -20, { timerUserId, completedSessionId: mine.id });
  await entry(scope, -20, -10, { timerUserId: owner.userId, completedSessionId: mine.id });
  await entry(scope, -10, 0, { timerUserId, completedSessionId: other.id });
  expect(await daily(day, member.cookie)).toMatchObject({
    timeZone: "Asia/Tokyo",
    totals: [{ date: day.from, seconds: 10 }],
  });
});

it("agrees with Time summary for the selected day, all seven days and the week", async () => {
  const { owner, scope, id, daily } = await fixture();
  const second = await project(id);
  await entry(scope, -10, 15);
  await entry(second.scope, 86390, 86430, { billable: null });
  const result = await daily({ from: "2024-12-30", to: "2025-01-05" });
  const response = await apiRequest(
    timeSummary,
    `/workspaces/${id}/time-summary?date=${day.from}`,
    {
      params: { id },
      cookie: owner.cookie,
    },
  );
  expect(response.status).toBe(200);
  const { week, selectedDay }: TimeSummary = (await response.json()).data;
  expect(result.totals.map(({ date, seconds }) => ({ date, durationSeconds: seconds }))).toEqual(
    week.days,
  );
  expect(result.totals.find((d) => d.date === day.from)!.seconds).toBe(selectedDay.durationSeconds);
  expect(result.totals.reduce((sum, d) => sum + d.seconds, 0)).toBe(week.durationSeconds);
});

it("agrees with the Owner cost report trackedSeconds for local dates across projects", async () => {
  const { owner, scope, id, daily } = await fixture(true);
  await db.userPreferences.update({
    where: { userId: owner.userId },
    data: { timezone: "America/New_York" },
  });
  const second = await project(id);
  await entry(scope, 17990, 18010, {}, [[18010]]);
  await entry(second.scope, 18000 + 86380, 18000 + 86430, { billable: null });
  const result = await daily();
  const response = await apiRequest(
    costReport,
    `/workspaces/${id}/development-cost-report?start=${day.from}&end=${day.to}&dates=local`,
    {
      params: { id },
      cookie: owner.cookie,
    },
  );
  expect(response.status).toBe(200);
  const report: DevelopmentCostReport = (await response.json()).data;
  expect(result.totals[0]!.seconds).toBe(30);
  expect(result.totals[0]!.seconds).toBe(
    report.projects.reduce((sum, p) => sum + p.trackedSeconds, 0),
  );
});

async function figuresAt(id: string, cookie: string, now: string, ids?: string[]) {
  const original = clock.invoiceClock;
  const spy = vi.spyOn(clock, "invoiceClock").mockImplementationOnce(async (tx, ...args) => ({
    ...(await original(tx, ...args)),
    now: new Date(now),
  }));
  try {
    return await figures(id, cookie, ids);
  } finally {
    spy.mockRestore();
  }
}

it("clips project figures at both ends of each local range and agrees with daily work and costs", async () => {
  const { id, scope, owner, daily } = await fixture(true);
  const timeZone = "America/New_York";
  await db.userPreferences.update({
    where: { userId: owner.userId },
    data: { timezone: timeZone },
  });
  const instant = (date: string) => (Date.parse(date) - +at(0)) / 1000;
  // The month starts before the clock change. The week ends before the month.
  for (const [index, boundary] of [
    "2025-03-01T05:00Z",
    "2025-03-24T04:00Z",
    "2025-03-27T04:00Z",
    "2025-03-28T04:00Z",
    "2025-03-31T04:00Z",
    "2025-04-01T04:00Z",
  ].entries()) {
    const t = instant(boundary);
    await entry(scope, t - 2, t + index + 1);
  }
  await db.project.update({ where: { id: scope.projectId }, data: { archivedAt: new Date() } });
  const ranges = {
    today: { from: "2025-03-27", to: "2025-03-27" },
    week: { from: "2025-03-24", to: "2025-03-30" },
    month: { from: "2025-03-01", to: "2025-03-31" },
    allTime: { from: null, to: null },
  };
  const result = await figuresAt(id, owner.cookie, "2025-03-28T02:00:00Z", [scope.projectId]);
  expect(result).toStrictEqual({
    timeZone,
    timeZoneFallback: false,
    ranges,
    projects: [
      {
        projectId: scope.projectId,
        trackedSeconds: { today: 5, week: 15, month: 25, allTime: 33 },
      },
    ],
  });
  const { trackedSeconds } = result.projects[0]!;
  for (const key of ["today", "week", "month"] as const) {
    const { totals } = await daily(ranges[key]);
    expect(trackedSeconds[key]).toBe(totals.reduce((sum, d) => sum + d.seconds, 0));
  }
  const response = await apiRequest(
    costReport,
    `/workspaces/${id}/development-cost-report?start=2025-02-28&end=2025-04-01&dates=local`,
    { params: { id }, cookie: owner.cookie },
  );
  expect(response.status).toBe(200);
  const report: DevelopmentCostReport = (await response.json()).data;
  expect(trackedSeconds.allTime).toBe(report.projects[0]!.trackedSeconds);
});

it("counts the short and long local days and falls back to UTC for project figures", async () => {
  const { id, scope, owner } = await fixture();
  for (const [timezone, start, hours] of [
    ["America/New_York", "2025-03-09T05:00Z", 23],
    ["America/New_York", "2025-11-02T04:00Z", 25],
    ["Not/AZone", "2025-12-01T00:00Z", 24],
  ] as const) {
    await db.userPreferences.update({ where: { userId: owner.userId }, data: { timezone } });
    const first = (Date.parse(start) - +at(0)) / 1000;
    await entry(scope, first - 1, first + hours * 3600 + 1);
    const result = await figuresAt(id, owner.cookie, start);
    expect(result.timeZoneFallback).toBe(hours === 24);
    expect(result.timeZone).toBe(hours === 24 ? "UTC" : timezone);
    expect(result.projects[0]?.trackedSeconds.today).toBe(hours * 3600);
  }
});

it("does not refresh the session or repair missing preferences on a project figures read", async () => {
  const { id, owner } = await fixture();
  const where = { userId: owner.userId };
  const expiresAt = new Date(Date.now() + 60000);
  await db.session.updateMany({ where, data: { expiresAt } });
  await db.userPreferences.delete({ where });
  expect(await figures(id, owner.cookie)).toMatchObject({
    timeZone: "UTC",
    timeZoneFallback: false,
  });
  expect(await db.session.count({ where: { ...where, expiresAt } })).toBe(1);
  expect(await db.userPreferences.count({ where })).toBe(0);
});

it("limits project figures by matching projects and counts repeated IDs before removing duplicates", async () => {
  const { owner, scope, id } = await fixture();
  const foreign = await project(await createTeamWorkspace(db, owner.userId));
  await entry(foreign.scope, 0, 60);
  await entry(scope, 0, 30);
  const ids = Array.from({ length: 499 }, () => randomUUID());
  await db.project.createMany({
    data: ids.map((key) => ({
      id: key,
      name: "Other",
      workspaceId: id,
      creationKey: randomUUID(),
    })),
  });
  const all = await figures(id, owner.cookie);
  expect(all.projects).toHaveLength(500);
  const expected = {
    ...all,
    projects: all.projects.filter((p) => p.projectId === scope.projectId),
  };
  expect(expected.projects[0]?.trackedSeconds.allTime).toBe(30);
  await project(id);
  const overflow = await readFigures(id, owner.cookie);
  expect(overflow.status).toBe(400);
  expect((await overflow.json()).error.code).toBe("DEVELOPMENT_COST_REPORT_LIMIT");
  expect(await figures(id, owner.cookie, [scope.projectId])).toEqual(expected);
  expect(
    await figures(id, owner.cookie, [
      scope.projectId,
      scope.projectId,
      foreign.scope.projectId,
      randomUUID(),
    ]),
  ).toEqual(expected);
  expect((await figures(id, owner.cookie, [foreign.scope.projectId])).projects).toEqual([]);
  const unknown = await apiRequest(
    projectFigures,
    `/workspaces/${id}/project-figures?unexpected=1`,
    {
      params: { id },
      cookie: owner.cookie,
    },
  );
  expect((await unknown.json()).error.code).toBe("VALIDATION_ERROR");
  const hundred = ids.slice(0, 100);
  const selected = await figures(id, owner.cookie, hundred);
  expect(selected.projects.map((p) => p.projectId).sort()).toEqual(hundred.sort());
  for (const invalid of [[""], ["bad"], [...hundred, hundred[0]!]]) {
    const response = await readFigures(id, owner.cookie, invalid);
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("VALIDATION_ERROR");
  }
});

it("reads all project figures in one entry query from the same snapshot during an edit", async () => {
  const { owner, scope, id } = await fixture();
  await entry(scope, 0, 10);
  const other = await project(id);
  const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
  const run = client.query;
  let reads = 0;
  const spy = vi.spyOn(client, "query").mockImplementation(async function (
    this: Client,
    config,
    ...rest: unknown[]
  ) {
    if (config.text?.includes('"TimeEntry"') && config.text.includes("GROUP BY")) {
      reads++;
      await entry(other.scope, 0, 20);
    }
    return Reflect.apply(run, this, [config, ...rest]);
  });
  try {
    const result = await figures(id, owner.cookie);
    expect(reads).toBe(1);
    expect(result.projects.map((p) => p.trackedSeconds.allTime).sort()).toEqual([0, 10]);
  } finally {
    spy.mockRestore();
  }
  expect(
    (await figures(id, owner.cookie, [other.scope.projectId])).projects[0]?.trackedSeconds.allTime,
  ).toBe(20);
});

it("reads one entry group for a selected project and skips entries when no project matches", async () => {
  const { owner, scope, id } = await fixture();
  const other = await project(id);
  await entry(scope, 0, 10);
  await entry(other.scope, 0, 20);
  const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
  const run = client.query;
  const counts: (number | null)[] = [];
  const spy = vi.spyOn(client, "query").mockImplementation(async function (
    this: Client,
    config,
    ...rest: unknown[]
  ) {
    const result = await Reflect.apply(run, this, [config, ...rest]);
    if (config.text?.includes('"TimeEntry"')) counts.push(result.rowCount);
    return result;
  });
  try {
    const result = await figures(id, owner.cookie, [scope.projectId]);
    expect(result.projects.map((p) => p.trackedSeconds.allTime)).toEqual([10]);
    expect(counts).toEqual([1]);
    expect((await figures(id, owner.cookie, [randomUUID()])).projects).toEqual([]);
    expect(counts).toEqual([1]);
  } finally {
    spy.mockRestore();
  }
});

function readAll(cookie: string, query: Query, extraHeaders: Record<string, string> = {}) {
  return apiRequest(searchAll, "/work-history/search", {
    method: "POST",
    cookie,
    headers: { ...headers, ...extraHeaders },
    body: JSON.stringify(query),
  });
}

function all(cookie: string, query: Query & { view: "intervals" }): Promise<WorkIntervals>;
function all(cookie: string, query: Query & { view: "days" }): Promise<WorkDays>;
function all(cookie: string, query?: Query): Promise<AllWorkHistory>;
async function all(cookie: string, query: Query = day) {
  const response = await readAll(cookie, query);
  const body = await response.json();
  expect(response.status, JSON.stringify(body.error)).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.has("set-cookie")).toBe(false);
  return body.data;
}

const repository = { repositoryName: "example/work", repositoryId: "42" };
const sha = "a".repeat(40);
const attachmentReceipt = { connectionRevision: 1, creationFingerprint: "b".repeat(64) };
function attachment(
  scope: Scope,
  parent: { sessionId: string } | { taskId: string },
  createdBy: string,
  kind: "ISSUE" | "BRANCH" | "COMMIT",
  value: string,
) {
  return db.gitHubAttachment.create({
    data: {
      ...scope,
      ...parent,
      ...repository,
      kind,
      createdBy,
      accountId: "7",
      creationKey: randomUUID(),
      ...attachmentReceipt,
      targetKey: createHash("sha256").update(value).digest("hex"),
      ...(kind === "ISSUE"
        ? { issueNumber: BigInt(value), issueNodeId: "issue" }
        : kind === "BRANCH"
          ? { branchName: value, initialTipSha: sha }
          : { commitSha: value }),
    },
  });
}

it("returns only saved GitHub targets for the session and counts a repeated branch once", async () => {
  const { scope, owner, task, history } = await fixture();
  const linked = await session(scope, { taskId: task.id });
  const unrelated = await session(scope, { taskId: task.id });
  await entry(scope, 0, 30, { completedSessionId: linked.id });
  await entry(scope, 0, 20, { completedSessionId: unrelated.id });
  await entry(scope, 0, 10, { taskId: task.id });
  await attachment(scope, { taskId: task.id }, owner.userId, "ISSUE", "99");
  const targets = async () => (await all(owner.cookie)).items.map((row) => row.github);
  expect(await targets()).toEqual([null, null, null]);
  const parent = { sessionId: linked.id };
  const { repositoryName } = repository;
  const add = (kind: "ISSUE" | "BRANCH" | "COMMIT", value: string) =>
    attachment(scope, parent, owner.userId, kind, value);
  await add("COMMIT", sha);
  expect((await targets())[0]).toEqual({ kind: "COMMIT", repositoryName, sha, more: 0 });
  const name = "feature/one";
  const key = { workspaceId: scope.workspaceId, requestKey: linked.startRequestKey };
  const branch = (gitBranch: string) =>
    db.projectTimerRequest.update({
      where: { workspaceId_requestKey: key },
      data: { gitCheckoutState: "named", gitBranch },
    });
  await branch("invalid..branch");
  expect((await targets())[0]?.more).toBe(0);
  await branch(name);
  expect((await targets())[0]).toEqual({ kind: "BRANCH", repositoryName: null, name, more: 1 });
  await add("BRANCH", name);
  expect((await targets())[0]).toEqual({ kind: "BRANCH", repositoryName, name, more: 1 });
  const older = await add("ISSUE", "17");
  await db.gitHubAttachment.update({ where: { id: older.id }, data: { createdAt: at(1) } });
  await add("ISSUE", "18");
  await add("BRANCH", "other");
  await db.gitHubAttachment.create({
    data: {
      ...scope,
      ...parent,
      createdBy: owner.userId,
      removedBy: owner.userId,
      removedAt: at(31),
      kind: "ISSUE",
      ...attachmentReceipt,
      creationKey: randomUUID(),
    },
  });
  const pull = await db.completedTimerSessionPullRequest.create({
    data: {
      ...scope,
      ...parent,
      ...repository,
      connectionRevision: 1,
      creationKey: randomUUID(),
      number: 12n,
    },
  });
  expect(await targets()).toEqual([
    { kind: "PR", repositoryName, number: 12, more: 5 },
    null,
    null,
  ]);
  await db.completedTimerSessionPullRequest.update({
    where: { id: pull.id },
    data: { removedAt: at(32) },
  });
  expect((await targets())[0]).toEqual({ kind: "ISSUE", repositoryName, number: 18, more: 4 });
  expect((await history()).items[0]).not.toHaveProperty("github");
  expect((await all(owner.cookie, { ...day, view: "intervals" })).items[0]).not.toHaveProperty(
    "github",
  );
});

it("keeps equal session IDs separate by workspace and project in the GitHub batch", async () => {
  const { scope, owner } = await fixture();
  const { id } = await session(scope);
  const { workspaceId, projectId } = scope;
  const row = { workspaceId, project: { id: projectId }, id, session: true };
  await attachment(scope, { sessionId: id }, owner.userId, "ISSUE", "27");
  expect(
    await historyGitHub(db, [
      row,
      { ...row, workspaceId: randomUUID() },
      { ...row, project: { id: randomUUID() } },
      { ...row, session: false },
    ]),
  ).toEqual([
    { kind: "ISSUE", repositoryName: repository.repositoryName, number: 27, more: 0 },
    null,
    null,
    null,
  ]);
});

it("reads GitHub targets once for 50 visible Owner and Member sessions only", async () => {
  const { scope, owner } = await fixture();
  const other = await createSignedInUser(db, "other@example.com");
  const userId = owner.userId;
  const team = await project(
    await createTeamWorkspace(db, other.userId, [{ userId, role: "MEMBER" }]),
  );
  const record = async (s: Scope, end: number, timerUserId?: string) => {
    const { id } = await session(s, { timerUserId });
    await entry(s, 0, end, { timerUserId, completedSessionId: id });
    return id;
  };
  const hidden = await record(team.scope, 60, other.userId);
  const mine = await record(team.scope, 51, userId);
  const personal = await record(scope, 50);
  for (let i = 49; i > 1; i--) await record(scope, i);
  const next = await record(scope, 1);
  await attachment(team.scope, { sessionId: hidden }, other.userId, "ISSUE", "99");
  await attachment(team.scope, { sessionId: mine }, userId, "ISSUE", "11");
  await attachment(scope, { sessionId: personal }, userId, "BRANCH", "own");
  const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
  const spy = vi.spyOn(client, "query");
  try {
    const { items } = await all(owner.cookie);
    expect(items).toHaveLength(50);
    expect(items.slice(0, 2)).toMatchObject([
      { id: mine, workspace: { owner: false }, github: { kind: "ISSUE", number: 11, more: 0 } },
      {
        id: personal,
        workspace: { owner: true },
        github: { kind: "BRANCH", name: "own", more: 0 },
      },
    ]);
    const queries = spy.mock.calls.filter(([q]) =>
      /GitHubAttachment|CompletedTimerSessionPullRequest/.test(q.text),
    );
    expect(queries).toHaveLength(1);
    const values = queries[0]![0].values;
    expect(values).toEqual(expect.arrayContaining(items.map((row) => row.id)));
    expect(values).not.toContain(hidden);
    expect(values).not.toContain(next);
  } finally {
    spy.mockRestore();
  }
});

it("matches each workspace search and isolates both recorder checks, notes and billing in one page", async () => {
  const { owner, scope } = await fixture();
  const userId = owner.userId;
  const other = await createSignedInUser(db, "other@example.com");
  const personal = await entry(scope, 0, 9, {}, [[9, "EUR", "1"]]);
  const team = await project(
    await createTeamWorkspace(db, userId, [{ userId: other.userId, role: "MEMBER" }]),
  );
  const shared = await entry(team.scope, 10, 19, { timerUserId: other.userId }, [[19, "EUR", "1"]]);
  const roles = ["MEMBER", "ADMIN", "VIEWER"] as const;
  const workspaces = [scope.workspaceId, team.scope.workspaceId];
  const visible = [personal.id, shared.id];
  for (const role of roles) {
    const id = await createTeamWorkspace(db, other.userId, [{ userId, role }]);
    workspaces.push(id);
    const { scope: s, task } = await project(id);
    const mine = await session(s, { timerUserId: userId, description: "Recorded" });
    const theirs = await session(s, {
      timerUserId: other.userId,
      description: "Private",
      taskId: task.id,
    });
    await entry(s, 20, 30, { timerUserId: userId, completedSessionId: mine.id }, [
      [30, "USD", "72"],
    ]);
    await entry(s, 30, 40, { timerUserId: userId, completedSessionId: theirs.id }, [[40]]);
    await entry(s, 40, 50, { timerUserId: other.userId, completedSessionId: mine.id });
    const separate = await entry(
      s,
      50,
      60,
      { timerUserId: userId, description: "Private", taskId: task.id },
      [[60]],
    );
    visible.push(mine.id, separate.id);
    await db.project.update({ where: { id: s.projectId }, data: { archivedAt: at(300) } });
    await db.task.update({ where: { id: task.id }, data: { archivedAt: at(300) } });
    const billingFilters: Query[] = [
      { billable: true },
      { billable: false },
      { missingRate: true },
    ];
    for (const filter of billingFilters)
      expect((await readAll(owner.cookie, { ...day, workspaceId: id, ...filter })).status).toBe(
        403,
      );
    const byTask = await all(owner.cookie, { ...day, taskId: task.id });
    expect(byTask).toMatchObject({
      items: [],
      days: [],
      totals: { rows: 0, inRangeSeconds: 0 },
      nextCursor: null,
    });
  }
  const combined = await all(owner.cookie);
  expect(combined.items.map((r) => r.id).sort()).toEqual(visible.sort());
  expect(combined.days).toEqual([{ date: day.from, rows: 8, inRangeSeconds: 78 }]);
  expect(combined.totals).toEqual({
    rows: 8,
    inRangeSeconds: 78,
    owned: {
      billableSeconds: 18,
      nonBillableSeconds: 0,
      undecidedSeconds: 0,
      noRateSeconds: 0,
      amounts: [{ currency: "EUR", amount: "0.01" }],
      hasMissingRate: false,
    },
  });
  for (const [index, id] of workspaces.entries()) {
    const single = await all(owner.cookie, { ...day, workspaceId: id });
    const previous: WorkHistory = (
      await (
        await apiRequest(POST, `/workspaces/${id}/work-history/search`, {
          method: "POST",
          params: { id },
          cookie: owner.cookie,
          headers,
          body: JSON.stringify(day),
        })
      ).json()
    ).data;
    const { name } = await db.workspace.findUniqueOrThrow({ where: { id } });
    expect(single.items).toEqual(combined.items.filter((r) => r.workspace.id === id));
    expect(single.items).toEqual(
      previous.items.map((r) => ({
        ...r,
        workspace: { id, name, owner: index < 2 },
        github: null,
        ...(index < 2 ? { mixedBilling: false } : {}),
      })),
    );
    if (index >= 2) {
      expect(single.totals).toEqual(previous.totals);
      expect(JSON.stringify(single)).not.toMatch(
        /billable|amount|currency|rate|invoice|price|private|überprüfung|mixedBilling/i,
      );
      expect(single.items).toMatchObject([
        { task: null, description: null, project: { archived: true } },
        { description: "Recorded", workedSeconds: 10 },
      ]);
    } else expect(single.totals.owned).toMatchObject({ amounts: previous.totals!.amounts });
  }
  const hiddenFilters: Query[] = [
    { q: "private" },
    { q: "überprüfung" },
    { billable: false },
    { missingRate: true },
  ];
  for (const filter of hiddenFilters) {
    const empty = await all(owner.cookie, { ...day, ...filter });
    expect(empty).toMatchObject({
      items: [],
      days: [],
      totals: { rows: 0, inRangeSeconds: 0, owned: { amounts: [], noRateSeconds: 0 } },
      nextCursor: null,
    });
  }
  expect((await all(owner.cookie, { ...day, q: "recorded" })).items).toHaveLength(3);
  expect((await all(owner.cookie, { ...day, billable: true })).totals).toEqual({
    ...combined.totals,
    rows: 2,
    inRangeSeconds: 18,
  });
  expect((await readAll(other.cookie, { workspaceId: scope.workspaceId })).status).toBe(404);
});

it("groups ends once per account date across clock changes and fractional offsets", async () => {
  const { owner, scope } = await fixture();
  for (const [timezone, from, to, midnight] of [
    ["America/Winnipeg", "2026-12-01", "2026-12-02", "2026-12-02T05:00Z"],
    ["America/New_York", "2025-03-09", "2025-03-10", "2025-03-10T04:00Z"],
    ["America/New_York", "2025-11-02", "2025-11-03", "2025-11-03T05:00Z"],
    ["Asia/Kathmandu", "2025-05-01", "2025-05-02", "2025-05-01T18:15Z"],
    ["-03:30", "2025-06-01", "2025-06-02", "2025-06-02T03:30Z"],
  ] as const) {
    await db.userPreferences.update({ where: { userId: owner.userId }, data: { timezone } });
    const boundary = (Date.parse(midnight) - +at(0)) / 1000;
    for (const offset of [-1800, 1800, 5400])
      await entry(scope, boundary + offset - 600, boundary + offset);
    // Some releases of the account calendar still use UTC-06 in Winnipeg.
    const rows =
      timezone === "America/Winnipeg" && +dayBounds(to, timezone).start > Date.parse(midnight)
        ? 1
        : 2;
    const latest = { date: to, rows, inRangeSeconds: rows * 600 };
    expect((await all(owner.cookie, { from, to })).days).toEqual([
      latest,
      { date: from, rows: 3 - rows, inRangeSeconds: (3 - rows) * 600 },
    ]);
    expect((await all(owner.cookie, { from: to, to })).days).toEqual([latest]);
  }
});

it("combines distinct ends after the range only on the same local date", async () => {
  const { owner, scope } = await fixture();
  for (const end of [86400, 86401, 172800]) await entry(scope, 86390, end);
  expect((await all(owner.cookie)).days).toEqual([
    { date: "2025-01-04", rows: 1, inRangeSeconds: 10 },
    { date: "2025-01-03", rows: 2, inRangeSeconds: 20 },
  ]);
});

it("groups whole sessions by local end date and clips saved segments and billing decisions", async () => {
  const { owner, scope } = await fixture();
  const link = { completedSessionId: (await session(scope)).id };
  await db.userPreferences.update({
    where: { userId: owner.userId },
    data: { timezone: "Asia/Tokyo" },
  });
  await entry(scope, -32410, -32370, link, [
    [-32390, "EUR", "36"],
    [-32380],
    [-32370, "USD", "72"],
  ]);
  await entry(scope, 54000, 54060, { ...link, billable: false });
  await entry(scope, 0, 20, { billable: null });
  await entry(scope, 40, 50);
  const result = await all(owner.cookie);
  expect(result.items).toMatchObject([
    { mixedBilling: true, billable: null, pausedSeconds: 86370 },
    { mixedBilling: false, billable: false },
    { mixedBilling: false, billable: null },
  ]);
  expect(result.days).toEqual([
    { date: "2025-01-03", rows: 1, inRangeSeconds: 30 },
    { date: day.from, rows: 2, inRangeSeconds: 30 },
  ]);
  expect(result.totals).toEqual({
    rows: 3,
    inRangeSeconds: 60,
    owned: {
      billableSeconds: 30,
      nonBillableSeconds: 10,
      undecidedSeconds: 20,
      noRateSeconds: 10,
      hasMissingRate: true,
      amounts: [
        { currency: "EUR", amount: "0.10" },
        { currency: "USD", amount: "0.20" },
      ],
    },
  });
  const prior = await all(owner.cookie, {
    from: "2025-01-01",
    to: "2025-01-01",
    missingRate: true,
  });
  expect(prior.items).toMatchObject([{ hasMissingRate: true }]);
  expect(prior.totals.owned).toMatchObject({
    noRateSeconds: 0,
    hasMissingRate: false,
    amounts: [{ currency: "EUR", amount: "0.10" }],
  });
  expect((await all(owner.cookie, { ...day, billable: true })).items).toEqual([]);
});

it("pages ties across workspaces and kinds without counting hidden matches or leaking them through the cursor", async () => {
  const { owner, scope } = await fixture();
  const other = await createSignedInUser(db, "other@example.com");
  const team = await project(
    await createTeamWorkspace(db, other.userId, [{ userId: owner.userId, role: "VIEWER" }]),
  );
  const timerUserId = owner.userId;
  const linked = await session(team.scope, { timerUserId });
  await entry(team.scope, 0, 10, { timerUserId, completedSessionId: linked.id });
  const entries = Array.from({ length: 50 }, (_, i) => ({
    ...(i % 2 ? scope : team.scope),
    timerUserId: i % 2 ? null : timerUserId,
    id: i === 49 ? linked.id : "ffffffff" + randomUUID().slice(8),
    creationKey: randomUUID(),
    startsAt: at(0),
    endsAt: at(10),
    billable: false,
  }));
  await db.timeEntry.createMany({ data: entries });
  const first = await all(owner.cookie);
  const cursor = first.nextCursor!;
  expect(first.items).toHaveLength(50);
  expect(first.items.at(-1)).toMatchObject({ kind: "session", id: linked.id });
  expect(first.days).toEqual([{ date: day.from, rows: 51, inRangeSeconds: 510 }]);
  await db.timeEntry.createMany({
    data: entries.map(() => ({
      ...team.scope,
      creationKey: randomUUID(),
      timerUserId: other.userId,
      startsAt: at(0),
      endsAt: at(30),
      description: "Secret",
    })),
  });
  expect(await all(owner.cookie)).toEqual(first);
  expect(await all(owner.cookie, { ...day, q: "Secret" })).toMatchObject({
    items: [],
    days: [],
    nextCursor: null,
    totals: { rows: 0, inRangeSeconds: 0 },
  });
  const last = await all(owner.cookie, { ...day, cursor });
  expect(last.items).toMatchObject([{ kind: "entry", id: linked.id }]);
  expect(last.nextCursor).toBeNull();
  expect(last.days).toEqual(first.days);
  expect(last.totalsKey).toBe(first.totalsKey);
  expect([...first.items, ...last.items].map((r) => r.id)).toEqual(
    [...entries.map((e) => e.id), linked.id].sort().reverse(),
  );
  await entry(scope, 10, 20);
  expect((await all(owner.cookie, { ...day, cursor })).totalsKey).not.toBe(first.totalsKey);
  const changes: Query[] = [
    { workspaceId: scope.workspaceId },
    { projectId: scope.projectId },
    { q: "hi" },
    { from: "2025-01-01" },
    { taskId: team.task.id },
    { billable: true },
    { missingRate: true },
    { cursor: cursor.slice(1) },
  ];
  for (const change of changes)
    expect((await readAll(owner.cookie, { ...day, cursor, ...change })).status).toBe(400);
  expect((await readAll(other.cookie, { ...day, cursor })).status).toBe(400);
  await db.userPreferences.update({
    where: { userId: timerUserId },
    data: { timezone: "Europe/Sofia" },
  });
  expect((await readAll(owner.cookie, { ...day, cursor })).status).toBe(400);
});

it("refuses cursors on role, version, rejoin, removal and transfer before reading work", async () => {
  const { id, owner, scope } = await fixture(true);
  const member = await createSignedInUser(db, "member@example.com");
  const key = { workspaceId: id, userId: member.userId };
  const where = { workspaceId_userId: key };
  await db.workspaceMember.create({
    data: { ...key, role: "MEMBER", membershipVersion: null, createdAt: at(1) },
  });
  await db.timeEntry.createMany({
    data: Array.from({ length: 51 }, () => ({
      ...scope,
      creationKey: randomUUID(),
      timerUserId: member.userId,
      startsAt: at(0),
      endsAt: at(10),
      billable: false,
    })),
  });
  const rejected = async (cookie: string, cursor: string, query: Query = day, status = 400) => {
    const response = await readAll(cookie, { ...query, cursor });
    expect(response.status).toBe(status);
    const body = await response.json();
    expect(body).not.toHaveProperty("data");
    expect(body.error.details).toEqual([{ path: ["cursor"], code: "work_access_changed" }]);
  };
  const old = (await all(member.cookie)).nextCursor!;
  await db.workspaceMember.update({ where, data: { role: "ADMIN" } });
  await rejected(member.cookie, old);
  await db.workspaceMember.update({ where, data: { role: "MEMBER", createdAt: at(2) } });
  await rejected(member.cookie, old);
  const before = await all(member.cookie);
  const selected = { ...day, workspaceId: id };
  const chosen = await all(member.cookie, selected);
  await db.workspaceMember.delete({ where });
  await rejected(member.cookie, before.nextCursor!);
  await rejected(member.cookie, chosen.nextCursor!, selected, 404);
  expect((await all(member.cookie)).items).toEqual([]);
  expect((await readAll(member.cookie, selected)).status).toBe(404);
  const { membershipVersion } = await db.workspaceMember.create({
    data: { ...key, role: "MEMBER", createdAt: at(2) },
  });
  await rejected(member.cookie, before.nextCursor!);
  const versioned = await all(member.cookie);
  await db.workspaceMember.update({ where, data: { membershipVersion: randomUUID() } });
  await rejected(member.cookie, versioned.nextCursor!);
  await db.workspaceMember.update({ where, data: { membershipVersion } });
  const intervals = { ...selected, view: "intervals" as const };
  const page = await all(owner.cookie, intervals);
  const previousOwner = await all(owner.cookie, { ...selected, billable: false });
  const response = await apiRequest(transfer, `/workspaces/${id}/members`, {
    params: { id },
    method: "PATCH",
    headers,
    cookie: owner.cookie,
    body: JSON.stringify({ userId: member.userId, membershipVersion }),
  });
  expect(response.status).toBe(200);
  await rejected(owner.cookie, page.nextCursor!, intervals);
  await rejected(owner.cookie, previousOwner.nextCursor!, { ...selected, billable: false });
  await rejected(member.cookie, versioned.nextCursor!);
  expect((await all(owner.cookie, selected)).items).toEqual([]);
  expect((await all(member.cookie, selected)).totals.owned).toMatchObject({
    nonBillableSeconds: 510,
  });
});

it("skips receipt checks and cross-workspace totals for a workspace Owner", async () => {
  const { history } = await fixture();
  const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
  const spy = vi.spyOn(client, "query");
  try {
    await history();
    await history({ ...day, q: "review" });
    const statements = spy.mock.calls
      .map(([config]) => config.text)
      .filter((text) => text?.includes('"TimeEntryPriceSegment"'));
    expect(statements).toHaveLength(2);
    for (const [index, text] of statements.entries()) {
      expect(text).not.toMatch(/ProjectTimerRequest|mixedBilling|billableSeconds|width_bucket/);
      expect(text.match(/"CompletedTimerSession"/g)).toHaveLength(index + 1);
      expect(text.match(/FROM matched/g)).toHaveLength(index + 2);
    }
  } finally {
    spy.mockRestore();
  }
});

it("checks the live session and membership in the main query and reads one snapshot", async () => {
  const { owner, scope } = await fixture();
  const other = await createSignedInUser(db, "other@example.com");
  await createTeamWorkspace(db, other.userId, [{ userId: owner.userId, role: "MEMBER" }]);
  await entry(scope, 0, 10);
  const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
  const run = client.query;
  let main = 0,
    markers = 0;
  const spy = vi.spyOn(client, "query").mockImplementation(async function (
    this: Client,
    config,
    ...rest: unknown[]
  ) {
    const text = config.text ?? "";
    if (text.includes('"InvoiceLine"')) markers++;
    else if (text.includes('FROM "TimeEntry"')) {
      main++;
      for (const table of ["Session", "WorkspaceMember", "Workspace", "ProjectTimerRequest"])
        expect(text).toContain('"' + table + '"');
      await entry(scope, 10, 20);
    }
    return Reflect.apply(run, this, [config, ...rest]);
  });
  try {
    expect((await all(owner.cookie)).totals.rows).toBe(1);
    expect([main, markers]).toEqual([1, 1]);
  } finally {
    spy.mockRestore();
  }
  expect((await all(owner.cookie)).totals.rows).toBe(2);
});

it("checks the expected account, private body, zone fallback and local date limits", async () => {
  const { owner } = await fixture();
  const expected = { "x-expected-user-id": owner.userId };
  expect((await readAll(owner.cookie, day, expected)).status).toBe(200);
  expect((await readAll(owner.cookie, day, { "x-expected-user-id": randomUUID() })).status).toBe(
    401,
  );
  expect((await readAll(owner.cookie, day, { origin: "https://example.net" })).status).toBe(403);
  const logs = captureLogs();
  try {
    const text = "PrivateHistoryProbe";
    for (const [q, status] of [
      [text, 200],
      [text.repeat(8), 400],
    ] as const) {
      const response = await readAll(owner.cookie, { q });
      expect(response.status).toBe(status);
      expect(await response.text()).not.toContain(text);
    }
    expect(JSON.stringify(logs.lines())).not.toContain(text);
  } finally {
    logs.restore();
  }
  const invalid: Query[] = [
    { unknown: true },
    { q: "x" },
    { workspaceId: "bad" },
    { ...day, to: "2026-01-03" },
  ];
  for (const query of invalid) expect((await readAll(owner.cookie, query)).status).toBe(400);
  await db.userPreferences.update({
    where: { userId: owner.userId },
    data: { timezone: "Invalid/Zone" },
  });
  const defaults = await all(owner.cookie, {});
  expect(defaults).toMatchObject({ timeZone: "UTC", timeZoneFallback: true });
  expect(Date.parse(defaults.to) - Date.parse(defaults.from)).toBe(29 * 86400000);
});

it("requires both ownership checks and excludes invalid Personal memberships", async () => {
  const { owner, scope, id } = await fixture();
  const other = await createSignedInUser(db, "other@example.com");
  const team = await project(await createTeamWorkspace(db, owner.userId));
  for (const s of [scope, team.scope]) {
    await entry(s, 0, 10, { timerUserId: owner.userId, description: "Hidden" });
    await entry(s, 10, 20, { timerUserId: other.userId, description: "Other" });
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: s.workspaceId, userId: owner.userId } },
      data: { role: "MEMBER" },
    });
    await db.workspaceMember.create({
      data: { workspaceId: s.workspaceId, userId: other.userId, role: "OWNER" },
    });
  }
  for (const user of [owner, other]) {
    const result = await all(user.cookie);
    expect(result.items).toMatchObject([
      { workspace: { id: team.scope.workspaceId, owner: false }, description: null },
    ]);
    expect(result.totals.inRangeSeconds).toBe(10);
    expect(
      (await readAll(user.cookie, { workspaceId: team.scope.workspaceId, billable: true })).status,
    ).toBe(403);
    expect((await readAll(user.cookie, { workspaceId: id })).status).toBe(
      user === owner ? 403 : 404,
    );
  }
});

it("splits matched work at midnight and leaves a pause across midnight for every filter", async () => {
  const { owner, scope, task } = await fixture();
  const second = await project(await createTeamWorkspace(db, owner.userId));
  const detail = { taskId: task.id, description: "Design" };
  const { id } = await session(scope, detail);
  const link = { completedSessionId: id };
  await entry(scope, -86410, -5, link, [[-5]]);
  await entry(scope, 5, 10, { ...link, billable: null });
  const manual = await entry(second.scope, -4, 86410, { description: "Manual" });
  await entry(scope, 20, 30, {}, [[30, "USD", "1"]]);
  const range = { from: "2025-01-01", to: day.to };
  const filters: Query[] = [
    {},
    { workspaceId: scope.workspaceId },
    { projectId: second.scope.projectId },
    { taskId: task.id },
    { q: "design" },
    { q: "manual" },
    { missingRate: true },
    { billable: true },
    { billable: false },
    { q: "über", missingRate: true },
    day,
  ];
  for (const filter of filters) {
    const query = { ...range, ...filter };
    const list = await all(owner.cookie, query);
    const intervals = await all(owner.cookie, { ...query, view: "intervals" });
    const days = await all(owner.cookie, { ...query, view: "days" });
    expect([intervals.scope, days.scope]).toEqual(["owned", "owned"]);
    const sum = (rows: { seconds: number }[]) => rows.reduce((n, r) => n + r.seconds, 0);
    for (const rows of [intervals.items, days.totals, days.projects.flatMap((p) => p.days)])
      expect(sum(rows)).toBe(list.totals.inRangeSeconds);
    for (const d of days.totals)
      expect(sum(intervals.items.filter((i) => i.date === d.date))).toBe(d.seconds);
    const owned = list.totals.owned!;
    for (const key of ["billableSeconds", "nonBillableSeconds", "undecidedSeconds"] as const)
      expect(days.totals.reduce((n, d) => n + d[key]!, 0)).toBe(owned[key]);
    if (!Object.keys(filter).length) {
      expect(intervals.items).toMatchObject([
        {
          kind: "session",
          id,
          task: { id: task.id },
          description: "Design",
          billable: true,
          startedAt: at(-86400).toISOString(),
          endedAt: at(-5).toISOString(),
        },
        {
          kind: "entry",
          id: manual.id,
          workspace: { id: second.scope.workspaceId },
          project: { id: second.scope.projectId },
          description: "Manual",
          seconds: 4,
          endedAt: at(0).toISOString(),
        },
        {
          id: manual.id,
          date: day.from,
          startedAt: at(0).toISOString(),
          seconds: 86400,
          billable: false,
        },
        { id, billable: null, startedAt: at(5).toISOString(), seconds: 5 },
        { kind: "entry", billable: true, seconds: 10 },
      ]);
      expect(days.projects.map((p) => p.workspace.id)).toEqual([
        scope.workspaceId,
        second.scope.workspaceId,
      ]);
    }
  }
});

it("pages equal interval starts across workspaces and binds the view and memberships", async () => {
  const { owner, scope, read } = await fixture();
  const other = await project(await createTeamWorkspace(db, owner.userId));
  const data = Array.from({ length: 51 }, (_, i) => ({
    ...(i % 2 ? scope : other.scope),
    id: randomUUID(),
    creationKey: randomUUID(),
    startsAt: at(0),
    endsAt: at(10),
    billable: false,
  }));
  await db.timeEntry.createMany({ data });
  const query = { ...day, view: "intervals" as const };
  const first = await all(owner.cookie, query);
  const cursor = first.nextCursor!;
  const last = await all(owner.cookie, { ...query, cursor });
  expect(first.items).toHaveLength(50);
  expect(last.nextCursor).toBeNull();
  expect([...first.items, ...last.items].map((i) => i.id)).toEqual(data.map((e) => e.id).sort());
  for (const filter of [day, { ...day, view: "days" }, { ...query, q: "changed" }])
    expect((await readAll(owner.cookie, { ...filter, cursor })).status).toBe(400);
  await createTeamWorkspace(db, owner.userId);
  expect(
    (await (await readAll(owner.cookie, { ...query, cursor })).json()).error.details[0].code,
  ).toBe("work_access_changed");
  expect((await readAll(owner.cookie, { ...day, view: "unknown" })).status).toBe(400);
  for (const view of ["days", "intervals"]) {
    expect((await read({ ...day, view })).status).toBe(400);
    expect((await readAll(owner.cookie, { ...day, view, to: "2025-02-12" })).status).toBe(200);
    expect((await readAll(owner.cookie, { ...day, view, to: "2025-02-13" })).status).toBe(400);
  }
});

it("excludes recorded work in unowned Teams from both views", async () => {
  const { owner, scope } = await fixture(true);
  const user = await createSignedInUser(db, "recorder@example.com");
  const timerUserId = user.userId;
  await entry(scope, 0, 10, { timerUserId });
  for (const role of ["MEMBER", "ADMIN", "VIEWER"] as const) {
    const workspaceId = await createTeamWorkspace(db, owner.userId, [
      { userId: timerUserId, role },
    ]);
    const team = await project(workspaceId);
    await entry(team.scope, 0, 10, { timerUserId });
    for (const view of ["intervals", "days"])
      expect((await readAll(user.cookie, { ...day, view, workspaceId })).status).toBe(403);
  }
  expect((await all(user.cookie)).totals.rows).toBe(3);
  expect((await all(user.cookie, { ...day, view: "intervals" })).items).toEqual([]);
  expect(await all(user.cookie, { ...day, view: "days" })).toMatchObject({
    projects: [],
    otherProjects: [],
    totals: [{ seconds: 0 }],
  });
  for (const view of ["intervals", "days"])
    expect(
      (await readAll(user.cookie, { ...day, view, workspaceId: scope.workspaceId })).status,
    ).toBe(404);
});
