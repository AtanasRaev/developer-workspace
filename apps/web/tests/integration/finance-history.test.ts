import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  FinanceHistory,
  ClientTotals,
  ProjectBudgets,
  DevelopmentCostReport,
  WorkspaceInvoices,
  ProjectCurrency,
} from "@devws/contracts";
import { GET as history } from "@/app/api/v1/workspaces/[id]/finance-history/route";
import { GET as clients } from "@/app/api/v1/workspaces/[id]/client-totals/route";
import { GET as budgets } from "@/app/api/v1/workspaces/[id]/project-budgets/route";
import { GET as costs } from "@/app/api/v1/workspaces/[id]/development-cost-report/route";
import { POST as invoices } from "@/app/api/v1/workspaces/[id]/invoices/search/route";
import { PATCH as transfer } from "@/app/api/v1/workspaces/[id]/members/route";
import { POST as issue } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { getDb } from "@/lib/db";
import * as clock from "@/modules/invoices/clock";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());
const headers = { origin: BASE_URL, "content-type": "application/json" };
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

const jan = (n: number) => new Date(Date.UTC(2025, 0, n));
const day = { from: "2025-01-03", to: "2025-01-03", interval: "day" };
const zone = (p: Awaited<ReturnType<typeof fixture>>, timezone: string) =>
  db.userPreferences.update({ where: { userId: p.owner.userId }, data: { timezone } });
function get({ cookie, id }: Target, route: typeof history, query: Query, authorization?: string) {
  const path = route === history ? "finance-history" : "client-totals";
  return apiRequest(route, `/workspaces/${id}/${path}?${new URLSearchParams(query)}`, {
    params: { id },
    cookie: authorization ? undefined : cookie,
    headers: authorization ? { authorization } : {},
  });
}
async function data(res: Response, status = 200) {
  const body = await res.json();
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.status, JSON.stringify(body.error)).toBe(status);
  return body.data;
}
async function read(p: Target, q: Query = day): Promise<FinanceHistory> {
  return data(await get(p, history, q));
}
async function totals(p: Target, q: Query = {}): Promise<ClientTotals> {
  return data(await get(p, clients, q));
}
async function work(
  p: Scope,
  start: Date,
  seconds: number,
  currency: ProjectCurrency | null = "EUR",
  rate = 36,
  billable = true,
) {
  const endsAt = new Date(+start + seconds * 1000);
  return db.timeEntry.create({
    data: {
      workspaceId: p.id,
      projectId: p.projectId,
      creationKey: randomUUID(),
      startsAt: start,
      endsAt,
      billable,
      priceSegments: billable
        ? {
            create: {
              startsAt: start,
              endsAt,
              currency,
              rateAmount: currency ? rate : null,
              rateRevision: currency ? 1 : null,
            },
          }
        : undefined,
    },
  });
}
async function invoice(
  p: Scope,
  number: number | null,
  dueDate: Date | null = null,
  currency: "EUR" | "JPY" = "EUR",
  instant = jan(3),
  total = 100,
) {
  const amount = currency === "JPY" ? String(total) : total.toFixed(2);
  const row = await db.invoice.create({
    data: {
      workspaceId: p.id,
      projectId: p.projectId,
      clientId: p.clientId,
      clientName: "Original",
      projectName: "Work",
      currency,
      total: amount,
      dueDate,
      createdAt: number ? jan(1) : instant,
      lines: {
        create: {
          sourceEntryId: randomUUID(),
          sourceRevision: 0,
          startsAt: jan(1),
          endsAt: new Date(+jan(1) + 3600000),
          durationSeconds: 3600n,
          amount,
          rateBreakdown: [{ hourlyRate: total.toFixed(4), billableSeconds: 3600, amount }],
        },
      },
    },
  });
  if (number) await finalize(row.id, number, instant);
  return row.id;
}
function finalize(id: string, number: number, finalizedAt: Date) {
  return db.invoice.update({ where: { id }, data: { number, finalizedAt } });
}
function pay(workspaceId: string, invoiceId: string, amount: string) {
  return db.invoicePayment.create({
    data: { workspaceId, invoiceId, amount, requestId: randomUUID(), paymentDate: jan(4) },
  });
}

