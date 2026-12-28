import { randomUUID } from "node:crypto";
import {
  ClientTotals,
  DailyWork,
  DevelopmentCostReport,
  FinanceHistory,
  InvoiceDetailItem,
  InvoiceItem,
  ProjectBudgets,
  UninvoicedWork,
  WorkspaceInvoices,
  type ProjectCurrency,
} from "@devws/contracts";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET as daily } from "@/app/api/v1/workspaces/[id]/daily-work/route";
import { GET as costs } from "@/app/api/v1/workspaces/[id]/development-cost-report/route";
import { GET as costCsv } from "@/app/api/v1/workspaces/[id]/development-cost-report.csv/route";
import { GET as history } from "@/app/api/v1/workspaces/[id]/finance-history/route";
import { GET as clients } from "@/app/api/v1/workspaces/[id]/client-totals/route";
import { GET as budgets } from "@/app/api/v1/workspaces/[id]/project-budgets/route";
import { GET as work } from "@/app/api/v1/workspaces/[id]/uninvoiced-work/route";
import { POST as search } from "@/app/api/v1/workspaces/[id]/invoices/search/route";
import { POST as invoiceCsv } from "@/app/api/v1/workspaces/[id]/invoices/search.csv/route";
import { POST as create } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import { GET as detail } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/route";
import { getDb } from "@/lib/db";
import * as clock from "@/modules/invoices/clock";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { parseCsv } from "../setup/parse-csv";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());

const zone = "America/New_York";
const from = "2025-01-31";
const to = "2025-02-05";
const headers = { origin: BASE_URL, "content-type": "application/json" };

async function data(response: Response, status = 200) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body.error)).toBe(status);
  return body.data;
}

function minor(currency: ProjectCurrency, amount: string) {
  expect(amount).toMatch(currency === "JPY" ? /^-?\d+$/ : /^-?\d+\.\d{2}$/);
  return Number(amount.replace(".", ""));
}

function sum<T>(rows: T[], value: (row: T) => number) {
  return rows.reduce((total, row) => total + value(row), 0);
}

async function project(workspaceId: string, currency: ProjectCurrency, hourlyRate: number) {
  const client =
    currency === "JPY"
      ? null
      : await db.client.create({ data: { workspaceId, name: "Client " + currency } });
  const { id: projectId } = await db.project.create({
    data: {
      workspaceId,
      name: currency,
      clientId: client?.id,
      creationKey: randomUUID(),
      ...(currency === "EUR" ? { budgetAmount: "100", budgetCurrency: currency } : {}),
    },
  });
  async function entry(
    start: string,
    seconds: number,
    billable: boolean | null = true,
    rated = true,
  ) {
    const startsAt = new Date(start);
    const endsAt = new Date(+startsAt + seconds * 1000);
    const row = await db.timeEntry.create({
      data: {
        workspaceId,
        projectId,
        creationKey: randomUUID(),
        startsAt,
        endsAt,
        billable,
        priceSegments: billable
          ? {
              create: {
                startsAt,
                endsAt,
                currency: rated ? currency : null,
                rateAmount: rated ? hourlyRate : null,
                rateRevision: rated ? 1 : null,
              },
            }
          : undefined,
      },
    });
    return row.id;
  }
  return { projectId, client, currency, entry };
}

type Project = Awaited<ReturnType<typeof project>>;

