import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  ProjectBudgets,
  UninvoicedWork,
  ProjectCurrency,
  InvoiceItem,
} from "@devws/contracts";
import { GET as work } from "@/app/api/v1/workspaces/[id]/uninvoiced-work/route";
import { GET as budgets } from "@/app/api/v1/workspaces/[id]/project-budgets/route";
import { GET as personal } from "@/app/api/v1/account/export.zip/route";
import { PATCH as transfer } from "@/app/api/v1/workspaces/[id]/members/route";
import { POST as allHistory } from "@/app/api/v1/work-history/search/route";
import { POST as history } from "@/app/api/v1/workspaces/[id]/work-history/search/route";
import { GET as sessionDetail } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/[sessionId]/route";
import { POST as issue } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { GET as list } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import {
  GET as detail,
  PATCH as correct,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import { POST as create } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import {
  PATCH as finalize,
  DELETE as discard,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/route";
import { getDb } from "@/lib/db";
import * as clock from "@/modules/invoices/clock";
import { budgetUsagePercent } from "@/modules/finance/development-cost-report";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { exportFiles } from "../setup/export-zip";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());
const headers = { origin: BASE_URL, "content-type": "application/json" };
const day = "2025-01-03";
const at = (seconds: number) => new Date(Date.parse(day) + seconds * 1000);
const dates = (start: string, end = start) => ({ start, end });
type Target = { id: string; cookie: string };
type Scope = Target & { clientId: string; projectId: string };
async function project({ id, cookie }: Target, name = "Work"): Promise<Scope> {
  const { id: clientId } = await db.client.create({
    data: { workspaceId: id, name: "Client " + name },
  });
  const { id: projectId } = await db.project.create({
    data: {
      workspaceId: id,
      creationKey: randomUUID(),
      clientId,
      name,
      budgetAmount: "100",
      budgetCurrency: "EUR",
    },
  });
  return { id, cookie, clientId, projectId };
}
async function fixture() {
  const owner = await createSignedInUser(db, "owner@example.com");
  const { id } = await db.workspace.findFirstOrThrow({ where: { ownerId: owner.userId } });
  return { owner, ...(await project({ id, cookie: owner.cookie })) };
}
type Query = Record<string, string>;
function report({ cookie, id }: Target, route: typeof work, q: Query = {}, authorization?: string) {
  const path = route === work ? "uninvoiced-work" : "project-budgets";
  return apiRequest(route, `/workspaces/${id}/${path}?${new URLSearchParams(q)}`, {
    params: { id },
    cookie: authorization ? undefined : cookie,
    headers: authorization ? { authorization } : {},
  });
}
async function data(res: Response, status = 200) {
  const body = await res.json();
  expect(res.status, JSON.stringify(body.error)).toBe(status);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return body.data;
}
async function read(p: Target, q: Query = {}): Promise<UninvoicedWork> {
  return data(await report(p, work, q));
}
async function budget(p: Target, q: Query = {}): Promise<ProjectBudgets> {
  return data(await report(p, budgets, q));
}
function call(
  { id, projectId, cookie }: Scope,
  route: typeof work,
  tail: string,
  method = "GET",
  input?: object,
  params: Query = {},
) {
  return apiRequest(route, `/workspaces/${id}/projects/${projectId}/${tail}`, {
    params: { id, projectId, ...params },
    cookie,
    method,
    headers,
    body: JSON.stringify(input),
  });
}
async function draft(p: Scope, entryIds: string[], status = 201): Promise<InvoiceItem> {
  return data(
    await call(p, create, "invoices", "POST", { clientId: p.clientId, entryIds }),
    status,
  );
}
function change(p: Scope, invoiceId: string, action: "discard" | "finalize") {
  const remove = action === "discard";
  return call(
    p,
    remove ? discard : finalize,
    "invoices/" + invoiceId,
    remove ? "DELETE" : "PATCH",
    { action },
    { invoiceId },
  ).then((res) => data(res));
}
type Segment = [until: number, currency?: ProjectCurrency, rate?: number];
async function entry(
  p: Scope,
  from: number,
  to: number,
  segments: Segment[] = [[to, "EUR", 36]],
  extra: { billable?: boolean | null; timerUserId?: string; completedSessionId?: string } = {},
) {
  let cursor = from;
  const row = await db.timeEntry.create({
    data: {
      workspaceId: p.id,
      projectId: p.projectId,
      creationKey: randomUUID(),
      startsAt: at(from),
      endsAt: at(to),
      billable: true,
      ...extra,
      priceSegments: {
        create: segments.map(([until, currency, rateAmount]) => {
          const startsAt = at(cursor);
          cursor = until;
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
  return row.id;
}
async function edit(
  p: Scope,
  entryId: string,
  revision: number,
  start: number,
  end: number,
  billable: boolean,
) {
  const iso = (n: number) => at(n).toISOString().replace(".000Z", "Z");
  const result = await data(
    await call(
      p,
      correct,
      "time-entries/" + entryId,
      "PATCH",
      { startsAt: iso(start), endsAt: iso(end), revision, billable },
      { entryId },
    ),
  );
  expect(result).not.toHaveProperty("invoice");
}
function zone(userId: string, timezone: string) {
  return db.userPreferences.update({ where: { userId }, data: { timezone } });
}

it("matches POST, groups each refusal, preserves currency and releases discarded claims", async () => {
  const p = await fixture();
  const one = await entry(p, 0, 1, [[1, "EUR", 18]]);
  const two = await entry(p, 1, 2, [[2, "EUR", 18]]);
  const missing = await entry(p, 2, 12, [[7, "EUR", 20], [12]]);
  const mixed = await entry(p, 12, 32, [
    [22, "EUR", 36],
    [32, "USD", 40],
  ]);
  const unknown = await entry(p, 32, 42, [], { billable: null });
  const free = await entry(p, 42, 52, [[52, "EUR", 36]], { billable: false });
  const yen = await entry(p, 52, 112, [[112, "JPY", 90]]);
  const gap = await entry(p, 112, 122, [
    [117, "EUR", 36],
    [122, "EUR", 36],
  ]);
  await db.timeEntryPriceSegment.deleteMany({ where: { entryId: gap, startsAt: at(117) } });
  for (const ids of [[missing], [mixed], [unknown], [free], [one, yen], [gap]])
    await draft(p, ids, 409);
  const all = await read(p);
  expect(all).toMatchObject({ start: null, end: null, timeZone: "UTC", timeZoneFallback: false });
  expect(all.projects).toHaveLength(1);
  const row = all.projects[0]!;
  expect(row.blocked).toEqual({
    noRate: { seconds: 20, entries: 2 },
    mixedCurrency: { seconds: 20, entries: 1 },
  });
  expect(row.currencies).toEqual([
    {
      currency: "EUR",
      ready: { seconds: 2, amount: "0.01" },
      draft: { seconds: 0, amount: "0.00", invoices: 0 },
    },
    {
      currency: "JPY",
      ready: { seconds: 60, amount: "2" },
      draft: { seconds: 0, amount: "0", invoices: 0 },
    },
  ]);
  const first = await draft(p, [one, two]);
  expect(first.total).toBe(row.currencies[0]!.ready.amount);
  await draft(p, [one], 409);
  expect((await read(p)).projects[0]!.currencies[0]).toMatchObject({
    ready: { seconds: 0, amount: "0.00" },
    draft: { seconds: 2, amount: first.total, invoices: 1 },
  });
  await change(p, first.id, "discard");
  expect(await read(p)).toEqual(all);
  await draft(p, [one]);
  await draft(p, [two]);
  expect((await read(p)).projects[0]!.currencies[0]!.draft).toEqual({
    seconds: 2,
    amount: "0.02",
    invoices: 2,
  });
  expect((await read(p, dates(day))).projects[0]!.currencies[0]!.draft).toEqual({
    seconds: 2,
    amount: "0.01",
    invoices: 2,
  });
  const invoice = await draft(p, [yen]);
  expect(invoice.total).toBe("2");
  await change(p, invoice.id, "finalize");
  expect((await read(p)).projects[0]!.currencies.map((r) => r.currency)).toEqual(["EUR"]);
});

it("classifies the whole entry before it counts blocked seconds in the range", async () => {
  const p = await fixture();
  await entry(p, -10, 10, [
    [0, "USD", 20],
    [10, "EUR", 10],
  ]);
  const unpriced = await entry(p, 10, 20);
  await db.timeEntryPriceSegment.deleteMany({ where: { entryId: unpriced } });
  await entry(p, 86390, 86420, [[86400, "EUR", 10], [86420]]);
  expect((await read(p, dates(day))).projects[0]).toMatchObject({
    currencies: [],
    blocked: {
      noRate: { entries: 2, seconds: 20 },
      mixedCurrency: { entries: 1, seconds: 10 },
    },
  });
});

it("clips the original draft and ready prices at both limits, including after correction and deletion", async () => {
  const p = await fixture();
  const id = await entry(p, -3600, 90000, [
    [1800, "EUR", 36],
    [84600, "EUR", 72],
    [90000, "EUR", 108],
  ]);
  const ranges = [dates("2025-01-02"), dates(day), dates("2025-01-04")];
  async function pieces(key: "ready" | "draft") {
    const result = [];
    for (const q of ranges) result.push((await read(p, q)).projects[0]!.currencies[0]![key]);
    expect(result).toMatchObject([
      { seconds: 3600, amount: "36.00" },
      { seconds: 86400, amount: "1728.00" },
      { seconds: 3600, amount: "108.00" },
    ]);
    expect(result.reduce((sum, r) => sum + r.seconds, 0)).toBe(93600);
  }
  await pieces("ready");
  const invoice = await draft(p, [id]);
  await edit(p, id, 0, 91000, 92000, false);
  await pieces("draft");
  expect(
    (await read(p, dates("2025-01-02", "2025-01-04"))).projects[0]!.currencies[0]!.draft,
  ).toEqual({ seconds: 93600, amount: "1872.00", invoices: 1 });
  await db.timeEntry.delete({ where: { id } });
  expect((await read(p)).projects[0]!.currencies[0]!.draft).toEqual({
    seconds: 93600,
    amount: invoice.total,
    invoices: 1,
  });
  await pieces("draft");
  await change(p, invoice.id, "finalize");
  expect((await read(p)).projects).toEqual([]);
});

it.each([
  ["America/New_York", "2025-03-09", "2025-03-09T05:00Z", 23],
  ["America/New_York", "2025-11-02", "2025-11-02T04:00Z", 25],
  ["Pacific/Kiritimati", day, "2025-01-02T10:00Z", 24],
  ["Pacific/Pago_Pago", day, "2025-01-03T11:00Z", 24],
  ["Bad/Zone", day, "2025-01-03T00:00Z", 24],
] as const)(
  "uses %s on %s and assigns each second once",
  async (timezone, date, instant, hours) => {
    const p = await fixture();
    await zone(p.owner.userId, timezone);
    const first = (Date.parse(instant) - +at(0)) / 1000;
    const last = first + hours * 3600;
    const id = await entry(p, first - 10, last + 20, [[last + 20, "EUR", 1]]);
    const result = await read(p, dates(date));
    const fallback = timezone === "Bad/Zone";
    expect(result).toMatchObject({
      ...dates(date),
      timeZone: fallback ? "UTC" : timezone,
      timeZoneFallback: fallback,
    });
    const ready = result.projects[0]!.currencies[0]!.ready;
    expect(ready).toEqual({ seconds: hours * 3600, amount: hours + ".00" });
    await draft(p, [id]);
    expect((await read(p, dates(date))).projects[0]!.currencies[0]!.draft).toEqual({
      ...ready,
      invoices: 1,
    });
  },
);

it("applies the cost report limit and date codes and skips missing local dates", async () => {
  const p = await fixture();
  for (const [start, end, code] of [
    ["2024-01-01", "2025-01-01", "range_too_long"],
    ["2025-01-02", "2025-01-01", "reversed_range"],
  ] as const) {
    const result = await report(p, work, dates(start, end));
    expect(result.status).toBe(400);
    expect((await result.json()).error.details).toEqual([{ path: ["end"], code }]);
  }
  const invalid: Query[] = [{ start: day }, { end: day }, dates("2025-02-29"), dates("0000-12-31")];
  for (const q of invalid) expect((await report(p, work, q)).status).toBe(400);
  expect((await report(p, budgets, dates(day))).status).toBe(400);
  await read(p, dates("2024-01-01", "2024-12-31"));
  await zone(p.owner.userId, "Asia/Tokyo");
  expect((await read(p, dates("0001-01-01"))).projects).toEqual([]);
  await zone(p.owner.userId, "Pacific/Apia");
  await entry(p, -500000000, 1000);
  expect((await read(p, dates("2011-12-30"))).projects).toEqual([]);
});

it("uses present clients, shows unassigned work, disambiguates names and includes archives", async () => {
  const p = await fixture();
  const second = await project(p, " Work ");
  const third = await project(p, "Empty");
  await db.project.update({
    where: { id: third.projectId },
    data: { budgetCurrency: null, budgetAmount: null },
  });
  await draft(p, [await entry(p, 0, 60)]);
  await entry(second, 60, 120);
  await db.project.update({
    where: { id: p.projectId },
    data: { clientId: second.clientId, color: "mint", icon: "orbit", archivedAt: new Date() },
  });
  await db.project.update({ where: { id: second.projectId }, data: { clientId: null } });
  for (const result of [await read(p), await budget(p)]) {
    expect(result.projects.map((x) => x.projectId)).toEqual([second.projectId, p.projectId]);
    expect(result.projects.every((x) => x.duplicateName)).toBe(true);
    expect(new Set(result.projects.map((x) => x.projectLabel)).size).toBe(2);
    expect(result.projects[0]!.client).toBeNull();
    expect(result.projects[0]).toMatchObject({ projectColor: null, projectIcon: null });
    expect(result.projects[1]).toMatchObject({ projectColor: "mint", projectIcon: "orbit" });
    expect(result.projects[1]).toMatchObject({ client: { id: second.clientId }, archived: true });
  }
  expect((await read(p, { clientId: p.clientId })).projects).toEqual([]);
  expect((await read(p, { clientId: second.clientId })).projects).toMatchObject([
    { projectId: p.projectId },
  ]);
  expect((await read(p, { projectId: second.projectId })).projects).toMatchObject([
    { client: null, currencies: [{ ready: { seconds: 60 } }] },
  ]);
  expect(
    (await read(p, { clientId: second.clientId, projectId: second.projectId })).projects,
  ).toEqual([]);
  expect((await budget(p, { projectId: p.projectId })).projects).toMatchObject([{ used: "0.60" }]);
});
it("compares all saved prices with the current budget and reports uncovered time and other currencies", async () => {
  const p = await fixture();
  const where = { id: p.projectId };
  const row = async () => (await budget(p)).projects[0]!;
  expect(await row()).toMatchObject({
    used: "0.00",
    remaining: "100.00",
    usagePercent: "0.00",
    otherCurrencies: [],
    unratedSeconds: 0,
  });
  await change(p, (await draft(p, [await entry(p, 0, 1800)])).id, "finalize");
  await draft(p, [await entry(p, 1800, 3600)]);
  await entry(p, 3600, 5400);
  await entry(p, 5400, 7200, [[6000, "EUR", 36], [6600, "JPY", 90], [7200]]);
  await entry(p, 7200, 7800, [[7800, "USD", 12]]);
  await entry(p, 7800, 8000, [[8000, "EUR", 36]], { billable: false });
  await entry(p, 8000, 8100, [], { billable: null });
  await db.projectRate.create({
    data: {
      workspaceId: p.id,
      projectId: p.projectId,
      revision: 1,
      effectiveAt: at(0),
      amount: 200,
      currency: "EUR",
    },
  });
  expect(await row()).toMatchObject({
    budget: { amount: "100.00", currency: "EUR" },
    used: "60.00",
    remaining: "40.00",
    usagePercent: "60.00",
    unratedSeconds: 600,
    otherCurrencies: [
      { currency: "JPY", amount: "15" },
      { currency: "USD", amount: "2.00" },
    ],
  });
  await db.project.update({ where, data: { budgetAmount: 60 } });
  expect(await row()).toMatchObject({ remaining: "0.00", usagePercent: "100.00" });
  await db.project.update({ where, data: { budgetAmount: 35 } });
  expect(await row()).toMatchObject({ remaining: "-25.00", usagePercent: "171.43" });
  await db.project.update({ where, data: { budgetCurrency: "JPY" } });
  expect(await row()).toMatchObject({
    budget: { amount: "35", currency: "JPY" },
    used: "15",
    remaining: "20",
    usagePercent: "42.86",
    unratedSeconds: 600,
    otherCurrencies: [
      { currency: "EUR", amount: "60.00" },
      { currency: "USD", amount: "2.00" },
    ],
  });
  // The database currently rejects zero budgets on write.
  expect(budgetUsagePercent(6000n, 0n)).toBeNull();
});

async function session(p: Scope, timerUserId?: string) {
  const requestKey = randomUUID(),
    scope = { workspaceId: p.id, projectId: p.projectId };
  await db.projectTimerRequest.create({
    data: {
      ...scope,
      requestKey,
      inputRevision: 0,
      action: "start",
      timerUserId,
      memberRequestKey: timerUserId ? requestKey : null,
    },
  });
  const { id: completedSessionId } = await db.completedTimerSession.create({
    data: { ...scope, startRequestKey: requestKey, stoppedAt: at(180) },
  });
  return { completedSessionId, timerUserId };
}
async function rows({ id, cookie }: Target) {
  return data(
    await apiRequest(history, `/workspaces/${id}/work-history/search`, {
      method: "POST",
      params: { id },
      cookie,
      headers,
      body: JSON.stringify({ from: day, to: day }),
    }),
  );
}
async function intervals(p: Scope, sessionId: string) {
  return data(
    await call(p, sessionDetail, "completed-timer-sessions/" + sessionId, "GET", undefined, {
      sessionId,
    }),
  );
}

it("returns a marker on Owner entries, intervals and history, including corrections before and after numbering", async () => {
  const p = await fixture();
  const link = await session(p);
  const id = await entry(p, 0, 60, undefined, link);
  const plain = await entry(p, 180, 240);
  const marker = async (invoice: object | null) => {
    expect(
      (await data(await call(p, detail, "time-entries/" + id, "GET", undefined, { entryId: id })))
        .invoice,
    ).toEqual(invoice);
    expect(await data(await call(p, list, "time-entries"))).toMatchObject([
      { id: plain, invoice: null },
      { id, invoice },
    ]);
    expect((await intervals(p, link.completedSessionId)).intervals).toMatchObject([{ invoice }]);
    expect((await rows(p)).items).toMatchObject([
      { kind: "entry", invoice: null },
      { kind: "session", invoice },
    ]);
  };
  await marker(null);
  const a = await draft(p, [id]);
  const saved = { id: a.id, number: null, state: "draft", changed: false };
  await marker(saved);
  await edit(p, id, 0, 0, 50, true);
  await marker({ ...saved, changed: true });
  await change(p, a.id, "discard");
  await marker(null);
  const b = await draft(p, [id]);
  const final = await change(p, b.id, "finalize");
  const numbered = { id: b.id, number: final.number, state: "finalized", changed: false };
  await marker(numbered);
  await edit(p, id, 1, 0, 40, true);
  await marker({ ...numbered, changed: true });
  expect((await read(p)).projects[0]!.currencies[0]!.ready.seconds).toBe(60);
  const manual = await draft(p, [plain]);
  expect((await rows(p)).items[0].invoice).toEqual({ ...saved, id: manual.id });
  expect(
    Object.values(
      await exportFiles(await apiRequest(personal, "/account/export.zip", { cookie: p.cookie })),
    ).join(""),
  ).not.toContain('"invoice":');
});

it("keeps individual interval markers when a history row does not have a single invoice", async () => {
  const p = await fixture(),
    link = await session(p);
  const a = await entry(p, 0, 60, undefined, link),
    b = await entry(p, 120, 180, undefined, link);
  const first = await draft(p, [a]);
  expect((await rows(p)).items[0].invoice).toBeNull();
  const second = await draft(p, [b]);
  expect((await rows(p)).items[0].invoice).toBeNull();
  expect((await intervals(p, link.completedSessionId)).intervals).toMatchObject([
    { invoice: { id: first.id } },
    { invoice: { id: second.id } },
  ]);
  await change(p, first.id, "discard");
  await change(p, second.id, "discard");
  const whole = await draft(p, [a, b]);
  await edit(p, a, 0, 10, 60, true);
  expect((await rows(p)).items[0].invoice).toMatchObject({ id: whole.id, changed: true });
});

it("hides every marker from other roles, checks the present Team Owner in both directions and isolates filters", async () => {
  const foreign = await fixture();
  const { owner } = foreign;
  const member = await createSignedInUser(db, "member@example.com");
  const id = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const p = await project({ id, cookie: owner.cookie });
  const q = { ...p, cookie: member.cookie };
  const link = await session(p, member.userId);
  const source = await entry(p, 0, 60, undefined, link);
  const invoice = await draft(p, [source]);
  const own = await entry(p, 120, 180);
  await entry(foreign, 0, 60);
  for (const role of ["VIEWER", "ADMIN", "MEMBER"] as const) {
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: id, userId: member.userId } },
      data: { role },
    });
    for (const route of [work, budgets]) expect((await report(q, route)).status).toBe(403);
    const result = await rows(q),
      completed = await intervals(q, link.completedSessionId);
    expect(result.items).toHaveLength(1);
    expect(completed.intervals).toHaveLength(1);
    expect(JSON.stringify([result, completed])).not.toContain('"invoice":');
  }
  const token = await data(
    await call(foreign, issue, "terminal-tokens", "POST", { purpose: "TIMER", control: true }),
    201,
  );
  for (const route of [work, budgets]) {
    expect((await report(foreign, route, {}, "Bearer " + token.token)).status).toBe(401);
    expect((await report({ ...foreign, cookie: member.cookie }, route)).status).toBe(404);
    for (const projectId of [foreign.projectId, randomUUID()])
      expect((await data(await report(p, route, { projectId }))).projects).toEqual([]);
  }
  expect((await read(p, { clientId: foreign.clientId })).projects).toEqual([]);
  for (const [from, to] of [
    [owner, member],
    [member, owner],
  ] as const) {
    const target = await db.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: id, userId: to.userId } },
      select: { userId: true, membershipVersion: true },
    });
    await data(
      await apiRequest(transfer, `/workspaces/${id}/members`, {
        method: "PATCH",
        params: { id },
        headers,
        cookie: from.cookie,
        body: JSON.stringify(target),
      }),
    );
    for (const route of [work, budgets]) {
      expect((await report({ id, cookie: from.cookie }, route)).status).toBe(403);
      const result = await data(await report({ id, cookie: to.cookie }, route));
      expect(result.projects).toMatchObject([{ projectId: p.projectId }]);
      for (const user of [owner, member]) expect(JSON.stringify(result)).not.toContain(user.userId);
    }
    const current = { ...p, cookie: to.cookie };
    expect((await rows(current)).items).toMatchObject([
      { id: own, invoice: null },
      { id: link.completedSessionId, invoice: { id: invoice.id } },
    ]);
    expect((await intervals(current, link.completedSessionId)).intervals).toMatchObject([
      { invoice: { id: invoice.id } },
    ]);
    expect(JSON.stringify(await rows({ id, cookie: from.cookie }))).not.toContain('"invoice":');
  }
});
it("rejects 501 matching projects but counts only projects inside the filter", async () => {
  const p = await fixture();
  await entry(p, 0, 60);
  await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
      await tx.$executeRaw`WITH projects AS (
 INSERT INTO "Project" (id,"workspaceId","creationKey",name,"updatedAt","budgetAmount","budgetCurrency")
 SELECT gen_random_uuid(),${p.id}::uuid,gen_random_uuid(),'Project '||n,now(),1,'EUR' FROM generate_series(1,500)n RETURNING id,name
 ), entries AS (
 SELECT id, timestamptz '2024-01-01' + substring(name FROM 9)::int * interval '1 minute' AS t FROM projects
 ), saved AS (
 INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
 SELECT gen_random_uuid(),${p.id}::uuid,id,gen_random_uuid(),t,t+interval '1 minute',true,now() FROM entries RETURNING id,"startsAt","endsAt"
 )
 INSERT INTO "TimeEntryPriceSegment" ("workspaceId","entryId","startsAt","endsAt")
 SELECT ${p.id}::uuid,id,"startsAt","endsAt" FROM saved`;
    },
    { timeout: 30000 },
  );
  for (const route of [work, budgets]) {
    const result = await report(p, route);
    expect(result.status).toBe(400);
    expect((await result.json()).error.code).toBe("DEVELOPMENT_COST_REPORT_LIMIT");
    expect((await data(await report(p, route, { projectId: p.projectId }))).projects).toHaveLength(
      1,
    );
  }
  expect((await read(p, dates("2024-01-01"))).projects).toHaveLength(500);
});