it("splits work across clipped Monday weeks and keeps unpriced seconds under a currency filter", async () => {
  const p = await fixture();
  await work(p, jan(5), 86400 * 2);
  await work(p, jan(13), 60, null);
  await work(p, jan(14), 60, "JPY", 120);
  await work(p, jan(15), 60, "EUR", 100, false);
  const q = { ...day, to: "2025-01-15", interval: "week", currency: "EUR" };
  const result = await read(p, q);
  expect(result.periods).toEqual([
    { from: day.from, to: "2025-01-05", noRateSeconds: 0 },
    { from: "2025-01-06", to: "2025-01-12", noRateSeconds: 0 },
    { from: "2025-01-13", to: q.to, noRateSeconds: 60 },
  ]);
  expect(result.series).toMatchObject([
    {
      currency: "EUR",
      periods: [{ estimated: "864.00" }, { estimated: "864.00" }, { estimated: "0.00" }],
      totals: { estimated: "1728.00" },
    },
  ]);
  expect((await totals(p)).rows).toMatchObject([
    { currency: "EUR", amounts: { estimated: "1728.00" } },
    { currency: "JPY", amounts: { estimated: "2" } },
  ]);
});

it.each([
  ["America/New_York", "2025-03-09", "2025-03-09T05:00Z", 23],
  ["America/New_York", "2025-11-02", "2025-11-02T04:00Z", 25],
  ["America/Sao_Paulo", "2018-11-04", "2018-11-04T03:00Z", 23],
  ["Pacific/Kiritimati", day.from, "2025-01-02T10:00Z", 24],
  ["Pacific/Pago_Pago", day.from, "2025-01-03T11:00Z", 24],
  ["Bad/Zone", day.from, "2025-01-03T00:00Z", 24],
] as const)("assigns every second on %s %s once", async (timezone, date, start, hours) => {
  const p = await fixture();
  await zone(p, timezone);
  const first = new Date(start);
  await work(p, new Date(+first - 1000), hours * 3600 + 2);
  const result = await read(p, { ...day, from: date, to: date });
  const fallback = timezone === "Bad/Zone";
  expect(result).toMatchObject({
    timeZone: fallback ? "UTC" : timezone,
    timeZoneFallback: fallback,
    series: [{ periods: [{ estimated: (hours * 36).toFixed(2) }] }],
  });
});
it("clips months and rounds the range once across adjacent ranges", async () => {
  const p = await fixture();
  for (const date of ["2025-01-31", "2025-02-01"]) await work(p, new Date(date), 1, "EUR", 18);
  const q = { interval: "month", from: "2025-01-28", to: "2025-05-01" };
  const result = await read(p, q);
  expect(result.periods.map(({ from, to }) => [from, to])).toEqual([
    [q.from, "2025-01-31"],
    ["2025-02-01", "2025-02-28"],
    ["2025-03-01", "2025-03-31"],
    ["2025-04-01", "2025-04-30"],
    ["2025-05-01", q.to],
  ]);
  expect(result.series[0]!.periods.map((r) => r.estimated)).toEqual([
    "0.01",
    "0.01",
    "0.00",
    "0.00",
    "0.00",
  ]);
  expect(result.series[0]!.totals.estimated).toBe("0.01");
  const leap = await read(p, { ...q, from: "2024-02-01", to: "2024-03-01" });
  expect(leap.periods[0]!.to).toBe("2024-02-29");
  expect(leap.series).toEqual([]);
});

async function reverse(p: Scope, invoiceId: string, paymentId: string, at: string) {
  const key = { workspaceId: p.id, invoiceId, paymentId };
  await db.invoicePaymentReversal.create({ data: key });
  await db.invoicePaymentReversal.update({
    where: { workspaceId_invoiceId_paymentId: key },
    data: { recordedAt: new Date(at) },
  });
}