async function checkCsv(
  reports: DevelopmentCostReport,
  invoices: WorkspaceInvoices,
  costs: Response,
  search: Response,
) {
  const [costHeader, ...costRows] = await parseCsv(costs);
  expect(costHeader).toEqual([
    "Project",
    "Project ID",
    "Currency",
    "Tracked (seconds)",
    "Billable (seconds)",
    "Unrated billable (seconds)",
    "Billable amount",
    "Finalized invoice total",
    "Net paid",
    "Outstanding",
    "Budget",
    "Usage (%)",
  ]);
  expect(costRows).toEqual(
    reports.projects.map((p) => {
      const c = p.currencies[0]!;
      return [
        p.projectName,
        p.projectId,
        c.currency,
        String(p.trackedSeconds),
        String(c.pricedBillableSeconds),
        String(p.unratedBillableSeconds),
        c.billableAmount,
        c.finalizedInvoiceTotal,
        c.netPaid,
        c.outstanding,
        c.budget?.amount ?? "",
        c.budget?.usagePercent ?? "",
      ];
    }),
  );
  const [invoiceHeader, ...invoiceRows] = await parseCsv(search);
  expect(invoiceHeader).toEqual([
    "Number",
    "Status",
    "Overdue",
    "Client",
    "Project",
    "Currency",
    "Total",
    "Net paid",
    "Outstanding",
    "Created at (UTC)",
    "Finalized at (UTC)",
    "Due date",
    "Invoice ID",
  ]);
  expect(invoiceRows).toEqual(
    invoices.items.map((item) => [
      item.number ?? "",
      item.payments?.status ?? "draft",
      String(item.payments?.overdue ?? false),
      item.clientName,
      item.projectName,
      item.currency,
      item.total,
      item.payments?.netPaid ?? "",
      item.payments?.outstanding ?? "",
      item.createdAt,
      item.finalizedAt ?? "",
      item.dueDate ?? "",
      item.id,
    ]),
  );
  for (const { currency } of reports.projects.flatMap((p) => p.currencies)) {
    const amounts = (rows: string[][], index: number) =>
      sum(rows, (row) => minor(currency, row[index]!));
    const cost = costRows.filter((row) => row[2] === currency);
    const json = reports.projects
      .flatMap((p) => p.currencies)
      .filter((c) => c.currency === currency);
    expect(amounts(cost, 6)).toBe(sum(json, (c) => minor(currency, c.billableAmount)));
    const finalized = invoiceRows.filter((row) => row[5] === currency && row[1] !== "draft");
    const items = invoices.items.filter((item) => item.currency === currency && item.payments);
    expect(amounts(finalized, 6)).toBe(sum(items, (item) => minor(currency, item.total)));
    expect(amounts(finalized, 7)).toBe(
      sum(items, (item) => minor(currency, item.payments!.netPaid)),
    );
    expect(amounts(finalized, 8)).toBe(
      sum(items, (item) => minor(currency, item.payments!.outstanding)),
    );
    expect([amounts(cost, 7), amounts(cost, 8), amounts(cost, 9)]).toEqual([
      amounts(finalized, 6),
      amounts(finalized, 7),
      amounts(finalized, 8),
    ]);
  }
}