it("keeps the original snapshot through finalization, payment and a project change", async () => {
  const p = await fixture();
  const invoice = await draft(p, [await entry(p, 0, 3600)]);
  const original = clock.invoiceClock;
  vi.spyOn(clock, "invoiceClock").mockImplementationOnce(async (tx, ...args) => {
    const [settings] = await tx.$queryRaw<
      { mode: string; isolation: string }[]
    >`SELECT current_setting('transaction_read_only') AS mode,current_setting('transaction_isolation') AS isolation`;
    expect(settings).toEqual({ mode: "on", isolation: "repeatable read" });
    await change(p, invoice.id, "finalize");
    await db.invoicePayment.create({
      data: {
        workspaceId: p.id,
        invoiceId: invoice.id,
        amount: 10,
        requestId: randomUUID(),
        paymentDate: at(0),
      },
    });
    await db.project.update({ where: { id: p.projectId }, data: { name: "After" } });
    return original(tx, ...args);
  });
  expect((await read(p)).projects).toMatchObject([
    {
      projectName: "Work",
      currencies: [{ draft: { amount: "36.00", seconds: 3600, invoices: 1 } }],
    },
  ]);
  expect((await read(p)).projects).toEqual([]);
  expect((await budget(p)).projects).toMatchObject([{ projectName: "After", used: "36.00" }]);
});