it("uses local finalization and reversal instants and the plain date of a payment on an older invoice", async () => {
  const p = await fixture();
  await zone(p, "America/New_York");
  const a = await invoice(p, 1, null, "JPY", new Date("2025-01-03T04:59:59.999Z"));
  const b = await invoice(p, 2, null, "EUR", new Date("2025-01-03T05:00:00Z"));
  const payment = await pay(p.id, a, "40");
  await reverse(p, a, payment.id, "2025-04-01T03:59:59.999Z");
  await reverse(p, b, (await pay(p.id, b, "20.25")).id, "2025-04-01T04:00Z");
  const before = await read(p, { ...day, from: "2025-01-02", to: "2025-01-02" });
  expect(before.series).toMatchObject([
    { currency: "JPY", totals: { invoiced: "100", received: "0" } },
  ]);
  expect((await read(p)).series).toMatchObject([
    { currency: "EUR", totals: { invoiced: "100.00", received: "0.00" } },
  ]);
  expect((await read(p, { ...day, from: "2025-01-04", to: "2025-01-04" })).series).toMatchObject([
    { currency: "EUR", totals: { invoiced: "0.00", received: "20.25" } },
    { currency: "JPY", totals: { invoiced: "0", received: "40" } },
  ]);
  const later = await read(p, { from: "2025-02-01", to: "2025-04-01", interval: "month" });
  expect(later.series).toMatchObject([
    {
      currency: "EUR",
      periods: [{ received: "0.00" }, { received: "0.00" }, { received: "-20.25" }],
      totals: { received: "-20.25" },
    },
    {
      currency: "JPY",
      periods: [{ received: "0" }, { received: "-40" }, { received: "0" }],
      totals: { received: "-40" },
    },
  ]);
  expect((await totals(p)).rows).toMatchObject([
    { amounts: { received: "0.00", outstanding: "100.00" } },
    { amounts: { received: "0", outstanding: "100" } },
  ]);
});

it("keeps the saved invoice client after a move and shows current names, archives and unassigned work", async () => {
  const p = await fixture();
  const next = await project(p, "Other");
  const none = await project(p, "Empty");
  await work(p, jan(3), 3600);
  await work(next, new Date(+jan(3) + 3600000), 600, "JPY", 12);
  await work(none, new Date(+jan(3) + 7200000), 1800);
  const old = await invoice(p, 1, jan(6));
  await pay(p.id, old, "20");
  await invoice(p, null);
  await db.project.update({
    where: { id: p.projectId },
    data: { clientId: next.clientId, archivedAt: jan(5) },
  });
  await db.project.update({ where: { id: none.projectId }, data: { clientId: null } });
  await db.client.updateMany({
    where: { id: { in: [p.clientId, next.clientId] } },
    data: { name: "Same" },
  });
  const result = await totals(p);
  const basis = { estimated: "currentProject", invoiced: "savedInvoice", received: "savedInvoice" };
  expect(result.clientBasis).toEqual({
    ...basis,
    outstanding: "savedInvoice",
    overdue: "savedInvoice",
  });
  const ordered = [p.clientId, next.clientId]
    .sort()
    .flatMap((id) => (id === p.clientId ? [id] : [id, id]));
  expect(result.rows.map((row) => row.client?.id)).toEqual([none.clientId, ...ordered, undefined]);
  expect(result.rows[0]).toEqual({
    client: { id: none.clientId, name: "Client Empty" },
    currency: null,
    amounts: null,
    projectCount: 0,
    invoiceCount: 0,
  });
  expect(result.rows.find((row) => row.client?.id === p.clientId)).toEqual({
    client: { id: p.clientId, name: "Same" },
    projectCount: 0,
    invoiceCount: 1,
    currency: "EUR",
    amounts: {
      estimated: "0.00",
      invoiced: "100.00",
      received: "20.00",
      outstanding: "80.00",
      overdue: "80.00",
    },
  });
  expect(result.rows.filter((row) => row.client?.id === next.clientId)).toMatchObject([
    {
      currency: "EUR",
      projectCount: 2,
      invoiceCount: 0,
      amounts: { estimated: "36.00", invoiced: "0.00" },
    },
    { currency: "JPY", projectCount: 2, invoiceCount: 0, amounts: { estimated: "2" } },
  ]);
  expect(result.rows.at(-1)).toMatchObject({
    client: null,
    projectCount: 1,
    amounts: { estimated: "18.00" },
  });
  const filtered = await totals(p, { currency: "JPY" });
  expect(filtered.rows.filter((r) => r.amounts)).toMatchObject([
    { client: { id: next.clientId }, currency: "JPY" },
  ]);
  expect(filtered.rows).toHaveLength(4);
  expect((await db.invoice.findUniqueOrThrow({ where: { id: old } })).clientName).toBe("Original");
  const q = { ...day, to: "2025-01-04" };
  const selected = await read(p, { ...q, clientId: p.clientId });
  expect(selected.clientBasis).toEqual(basis);
  expect(selected.series).toMatchObject([
    { totals: { estimated: "0.00", invoiced: "100.00", received: "20.00" } },
  ]);
  expect((await read(p, { ...q, projectId: p.projectId })).series).toMatchObject([
    { totals: { estimated: "36.00", invoiced: "100.00", received: "20.00" } },
  ]);
  expect(
    (await read(p, { ...q, clientId: next.clientId, projectId: p.projectId, currency: "EUR" }))
      .series,
  ).toMatchObject([{ totals: { estimated: "36.00", invoiced: "0.00", received: "0.00" } }]);
  expect(
    (await read(p, { ...q, clientId: next.clientId, projectId: p.projectId, currency: "JPY" }))
      .series,
  ).toEqual([]);
});