it("checks time, amounts and invoice balances across the Finance routes for a Team Owner", async () => {
  const owner = await createSignedInUser(db, "owner@example.com");
  const id = await createTeamWorkspace(db, owner.userId);
  await db.userPreferences.update({ where: { userId: owner.userId }, data: { timezone: zone } });
  const original = clock.invoiceClock;
  vi.spyOn(clock, "invoiceClock").mockImplementation(async (...args) => ({
    ...(await original(...args)),
    now: new Date("2025-02-05T12:00Z"),
  }));
  const base = `/workspaces/${id}`;
  const options = { cookie: owner.cookie, params: { id } };
  const get = (route: typeof daily, path: string) => apiRequest(route, base + path, options);
  const post = (route: typeof search, path: string) =>
    apiRequest(route, base + path, { ...options, headers, method: "POST", body: "{}" });

  const eur = await project(id, "EUR", 36);
  const usd = await project(id, "USD", 48);
  const jpy = await project(id, "JPY", 1800);
  await eur.entry("2025-02-01T04:30Z", 3600);
  await usd.entry("2025-02-01T10:00Z", 900);
  await usd.entry("2025-02-01T11:00Z", 600, true, false);
  await jpy.entry("2025-02-01T10:00Z", 3600);
  await jpy.entry("2025-02-01T11:00Z", 300, false);
  await jpy.entry("2025-02-01T12:00Z", 600, null);

  async function invoice(
    p: Project,
    start: string,
    seconds: number,
    number?: number,
    dueDate?: string,
  ) {
    const entryId = await p.entry(start, seconds);
    const path = `${base}/projects/${p.projectId}/invoices`;
    const params = { id, projectId: p.projectId };
    const draft = InvoiceItem.parse(
      await data(
        await apiRequest(create, path, {
          ...options,
          params,
          headers,
          method: "POST",
          body: JSON.stringify({ clientId: p.client!.id, entryIds: [entryId], dueDate }),
        }),
        201,
      ),
    );
    if (number) {
      await db.invoice.update({
        where: { id: draft.id },
        data: { number, finalizedAt: new Date("2025-02-02T12:00Z") },
      });
    }
    return draft.id;
  }
  const draft = await invoice(eur, "2025-02-01T10:00Z", 1800);
  const overdue = await invoice(eur, "2025-02-01T11:00Z", 3600, 1, "2025-02-03");
  const reversed = await invoice(eur, "2025-02-01T12:00Z", 900, 2);
  const partial = await invoice(usd, "2025-02-01T12:00Z", 3600, 3);
  const paid = await invoice(usd, "2025-02-01T13:00Z", 1800, 4);
  const pay = (invoiceId: string, amount: string) =>
    db.invoicePayment.create({
      data: {
        workspaceId: id,
        invoiceId,
        amount,
        requestId: randomUUID(),
        paymentDate: new Date("2025-02-03"),
      },
    });
  await pay(partial, "12.34");
  await pay(paid, "24.00");
  const payment = await pay(reversed, "9.00");
  const key = { workspaceId: id, invoiceId: reversed, paymentId: payment.id };
  await db.invoicePaymentReversal.create({ data: key });
  await db.invoicePaymentReversal.update({
    where: { workspaceId_invoiceId_paymentId: key },
    data: { recordedAt: new Date("2025-02-04T12:00Z") },
  });

  const range = `from=${from}&to=${to}`;
  const dates = `start=${from}&end=${to}&dates=local`;
  const days = DailyWork.parse(await data(await get(daily, "/daily-work?" + range)));
  const report = DevelopmentCostReport.parse(
    await data(await get(costs, "/development-cost-report?" + dates)),
  );
  const totals = ClientTotals.parse(await data(await get(clients, "/client-totals")));
  const budget = ProjectBudgets.parse(await data(await get(budgets, "/project-budgets")));
  const pending = UninvoicedWork.parse(await data(await get(work, "/uninvoiced-work")));
  const invoices = WorkspaceInvoices.parse(await data(await post(search, "/invoices/search")));
  const histories: FinanceHistory[] = [];
  for (const interval of ["day", "week", "month"]) {
    histories.push(
      FinanceHistory.parse(
        await data(await get(history, `/finance-history?${range}&interval=${interval}`)),
      ),
    );
  }
  for (const result of [days, report, pending, ...histories]) expect(result.timeZone).toBe(zone);
  expect(days.projects).toHaveLength(3);
  expect(report.projects).toHaveLength(3);
  expect(pending.projects).toHaveLength(3);
  expect(totals.rows).toHaveLength(3);
  expect(invoices.items).toHaveLength(5);
  expect(invoices.allTimeTotals).toHaveLength(2);
  expect(budget.projects).toHaveLength(1);
  for (const result of histories) {
    expect(result.series).toHaveLength(3);
    expect(sum(result.periods, (period) => period.noRateSeconds)).toBe(600);
  }

  const items = new Map(invoices.items.map((item) => [item.id, item.payments]));
  expect(items.get(draft)).toBeNull();
  expect(items.get(overdue)).toMatchObject({ status: "unpaid", overdue: true });
  expect(items.get(partial)).toMatchObject({ status: "partially_paid", overdue: false });
  expect(items.get(paid)).toMatchObject({ status: "paid", overdue: false });
  expect(items.get(reversed)).toMatchObject({ status: "unpaid", overdue: false });

  const finalized: InvoiceItem[] = [];
  for (const item of invoices.items.filter((item) => item.finalizedAt)) {
    const path = `${base}/projects/${item.projectId}/invoices/${item.id}`;
    const params = { id, projectId: item.projectId, invoiceId: item.id };
    finalized.push(
      InvoiceDetailItem.parse(await data(await apiRequest(detail, path, { ...options, params }))),
    );
  }

  const expected = [
    {
      project: eur,
      tracked: 9900,
      priced: 9900,
      unrated: 0,
      ready: 3600,
      draft: 1800,
      final: 4500,
      estimated: 9900,
      invoiced: 4500,
      received: 0,
      outstanding: 4500,
      overdue: 3600,
    },
    {
      project: usd,
      tracked: 6900,
      priced: 6300,
      unrated: 600,
      ready: 900,
      draft: 0,
      final: 5400,
      estimated: 8400,
      invoiced: 7200,
      received: 3634,
      outstanding: 3566,
      overdue: 0,
    },
    {
      project: jpy,
      tracked: 4500,
      priced: 3600,
      unrated: 0,
      ready: 3600,
      draft: 0,
      final: 0,
      estimated: 1800,
      invoiced: 0,
      received: 0,
      outstanding: 0,
      overdue: 0,
    },
  ];
  for (const e of expected) {
    const { projectId, currency, client } = e.project;
    const units = (amount: string) => minor(currency, amount);
    const time = days.projects.find((p) => p.id === projectId)!;
    const cost = report.projects.find((p) => p.projectId === projectId)!;
    expect(cost.currencies).toHaveLength(1);
    const c = cost.currencies[0]!;
    expect(c.currency).toBe(currency);
    expect(cost.trackedSeconds).toBe(e.tracked);
    expect(sum(time.days, (day) => day.seconds)).toBe(cost.trackedSeconds);
    expect(sum(time.days, (day) => day.billableSeconds!)).toBe(e.priced + e.unrated);
    expect(cost.unratedBillableSeconds).toBe(e.unrated);
    expect(c.pricedBillableSeconds).toBe(e.priced);
    expect(units(c.billableAmount)).toBe(e.estimated);
    expect(units(c.finalizedInvoiceTotal)).toBe(e.invoiced);
    expect(units(c.netPaid)).toBe(e.received);
    expect(units(c.outstanding)).toBe(e.outstanding);

    const row = totals.rows.find((r) => r.currency === currency)!;
    expect(row.client?.id).toBe(client?.id);
    const amounts = row.amounts!;
    for (const result of histories) {
      const series = result.series.find((s) => s.currency === currency)!;
      expect(units(series.totals.estimated)).toBe(units(c.billableAmount));
      for (const field of ["estimated", "invoiced", "received"] as const) {
        expect(units(series.totals[field])).toBe(e[field]);
        expect(units(amounts[field])).toBe(units(series.totals[field]));
        expect(sum(series.periods, (period) => units(period[field]))).toBe(e[field]);
      }
    }

    const rows = invoices.items.filter((item) => item.currency === currency);
    expect(rows.every((item) => item.projectId === projectId && item.clientId === client?.id)).toBe(
      true,
    );
    const balances = invoices.allTimeTotals!.find((t) => t.currency === currency);
    for (const field of ["outstanding", "overdue"] as const) {
      const relevant = rows.filter(
        (item) => item.payments && (field === "outstanding" || item.payments.overdue),
      );
      const total = sum(relevant, (item) => units(item.payments!.outstanding));
      expect(total).toBe(e[field]);
      expect(units(amounts[field])).toBe(total);
      if (balances) expect(units(balances[field].amount)).toBe(total);
      else expect(rows).toHaveLength(0);
    }

    const projectWork = pending.projects.find((p) => p.projectId === projectId)!;
    expect(projectWork.blocked.noRate.seconds).toBe(e.unrated);
    expect(projectWork.currencies).toHaveLength(1);
    const available = projectWork.currencies[0]!;
    expect(available.currency).toBe(currency);
    expect(available.ready.seconds).toBe(e.ready);
    expect(available.draft.seconds).toBe(e.draft);
    const lines = finalized
      .filter((item) => item.currency === currency)
      .flatMap((item) => item.lines);
    const seconds = sum(lines, (line) => line.durationSeconds);
    expect(seconds).toBe(e.final);
    expect(available.ready.seconds + available.draft.seconds + seconds).toBe(
      c.pricedBillableSeconds,
    );
    expect(
      units(available.ready.amount) +
        units(available.draft.amount) +
        sum(lines, (line) => units(line.amount)),
    ).toBe(units(c.billableAmount));

    if (currency === "EUR") {
      const b = budget.projects[0]!;
      expect(b.projectId).toBe(projectId);
      expect(b.budget.currency).toBe(currency);
      expect(units(b.used)).toBe(units(c.billableAmount));
      expect(time.days).toMatchObject([
        { date: from, seconds: 1800 },
        { date: "2025-02-01", seconds: 8100 },
      ]);
      const series = histories[0]!.series.find((s) => s.currency === currency)!;
      expect(series.periods.map((p) => units(p.estimated))).toEqual([1800, 8100, 0, 0, 0, 0]);
      expect(series.periods.map((p) => units(p.received))).toEqual([0, 0, 0, 900, -900, 0]);
    }
    if (currency === "JPY")
      expect(time.days[0]).toMatchObject({ nonBillableSeconds: 300, undecidedSeconds: 600 });
  }

  await checkCsv(
    report,
    invoices,
    await get(costCsv, "/development-cost-report.csv?" + dates),
    await post(invoiceCsv, "/invoices/search.csv"),
  );
});