it("extends an active session on both time entry reads", async () => {
  const p = await fixture();
  const entryId = await entry(p, 0, 60);
  const where = { userId: p.owner.userId };
  const dayMs = 86400000;
  for (const route of [list, detail]) {
    await db.session.updateMany({ where, data: { expiresAt: new Date(Date.now() + 5 * dayMs) } });
    const res =
      route === list
        ? await call(p, list, "time-entries")
        : await call(p, detail, "time-entries/" + entryId, "GET", undefined, { entryId });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("Max-Age=604800");
    const session = await db.session.findFirstOrThrow({ where });
    expect(+session.expiresAt).toBeGreaterThan(Date.now() + 6 * dayMs);
  }
});

it("batches markers for owned workspaces and excludes partial claims and recorder invoices", async () => {
  const p = await fixture();
  const member = await createSignedInUser(db, "recorder@example.com");
  const team = await createTeamWorkspace(db, p.owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const q = await project({ id: team, cookie: p.cookie });
  const get = async (cookie: string) =>
    data(
      await apiRequest(allHistory, "/work-history/search", {
        method: "POST",
        headers,
        cookie,
        body: JSON.stringify({ from: day, to: day }),
      }),
    );
  const partial = await session(p);
  const a = await entry(p, 0, 60, undefined, partial);
  await entry(p, 120, 180, undefined, partial);
  const plain = await entry(p, 180, 240);
  const linked = await session(q, member.userId);
  const b = await entry(q, 0, 60, undefined, linked);
  const c = await entry(q, 80, 120, undefined, linked);
  const first = await draft(p, [a, plain]);
  const second = await draft(q, [b, c]);
  expect((await get(p.cookie)).items).toMatchObject([
    { id: plain, invoice: { id: first.id } },
    { id: partial.completedSessionId, invoice: null },
    { id: linked.completedSessionId, invoice: { id: second.id } },
  ]);
  const own = await get(member.cookie);
  expect(own.items).toMatchObject([{ id: linked.completedSessionId }]);
  expect(JSON.stringify(own)).not.toContain("invoice");
});