async function agreement() {
  const p = await fixture();
  await zone(p, "America/New_York");
  await work(p, new Date("2025-02-01T04:30Z"), 3600);
  await work(p, jan(3), 1200);
  const a = await invoice(p, 1, jan(37), "EUR", new Date("2025-02-01T04:59Z"));
  await db.invoicePayment.create({
    data: {
      workspaceId: p.id,
      invoiceId: a,
      amount: "12.34",
      paymentDate: jan(34),
      requestId: randomUUID(),
    },
  });
  await invoice(p, 2, null, "EUR", new Date("2025-02-01T05:00Z"), 20);
  const other = await project(p, "Second");
  await invoice(other, 3, jan(6), "JPY");
  await invoice(other, 4, null, "EUR", jan(4), 5);
  const base = `/workspaces/${p.id}`;
  const options = { params: { id: p.id }, cookie: p.cookie };
  const q = { from: "2025-01-01", to: "2025-02-28", interval: "month", projectId: p.projectId };
  const range = `?start=${q.from}&end=${q.to}&dates=local`;
  const cost: DevelopmentCostReport = await data(
    await apiRequest(costs, base + "/development-cost-report" + range, options),
  );
  const report = cost.projects.find((r) => r.projectId === p.projectId)!.currencies[0]!;
  const series = (await read(p, q)).series[0]!;
  return { p, report, series, base, options };
}

it("agrees with local cost estimates across months", async () => {
  const { report, series } = await agreement();
  expect(series.periods.map((r) => r.estimated)).toEqual(["30.00", "18.00"]);
  expect(series.totals.estimated).toBe(report.billableAmount);
});
it("agrees with local cost invoice totals across months", async () => {
  const { report, series } = await agreement();
  expect(series.periods.map((r) => r.invoiced)).toEqual(["100.00", "20.00"]);
  expect(series.totals.invoiced).toBe(report.finalizedInvoiceTotal);
});
it("agrees with all-time invoice balances per currency", async () => {
  const { p, base, options } = await agreement();
  const search: WorkspaceInvoices = await data(
    await apiRequest(invoices, base + "/invoices/search", {
      ...options,
      method: "POST",
      headers,
      body: "{}",
    }),
  );
  const { rows } = await totals(p);
  expect(search.allTimeTotals).toHaveLength(2);
  for (const total of search.allTimeTotals!) {
    const group = rows.filter((r) => r.currency === total.currency);
    for (const field of ["outstanding", "overdue"] as const) {
      expect(group.reduce((sum, r) => sum + Number(r.amounts![field]), 0)).toBeCloseTo(
        Number(total[field].amount),
        4,
      );
    }
  }
});
it("agrees with the lifetime budget for a single project in the budget currency", async () => {
  const { p, base, options } = await agreement();
  const result: ProjectBudgets = await data(
    await apiRequest(budgets, base + "/project-budgets?projectId=" + p.projectId, options),
  );
  const budget = result.projects[0]!;
  const row = (await totals(p)).rows.find(
    (r) => r.currency === budget.budget.currency && r.client?.id === p.clientId,
  );
  expect(row!.amounts!.estimated).toBe(budget.used);
});

