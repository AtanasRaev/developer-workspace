import { randomUUID } from "node:crypto";
import {
  DevelopmentCostReport,
  InvoiceItem,
  InvoicePaymentItem,
  TimeEntryItem,
} from "@devws/contracts";
import { afterAll, beforeEach, expect, it } from "vitest";
import { GET as readReport } from "@/app/api/v1/workspaces/[id]/development-cost-report/route";
import { POST as recordPayment } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/payments/route";
import { POST as reversePayment } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/payments/[paymentId]/reversal/route";
import { POST as createInvoice } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import { POST as createEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const dayMs = 86_400_000;

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

async function personalOwner() {
  const owner = await createSignedInUser(db, "cost-owner@example.com");
  const { id } = await db.workspace.findFirstOrThrow({
    where: { ownerId: owner.userId, type: "PERSONAL" },
  });
  return { cookie: owner.cookie, id };
}

function requestReport(
  owner: Awaited<ReturnType<typeof personalOwner>>,
  start: string,
  end: string,
) {
  return apiRequest(
    readReport,
    `/workspaces/${owner.id}/development-cost-report?start=${start}&end=${end}`,
    {
      cookie: owner.cookie,
      params: { id: owner.id },
    },
  );
}

it("groups full saved time and historical invoice balances independently by project and currency", async () => {
  const owner = await personalOwner();
  const today = new Date();
  const start = new Date(Math.floor(today.getTime() / dayMs) * dayMs - dayMs);
  const at = (second: number) =>
    new Date(start.getTime() + second * 1000).toISOString().replace(".000Z", "Z");
  const date = at(0).slice(0, 10);
  const nextDate = at(86_400).slice(0, 10);
  const client = await db.client.create({ data: { workspaceId: owner.id, name: "Report client" } });
  const project = await db.project.create({
    data: {
      workspaceId: owner.id,
      clientId: client.id,
      name: "Report project",
      creationKey: randomUUID(),
      budgetCurrency: "EUR",
      budgetAmount: "2.00",
    },
  });
  const collision = await db.project.create({
    data: { workspaceId: owner.id, name: project.name, creationKey: randomUUID() },
  });
  const invoiceOnly = await db.project.create({
    data: {
      workspaceId: owner.id,
      clientId: client.id,
      name: "Invoice only",
      creationKey: randomUUID(),
    },
  });
  const scope = `/workspaces/${owner.id}/projects/${project.id}`;
  function post(
    handler: Parameters<typeof apiRequest>[0],
    suffix: string,
    body: object,
    params = {},
  ) {
    return apiRequest(handler, `${scope}${suffix}`, {
      method: "POST",
      cookie: owner.cookie,
      params: { id: owner.id, projectId: project.id, ...params },
      headers: { origin: BASE_URL, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  await db.projectRate.createMany({
    data: [
      { revision: 1, effectiveAt: new Date(at(1)), amount: "18.0000", currency: "EUR" as const },
      { revision: 2, effectiveAt: new Date(at(2)), amount: "36.0000", currency: "EUR" as const },
      { revision: 3, effectiveAt: new Date(at(100)), amount: "720.0000", currency: "JPY" as const },
    ].map((rate) => ({ ...rate, workspaceId: owner.id, projectId: project.id }) as const),
  });
  async function entry(first: number, last: number, billable = true) {
    const response = await post(createEntry, "/time-entries", {
      creationKey: randomUUID(),
      startsAt: at(first),
      endsAt: at(last),
      billable,
    });
    expect(response.status).toBe(201);
    return TimeEntryItem.parse((await response.json()).data).id;
  }
  await entry(-2, -1, false);
  await entry(0, 1);
  const mixed = await entry(1, 3);
  const extra = await entry(3, 5);
  const draftSource = await entry(5, 6);
  const yenSource = await entry(100, 110);
  await entry(86_399, 86_401, false);
  await entry(86_401, 86_402, false);

  await db.timeEntry.create({
    data: {
      workspaceId: owner.id,
      projectId: collision.id,
      creationKey: randomUUID(),
      startsAt: new Date(at(86_399)),
      endsAt: new Date(at(86_400)),
    },
  });
  async function draft(entryId: string) {
    const response = await post(createInvoice, "/invoices", {
      entryIds: [entryId],
      clientId: client.id,
    });
    expect(response.status).toBe(201);
    return InvoiceItem.parse((await response.json()).data);
  }
  const mainInvoice = await draft(mixed);
  const breakdown = mainInvoice.lines[0]?.rateBreakdown;
  expect(breakdown?.map(({ hourlyRate }) => hourlyRate)).toEqual(["18.0000", "36.0000"]);
  const secondInvoice = await draft(extra);
  await draft(draftSource);
  const yenInvoice = await draft(yenSource);
  // Set controlled finalization instants with the existing database guards enabled.
  for (const [invoice, number, time] of [
    [mainInvoice, 1, at(0)],
    [secondInvoice, 2, at(86_400)],
    [yenInvoice, 3, at(86_399)],
  ] as const) {
    await db.invoice.update({
      where: { id: invoice.id },
      data: { number, finalizedAt: new Date(time) },
    });
  }
  const onlyInvoice = await db.invoice.create({
    data: {
      workspaceId: owner.id,
      clientId: client.id,
      clientName: client.name,
      projectId: invoiceOnly.id,
      projectName: invoiceOnly.name,
      total: "9.50",
      currency: "USD",
      lines: {
        create: {
          sourceEntryId: randomUUID(),
          sourceRevision: 0,
          startsAt: new Date(at(-3600)),
          endsAt: new Date(at(0)),
          durationSeconds: 3600n,
          amount: "9.50",
          rateBreakdown: [{ hourlyRate: "9.5000", billableSeconds: 3600, amount: "9.50" }],
        },
      },
    },
  });
  await db.invoice.update({
    where: { id: onlyInvoice.id },
    data: { number: 4, finalizedAt: new Date(at(3600)) },
  });

  async function pay(invoiceId: string, amount: string, paymentDate: string) {
    const res = await post(
      recordPayment,
      `/invoices/${invoiceId}/payments`,
      {
        requestId: randomUUID(),
        amount,
        paymentDate,
      },
      { invoiceId },
    );
    expect(res.status).toBe(201);
    return InvoicePaymentItem.parse((await res.json()).data);
  }
  const firstPayment = await pay(mainInvoice.id, "0.01", at(-86400).slice(0, 10));
  await pay(mainInvoice.id, "0.01", nextDate);
  await pay(secondInvoice.id, "0.02", date);
  await pay(yenInvoice.id, "1", date);
  const reversal = await post(
    reversePayment,
    `/invoices/${mainInvoice.id}/payments/${firstPayment.id}/reversal`,
    { action: "reverse" },
    { invoiceId: mainInvoice.id, paymentId: firstPayment.id },
  );
  expect(reversal.status).toBe(200);
  const reversalDate = (await reversal.json()).data.recordedAt.slice(0, 10);
  await db.project.update({ where: { id: project.id }, data: { archivedAt: today } });

  const response = await requestReport(owner, date, date);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const report = DevelopmentCostReport.parse((await response.json()).data);
  expect(report.projects).toEqual([
    {
      projectId: invoiceOnly.id,
      projectName: "Invoice only",
      duplicateName: false,
      archived: false,
      trackedSeconds: 0,
      unratedBillableSeconds: 0,
      currencies: [
        {
          currency: "USD",
          pricedBillableSeconds: 0,
          billableAmount: "0.00",
          finalizedInvoiceTotal: "9.50",
          netPaid: "0.00",
          outstanding: "9.50",
          budget: null,
        },
      ],
    },
    {
      projectId: project.id,
      projectName: project.name,
      duplicateName: true,
      archived: true,
      trackedSeconds: 18,
      unratedBillableSeconds: 1,
      currencies: [
        {
          currency: "EUR",
          pricedBillableSeconds: 5,
          billableAmount: "0.05",
          finalizedInvoiceTotal: "0.02",
          netPaid: "0.01",
          outstanding: "0.01",
          budget: { amount: "2.00", usagePercent: "2.50" },
        },
        {
          currency: "JPY",
          pricedBillableSeconds: 10,
          billableAmount: "2",
          finalizedInvoiceTotal: "2",
          netPaid: "1",
          outstanding: "1",
          budget: null,
        },
      ],
    },
    {
      projectId: collision.id,
      projectName: project.name,
      duplicateName: true,
      archived: false,
      trackedSeconds: 1,
      unratedBillableSeconds: 0,
      currencies: [],
    },
  ]);
  const later = await requestReport(owner, date, reversalDate);
  expect(later.status).toBe(200);
  const updated = DevelopmentCostReport.parse((await later.json()).data);
  expect(
    updated.projects.find(({ projectId }) => projectId === project.id)?.currencies[0],
  ).toMatchObject({
    finalizedInvoiceTotal: "0.04",
    netPaid: "0.03",
    outstanding: "0.01",
  });
  expect(
    (
      await db.invoiceLine.findUniqueOrThrow({
        where: { workspaceId_sourceEntryId: { workspaceId: owner.id, sourceEntryId: mixed } },
      })
    ).rateBreakdown,
  ).toEqual(breakdown);
});

it("accepts 366 inclusive UTC dates and rejects longer or reversed ranges", async () => {
  const owner = await personalOwner();
  for (const [start, end] of [
    ["2024-01-01", "2024-12-31"],
    ["0001-01-01", "0001-01-01"],
    ["9999-12-31", "9999-12-31"],
  ] as const) {
    const response = await requestReport(owner, start, end);
    expect(response.status).toBe(200);
    expect((await response.json()).data.projects).toEqual([]);
  }

  for (const [start, end, code] of [
    ["2024-01-01", "2025-01-01", "range_too_long"],
    ["2025-01-02", "2025-01-01", "reversed_range"],
  ] as const) {
    const response = await requestReport(owner, start, end);
    expect(response.status).toBe(400);
    expect((await response.json()).error.details).toEqual([{ path: ["end"], code }]);
  }
});
