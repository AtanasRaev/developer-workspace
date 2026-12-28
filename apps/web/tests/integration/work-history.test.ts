import { randomUUID } from "node:crypto";
import type { ProjectCurrency, WorkHistory } from "@devws/contracts";
import { afterAll, beforeEach, expect, it } from "vitest";
import { GET, POST } from "@/app/api/v1/workspaces/[id]/work-history/search/route";
import { DELETE as remove, PATCH as transfer } from "@/app/api/v1/workspaces/[id]/members/route";
import { POST as issue } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { PATCH as correct } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import { PATCH as timer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { getDb } from "@/lib/db";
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
  return { owner, id, scope, task, history, read, path };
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
      project: { id: scope.projectId, name: "Work", archived: false },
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
  await db.project.update({ where: { id: scope.projectId }, data: { archivedAt } });
  expect(await find("über")).toEqual([]);
  const renamed = await history({ ...day, q: "änder" });
  expect(renamed.items).toHaveLength(2);
  for (const row of renamed.items)
    expect(row).toMatchObject({
      task: { title: "Änderung", archived: true },
      project: { archived: true },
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
    expect(await history({ from: date, to: date })).toMatchObject({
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
  const { scope, id, owner, history, read, task } = await fixture(true);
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
  const change = async (method: "DELETE" | "PATCH", userId: string) => {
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
        cookie: owner.cookie,
        body: JSON.stringify({ userId, membershipVersion }),
      },
    );
    expect(response.status).toBe(200);
  };
  await change("DELETE", a.userId);
  expect((await read(day, a.cookie)).status).toBe(404);
  await change("PATCH", b.userId);
  expect(await history(day, b.cookie)).toEqual(all);
  expect((await history()).totals).toEqual({ rows: 0, inRangeSeconds: 0 });
  expect((await read({ ...day, billable: true })).status).toBe(403);
});

it("excludes unfinished work and rejects a terminal token or mixed credentials", async () => {
  const { id, owner, scope, history, read, path } = await fixture();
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
  expect(await history({})).toMatchObject({ items: [], totals: emptyTotals });
});