it("enforces inclusive range limits, query fields and the client limit", async () => {
  const p = await fixture();
  const year = { from: "2024-01-01", to: "2024-12-31", interval: "month" };
  expect((await read(p, year)).periods).toHaveLength(12);
  expect((await read(p, { ...year, to: "2024-04-01", interval: "day" })).periods).toHaveLength(92);
  for (const q of [
    { ...year, to: "2025-01-01" },
    { ...year, to: "2024-04-02", interval: "day" },
    { ...day, to: "2025-01-02" },
  ]) {
    const res = await get(p, history, q);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatchObject({
      code: "VALIDATION_ERROR",
      details: [{ path: ["to"], code: q.to < q.from ? "reversed_range" : "range_too_long" }],
    });
  }
  for (const q of [
    {},
    { ...day, from: "2025-02-29" },
    { ...day, interval: "year" },
    { ...day, clientId: "x" },
    { ...day, projectId: "x" },
    { ...day, currency: "ZZZ" },
  ])
    await data(await get(p, history, q), 400);
  await data(await get(p, clients, day), 400);
  await data(await get(p, clients, { currency: "ZZZ" }), 400);
  await db.client.createMany({
    data: Array.from({ length: 499 }, (_, i) => ({ workspaceId: p.id, name: "Name " + i })),
  });
  expect((await totals(p)).rows).toHaveLength(500);
  await db.client.create({ data: { workspaceId: p.id, name: "Beyond" } });
  const res = await get(p, clients, { currency: "EUR" });
  expect(res.status).toBe(400);
  expect((await res.json()).error.code).toBe("CLIENT_TOTALS_LIMIT");
});

it("checks session access, workspace isolation and Team ownership in both directions", async () => {
  const foreign = await fixture();
  const { owner } = foreign;
  const member = await createSignedInUser(db, "member@example.com");
  const id = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const p = await project({ id, cookie: owner.cookie });
  await work(p, jan(3), 3600);
  await work(foreign, jan(3), 1800);
  await invoice(foreign, 1);
  await invoice(p, 1);
  const token = await data(
    await apiRequest(
      issue,
      `/workspaces/${foreign.id}/projects/${foreign.projectId}/terminal-tokens`,
      {
        params: { id: foreign.id, projectId: foreign.projectId },
        cookie: owner.cookie,
        method: "POST",
        headers,
        body: JSON.stringify({ purpose: "TIMER", control: true }),
      },
    ),
    201,
  );
  const routes = [history, clients];
  const query = (route: typeof history): Query => (route === history ? day : {});
  for (const route of routes) {
    await data(await get(foreign, route, query(route), "Bearer " + token.token), 401);
    await data(await get({ ...foreign, cookie: member.cookie }, route, query(route)), 404);
  }
  for (const role of ["VIEWER", "ADMIN", "MEMBER"] as const) {
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: id, userId: member.userId } },
      data: { role },
    });
    for (const route of routes)
      await data(await get({ ...p, cookie: member.cookie }, route, query(route)), 403);
  }
  const filters: Query[] = [{ projectId: foreign.projectId }, { clientId: foreign.clientId }];
  for (const filter of filters) {
    const result = await read(p, { ...day, ...filter });
    expect(result.series).toEqual([]);
    expect(result.periods[0]!.noRateSeconds).toBe(0);
  }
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
    for (const route of routes) {
      await data(await get({ id, cookie: from.cookie }, route, query(route)), 403);
      const result = await data(await get({ id, cookie: to.cookie }, route, query(route)));
      const values = route === history ? result.series : result.rows;
      expect(values).toHaveLength(1);
      expect(values[0].totals ?? values[0].amounts).toMatchObject({
        estimated: "36.00",
        invoiced: "100.00",
      });
      for (const user of [owner, member]) expect(JSON.stringify(result)).not.toContain(user.userId);
    }
  }
});

it.each(["history", "clients"])(
  "keeps one read-only snapshot during finalization and payment for %s",
  async (route) => {
    const p = await fixture();
    const a = await invoice(p, 1);
    const draft = await invoice(p, null);
    const original = clock.invoiceClock;
    const spy = vi.spyOn(clock, "invoiceClock").mockImplementationOnce(async (tx, ...args) => {
      const [row] = await tx.$queryRaw<
        { mode: string; isolation: string; now: Date }[]
      >`SELECT current_setting('transaction_read_only') AS mode,current_setting('transaction_isolation') AS isolation,transaction_timestamp() AS now`;
      expect(row).toMatchObject({ mode: "on", isolation: "repeatable read" });
      await finalize(draft, 2, jan(3));
      await pay(p.id, a, "25");
      const c = await original(tx, ...args);
      expect(c.now).toEqual(row!.now);
      return c;
    });
    const current = async () =>
      route === "history"
        ? (await read(p, { ...day, to: "2025-01-04" })).series[0]!.totals
        : (await totals(p)).rows[0]!.amounts;
    expect(await current()).toMatchObject({ invoiced: "100.00", received: "0.00" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await current()).toMatchObject({ invoiced: "200.00", received: "25.00" });
  },
);

it("splits saved rate changes and missing rates at adjoining local day boundaries", async () => {
  const p = await fixture();
  await zone(p, "Pacific/Kiritimati");
  const at = (s: number) => new Date(Date.parse("2025-01-03T10:00:00Z") + s * 1000);
  await db.timeEntry.create({
    data: {
      workspaceId: p.id,
      projectId: p.projectId,
      creationKey: randomUUID(),
      billable: true,
      startsAt: at(-4),
      endsAt: at(5),
      priceSegments: {
        create: [
          { startsAt: at(-4), endsAt: at(-1), currency: "EUR", rateAmount: 36, rateRevision: 1 },
          { startsAt: at(-1), endsAt: at(1) },
          { startsAt: at(1), endsAt: at(5), currency: "JPY", rateAmount: 450, rateRevision: 2 },
        ],
      },
    },
  });
  const next = "2025-01-04";
  const both = await read(p, { ...day, to: next });
  expect(both.periods.map((r) => r.noRateSeconds)).toEqual([1, 1]);
  expect(both.series.map((s) => s.periods.map((r) => r.estimated))).toEqual([
    ["0.03", "0.00"],
    ["0", "1"],
  ]);
  expect((await read(p)).series).toMatchObject([
    { currency: "EUR", totals: { estimated: "0.03" } },
  ]);
  expect((await read(p, { ...day, from: next, to: next })).series).toMatchObject([
    { currency: "JPY", totals: { estimated: "1" } },
  ]);
});

it("keeps a plain payment date on a skipped day without counting any work twice", async () => {
  const p = await fixture();
  await zone(p, "Pacific/Apia");
  const skip = "2011-12-30";
  await work(p, new Date("2011-12-30T09:59:59Z"), 2);
  const id = await invoice(p, 1, null, "EUR", new Date("2011-12-28T10:00:00Z"));
  await db.invoicePayment.create({
    data: {
      workspaceId: p.id,
      invoiceId: id,
      requestId: randomUUID(),
      amount: 10,
      paymentDate: new Date(skip),
    },
  });
  const result = await read(p, { interval: "day", from: "2011-12-29", to: "2011-12-31" });
  expect(result.series[0]!.periods.map((r) => r.estimated)).toEqual(["0.01", "0.00", "0.01"]);
  expect((await read(p, { ...day, from: skip, to: skip })).series).toMatchObject([
    { totals: { estimated: "0.00", received: "10.00" } },
  ]);
});
