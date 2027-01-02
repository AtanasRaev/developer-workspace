import { randomUUID } from "node:crypto";
import {
  DevelopmentCostReport,
  InvoiceItem,
  InvoicePaymentItem,
  MAX_DEVELOPMENT_COST_REPORT_PROJECTS,
  TimeEntryItem,
} from "@devws/contracts";
import { afterAll, beforeEach, expect, it } from "vitest";
import { PATCH as transferOwnership } from "@/app/api/v1/workspaces/[id]/members/route";
import { GET as download } from "@/app/api/v1/workspaces/[id]/development-cost-report.csv/route";
import { GET as readReport } from "@/app/api/v1/workspaces/[id]/development-cost-report/route";
import { POST as recordPayment } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/payments/route";
import { POST as reversePayment } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/payments/[paymentId]/reversal/route";
import { POST as createInvoice } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import { POST as createEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { inDatabaseTimeZone } from "../setup/database-time-zone";
import { csvNames, parseCsv } from "../setup/parse-csv";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const dayMs = 86_400_000;

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

async function personalOwner(timezone = "UTC") {
  const owner = await createSignedInUser(db, "cost-owner@example.com");
  const { id } = await db.workspace.findFirstOrThrow({
    where: { ownerId: owner.userId, type: "PERSONAL" },
  });
  if (timezone !== "UTC")
    await db.userPreferences.update({ where: { userId: owner.userId }, data: { timezone } });
  return { cookie: owner.cookie, userId: owner.userId, id };
}

function reportQuery(start: string, end: string, dates?: string, projectId?: string) {
  const query = new URLSearchParams({ start, end });
  if (dates) query.set("dates", dates);
  if (projectId) query.set("projectId", projectId);
  return query;
}

function requestReport(
  owner: Awaited<ReturnType<typeof personalOwner>>,
  start: string,
  end: string,
  dates?: string,
  projectId?: string,
) {
  return apiRequest(
    readReport,
    `/workspaces/${owner.id}/development-cost-report?${reportQuery(start, end, dates, projectId)}`,
    {
      cookie: owner.cookie,
      params: { id: owner.id },
    },
  );
}

function requestCsv(
  owner: { id: string; cookie: string },
  start: string,
  end = start,
  dates?: string,
  projectId?: string,
) {
  return apiRequest(
    download,
    `/workspaces/${owner.id}/development-cost-report.csv?${reportQuery(start, end, dates, projectId)}`,
    { cookie: owner.cookie, params: { id: owner.id } },
  );
}

async function checkCsv(
  owner: { id: string; cookie: string },
  report: DevelopmentCostReport,
  projectId?: string,
) {
  const { start, end, timeZone, timeZoneFallback } = report;
  const response = await requestCsv(owner, start, end, timeZone ? "local" : undefined, projectId);
  expect(response.headers.get("content-disposition")).toBe(
    `attachment; filename="development-cost-report-${start}-to-${end}${timeZone ? "-local" : ""}.csv"`,
  );
  expect(response.headers.get("x-time-zone")).toBe(timeZone ?? "UTC");
  expect(response.headers.get("x-time-zone-fallback")).toBe(String(timeZoneFallback ?? false));
  expect(response.headers.get("x-range-start")).toBe(start);
  expect(response.headers.get("x-range-end")).toBe(end);
  const [header, ...rows] = await parseCsv(response);
  expect(header).toEqual([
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
  let index = 0;
  for (const p of report.projects) {
    const name = csvNames.includes(p.projectName) ? "'" + p.projectName : p.projectName;
    if (!p.currencies.length) {
      expect(rows[index++]).toEqual([
        name,
        p.projectId,
        "",
        String(p.trackedSeconds),
        "0",
        String(p.unratedBillableSeconds),
        "",
        "",
        "",
        "",
        "",
        "",
      ]);
    }
    for (const [i, c] of p.currencies.entries()) {
      expect(rows[index++]).toEqual([
        name,
        p.projectId,
        c.currency,
        i ? "" : String(p.trackedSeconds),
        String(c.pricedBillableSeconds),
        i ? "" : String(p.unratedBillableSeconds),
        c.billableAmount,
        c.finalizedInvoiceTotal,
        c.netPaid,
        c.outstanding,
        c.budget?.amount ?? "",
        c.budget?.usagePercent ?? "",
      ]);
    }
  }
  expect(rows).toHaveLength(index);
}

it("protects CSV names and returns only the header outside the selected dates", async () => {
  const owner = await personalOwner("Invalid/Zone");
  const workspaceId = owner.id;
  for (const [i, name] of csvNames.entries()) {
    const { id: projectId } = await db.project.create({
      data: { name, workspaceId, creationKey: randomUUID() },
    });
    await db.timeEntry.create({
      data: {
        workspaceId,
        projectId,
        creationKey: randomUUID(),
        startsAt: new Date(Date.UTC(2025, 0, 1, i)),
        endsAt: new Date(Date.UTC(2025, 0, 1, i, 1)),
      },
    });
  }
  const report = await localReport(owner, "2025-01-01", "2025-01-02");
  expect(report.projects).toHaveLength(csvNames.length);
  await checkCsv(owner, report);
  await checkCsv(owner, await localReport(owner, "2025-01-03"));
  expect((await requestCsv(owner, "2025-01-01", "2025-01-02", "unknown")).status).toBe(400);
});

async function localReport(
  owner: Awaited<ReturnType<typeof personalOwner>>,
  start: string,
  end = start,
) {
  const res = await requestReport(owner, start, end, "local");
  expect(res.status).toBe(200);
  return DevelopmentCostReport.parse((await res.json()).data);
}

async function checkProject(
  owner: Awaited<ReturnType<typeof personalOwner>>,
  report: DevelopmentCostReport,
  projectId: string,
) {
  const { start, end, timeZone } = report;
  const response = await requestReport(
    owner,
    start,
    end,
    timeZone ? "local" : undefined,
    projectId,
  );
  expect(response.status).toBe(200);
  const selected = DevelopmentCostReport.parse((await response.json()).data);
  const projects = report.projects.filter((p) => p.projectId === projectId);
  expect(selected).toEqual({
    ...report,
    projects: projects.map((p) => ({ ...p, projectLabel: p.projectName, duplicateName: false })),
  });
  await checkCsv(owner, selected, projectId);
  return selected;
}

it("selects by ID for identical names and returns no rows for foreign or unknown IDs", async () => {
  const owner = await personalOwner();
  const team = await createTeamWorkspace(db, owner.userId);
  for (const workspaceId of [owner.id, owner.id, team]) {
    const { id: projectId } = await db.project.create({
      data: { workspaceId, name: "Same", creationKey: randomUUID() },
    });
    await db.timeEntry.create({
      data: {
        workspaceId,
        projectId,
        creationKey: randomUUID(),
        startsAt: new Date("2025-01-01T00:00:00Z"),
        endsAt: new Date("2025-01-01T01:00:00Z"),
      },
    });
  }
  const report = await localReport(owner, "2025-01-01");
  expect(report.projects).toHaveLength(2);
  for (const { projectId, duplicateName } of report.projects) {
    expect(duplicateName).toBe(true);
    const selected = await checkProject(owner, report, projectId);
    expect(selected.projects[0]).toMatchObject({ projectLabel: "Same", duplicateName: false });
  }
  const foreign = await db.project.findFirstOrThrow({ where: { workspaceId: team } });
  await checkProject(owner, report, foreign.id);
  await checkProject(owner, report, randomUUID());
});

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
      name: "Blue  Sky",
      color: "mint",
      icon: "orbit",
      creationKey: randomUUID(),
      budgetCurrency: "EUR",
      budgetAmount: "2.00",
    },
  });
  const collision = await db.project.create({
    data: { workspaceId: owner.id, name: "Blue Sky", creationKey: randomUUID() },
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
    data: { number: 4, finalizedAt: new Date(at(17999)) },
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

  const read = async () => {
    const response = await requestReport(owner, date, date);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return DevelopmentCostReport.parse((await response.json()).data);
  };
  const report = await inDatabaseTimeZone("UTC", read);
  expect(await inDatabaseTimeZone("America/Los_Angeles", read)).toEqual(report);
  expect(report.projects).toEqual(
    expect.arrayContaining([
      {
        projectId: invoiceOnly.id,
        projectName: "Invoice only",
        projectColor: null,
        projectIcon: null,
        projectLabel: "Invoice only",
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
        projectColor: "mint",
        projectIcon: "orbit",
        projectLabel: `Blue Sky (${project.id.slice(-8)})`,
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
        projectName: collision.name,
        projectColor: null,
        projectIcon: null,
        projectLabel: `Blue Sky (${collision.id.slice(-8)})`,
        duplicateName: true,
        archived: false,
        trackedSeconds: 1,
        unratedBillableSeconds: 0,
        currencies: [],
      },
    ]),
  );
  expect(report.projects).toHaveLength(3);
  await checkCsv(owner, report);
  for (const { projectId } of report.projects) await checkProject(owner, report, projectId);
  const later = await requestReport(owner, date, reversalDate);
  expect(later.status).toBe(200);
  const updated = DevelopmentCostReport.parse((await later.json()).data);
  await checkProject(owner, updated, project.id);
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

  const original = await (await requestReport(owner, date, date)).text();
  await db.userPreferences.update({
    where: { userId: owner.userId },
    data: { timezone: "America/Bogota" },
  });
  expect(await (await requestReport(owner, date, date)).text()).toBe(original);
  expect(Object.keys(JSON.parse(original).data)).toEqual(["start", "end", "projects"]);

  // Local midnight is 05:00 UTC. The invoice-only project was finalized one second earlier.
  const previous = at(-86400).slice(0, 10);
  const balance = async () => {
    const local = await localReport(owner, previous);
    expect(local.projects.find((p) => p.projectId === invoiceOnly.id)?.currencies[0]).toMatchObject(
      { finalizedInvoiceTotal: "9.50" },
    );
    return local.projects.find((p) => p.projectId === project.id)?.currencies[0];
  };
  // Move only the test clock value on the reversal. The payment date is the last local date.
  for (const [second, netPaid] of [
    [18001, "0.01"],
    [18000, "0.01"],
    [17999, "0.00"],
  ] as const) {
    await db.invoicePaymentReversal.update({
      where: {
        workspaceId_invoiceId_paymentId: {
          workspaceId: owner.id,
          invoiceId: mainInvoice.id,
          paymentId: firstPayment.id,
        },
      },
      data: { recordedAt: new Date(at(second)) },
    });
    expect(await balance()).toMatchObject({ finalizedInvoiceTotal: "0.02", netPaid });
  }
  const local = await localReport(owner, previous, date);
  for (const { projectId } of local.projects) await checkProject(owner, local, projectId);
  const next = await localReport(owner, date);
  expect(next.projects.some((p) => p.projectId === invoiceOnly.id)).toBe(false);
  await checkProject(owner, next, invoiceOnly.id);
});

it("accepts 366 inclusive UTC dates and rejects longer or reversed ranges", async () => {
  const owner = await personalOwner();
  expect((await requestReport(owner, "2024-01-01", "2024-01-01", "unknown")).status).toBe(400);
  for (const [start, end] of [
    ["2024-01-01", "2024-12-31"],
    ["0001-01-01", "0001-01-01"],
    ["9999-12-31", "9999-12-31"],
  ] as const) {
    const response = await requestReport(owner, start, end);
    expect(response.status).toBe(200);
    expect((await response.json()).data.projects).toEqual([]);
    expect((await localReport(owner, start, end)).projects).toEqual([]);
  }

  for (const [start, end, code] of [
    ["2024-01-01", "2025-01-01", "range_too_long"],
    ["2025-01-02", "2025-01-01", "reversed_range"],
  ] as const) {
    const response = await requestReport(owner, start, end);
    expect(response.status).toBe(400);
    expect((await response.json()).error.details).toEqual([{ path: ["end"], code }]);
    const local = await requestReport(owner, start, end, "local");
    expect(local.status).toBe(400);
    expect((await local.json()).error.details).toEqual([{ path: ["end"], code }]);
  }
});

it("keeps all currencies at the project limit and rejects an over-limit range within five seconds", async () => {
  const owner = await personalOwner();
  const cap = MAX_DEVELOPMENT_COST_REPORT_PROJECTS;
  const insert = (first: number, last: number) => Prisma.sql`
    WITH projects AS (
      INSERT INTO "Project" (id, "workspaceId", name, "creationKey", "updatedAt")
      SELECT gen_random_uuid(), ${owner.id}::uuid, 'Project ' || n, gen_random_uuid(), now()
      FROM generate_series(${first}::integer, ${last}::integer) n
      RETURNING id, name
    ), entries AS (
      SELECT id AS project_id, name = 'Project 1' AS priced,
             CASE WHEN n <= ${cap} THEN TIMESTAMPTZ '2025-01-02T00:00:00Z'
                  ELSE TIMESTAMPTZ '2025-01-01T00:00:00Z' END
               + n * INTERVAL '2 seconds' AS starts_at
      FROM projects CROSS JOIN LATERAL (SELECT substring(name FROM 9)::integer AS n) number
    ), saved AS (
      INSERT INTO "TimeEntry"
        (id, "workspaceId", "projectId", "creationKey", "startsAt", "endsAt", billable, "updatedAt")
      SELECT gen_random_uuid(), ${owner.id}::uuid, project_id, gen_random_uuid(), starts_at,
             starts_at + INTERVAL '2 seconds', NULL, now()
      FROM entries
      RETURNING id, "projectId", "startsAt", "endsAt"
    )
    SELECT saved.id AS "entryId", saved."projectId", saved."startsAt", saved."endsAt" FROM saved
    JOIN entries ON entries.project_id = saved."projectId" WHERE entries.priced
  `;
  // After a reset, PostgreSQL can plan a table scan for each of the 10,001
  // constraint checks. Prefer index lookups only while loading the fixture.
  const [seed] = await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
      // Check coverage after each batch. Otherwise COMMIT must check all
      // 10,001 entries within the time limit for one query.
      await tx.$executeRaw`SET CONSTRAINTS "TimeEntry_price_coverage_guard" IMMEDIATE`;
      type Seed = { projectId: string; entryId: string; startsAt: Date; endsAt: Date };
      const seeds: Seed[] = [];
      for (let first = 1; first <= 10_001; first += 1_000) {
        const batch = insert(first, Math.min(first + 999, 10_001));
        seeds.push(...(await tx.$queryRaw<Seed[]>(batch)));
      }
      return seeds;
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
  const { entryId, projectId, startsAt, endsAt } = seed!;
  const middle = new Date(startsAt.getTime() + 1_000);
  await db.timeEntry.update({
    where: { id: entryId },
    data: {
      billable: true,
      priceSegments: {
        create: [
          { startsAt, endsAt: middle, rateAmount: "36.0000", currency: "EUR", rateRevision: 1 },
          { startsAt: middle, endsAt, rateAmount: "36.0000", currency: "USD", rateRevision: 2 },
        ],
      },
    },
  });

  const started = performance.now();
  const tooMany = await requestReport(owner, "2025-01-01", "2025-01-02");
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(tooMany.status).toBe(400);
  expect((await tooMany.json()).error).toMatchObject({
    code: "DEVELOPMENT_COST_REPORT_LIMIT",
    message: "Choose a shorter date range. The report limit is 500 projects.",
  });

  const atLimit = await requestReport(owner, "2025-01-02", "2025-01-02");
  expect(atLimit.status).toBe(200);
  const report = DevelopmentCostReport.parse((await atLimit.json()).data);
  expect(report.projects).toHaveLength(cap);
  await checkCsv(owner, report);
  await checkProject(owner, { ...report, start: "2025-01-01" }, projectId);
  const priced = report.projects.find((project) => project.projectId === projectId);
  expect(priced?.currencies.map(({ currency }) => currency)).toEqual(["EUR", "USD"]);
  const date = "2025-01-02";
  expect((await localReport(owner, date)).projects).toHaveLength(cap);
  const extra = await db.timeEntry.findFirstOrThrow({
    where: { workspaceId: owner.id, endsAt: { lt: new Date(date) } },
  });
  await db.timeEntry.update({ where: { id: extra.id }, data: { endsAt: new Date(date) } });
  expect((await localReport(owner, date)).projects).toHaveLength(cap);
  await db.timeEntry.update({
    where: { id: extra.id },
    data: { endsAt: new Date(date + "T00:00:01Z") },
  });
  for (const mode of ["local", undefined]) {
    const csv = await requestCsv(owner, mode ? date : "2025-01-01", date, mode);
    expect(csv.status).toBe(400);
    expect(csv.headers.has("content-disposition")).toBe(false);
    expect((await csv.json()).error.code).toBe("DEVELOPMENT_COST_REPORT_LIMIT");
  }
  const over = await requestReport(owner, date, date, "local");
  expect(over.status).toBe(400);
  expect((await over.json()).error.code).toBe("DEVELOPMENT_COST_REPORT_LIMIT");
});

it("counts a saved price segment longer than 2^31 seconds", async () => {
  const owner = await personalOwner();
  const seconds = 2 ** 31 + 1;
  const startsAt = new Date("1950-01-01T00:00:00Z");
  const endsAt = new Date(startsAt.getTime() + seconds * 1000);
  const project = await db.project.create({
    data: { workspaceId: owner.id, name: "Long entry", creationKey: randomUUID() },
  });
  await db.timeEntry.create({
    data: {
      workspaceId: owner.id,
      projectId: project.id,
      creationKey: randomUUID(),
      billable: true,
      startsAt,
      endsAt,
      priceSegments: {
        create: { startsAt, endsAt, rateAmount: "3.6000", currency: "EUR", rateRevision: 1 },
      },
    },
  });

  const response = await requestReport(owner, "1950-01-01", "1950-01-01");
  expect(response.status).toBe(200);
  const report = DevelopmentCostReport.parse((await response.json()).data);
  expect(report.projects[0]).toMatchObject({
    trackedSeconds: seconds,
    unratedBillableSeconds: 0,
    currencies: [{ currency: "EUR", pricedBillableSeconds: seconds, billableAmount: "2147483.65" }],
  });
});

it.each([
  ["America/New_York", "2024-03-10", "05:00", 23],
  ["America/New_York", "2024-11-03", "04:00", 25],
  ["America/Sao_Paulo", "2018-11-04", "03:00", 23], // First local instant is 01:00.
] as const)("clips a spanning price on %s %s", async (timezone, date, start, hours) => {
  const owner = await personalOwner(timezone);
  const workspaceId = owner.id;
  const { id: projectId } = await db.project.create({
    data: { workspaceId, name: "Day", creationKey: randomUUID() },
  });
  const first = Date.parse(`${date}T${start}:00Z`);
  const seconds = hours * 3600;
  const startsAt = new Date(first - 1000);
  const endsAt = new Date(first + (seconds + 1) * 1000);
  await db.timeEntry.create({
    data: {
      workspaceId,
      projectId,
      creationKey: randomUUID(),
      startsAt,
      endsAt,
      billable: true,
      priceSegments: {
        create: { startsAt, endsAt, rateAmount: "1.0000", currency: "USD", rateRevision: 1 },
      },
    },
  });
  const report = await inDatabaseTimeZone("America/Los_Angeles", () => localReport(owner, date));
  expect(report).toMatchObject({
    start: date,
    end: date,
    timeZone: timezone,
    timeZoneFallback: false,
    projects: [
      {
        trackedSeconds: seconds,
        unratedBillableSeconds: 0,
        currencies: [{ pricedBillableSeconds: seconds, billableAmount: `${hours}.00` }],
      },
    ],
  });
});

it("assigns each second once across adjoining Tokyo days and rounds only the displayed totals", async () => {
  const owner = await personalOwner("Asia/Tokyo");
  const workspaceId = owner.id;
  const { id: projectId } = await db.project.create({
    data: { workspaceId, name: "Two days", creationKey: randomUUID() },
  });
  const midnight = Date.parse("2025-01-01T15:00:00Z");
  const at = (seconds: number) => new Date(midnight + 1000 * seconds);
  await db.timeEntry.create({
    data: {
      workspaceId,
      projectId,
      creationKey: randomUUID(),
      startsAt: at(-2),
      endsAt: at(2),
      billable: true,
      priceSegments: {
        create: [
          {
            startsAt: at(-2),
            endsAt: at(-1),
            rateAmount: "18.0000",
            currency: "EUR",
            rateRevision: 1,
          },
          {
            startsAt: at(-1),
            endsAt: at(0),
            rateAmount: "18.0000",
            currency: "EUR",
            rateRevision: 2,
          },
          {
            startsAt: at(0),
            endsAt: at(2),
            rateAmount: "36.0000",
            currency: "EUR",
            rateRevision: 3,
          },
        ],
      },
    },
  });
  await checkCsv(owner, await localReport(owner, "2025-01-02"));
  const left = (await localReport(owner, "2025-01-01")).projects[0]!;
  const right = (await localReport(owner, "2025-01-02")).projects[0]!;
  const both = (await localReport(owner, "2025-01-01", "2025-01-02")).projects[0]!;
  expect(left.currencies).toMatchObject([{ pricedBillableSeconds: 2, billableAmount: "0.01" }]);
  expect(right.currencies).toMatchObject([{ pricedBillableSeconds: 2, billableAmount: "0.02" }]);
  expect(left.trackedSeconds + right.trackedSeconds).toBe(both.trackedSeconds);
  expect(both).toMatchObject({
    trackedSeconds: 4,
    currencies: [{ pricedBillableSeconds: 4, billableAmount: "0.03" }],
  });
});

it("uses UTC for an unknown zone and excludes work across a skipped date", async () => {
  const owner = await personalOwner("Unknown/Zone");
  const workspaceId = owner.id;
  const { id: projectId } = await db.project.create({
    data: { workspaceId, name: "Date line", creationKey: randomUUID() },
  });
  await db.timeEntry.create({
    data: {
      workspaceId,
      projectId,
      creationKey: randomUUID(),
      startsAt: new Date("2011-12-30T09:00:00Z"),
      endsAt: new Date("2011-12-30T11:00:00Z"),
    },
  });
  expect(await localReport(owner, "2011-12-30")).toMatchObject({
    timeZone: "UTC",
    timeZoneFallback: true,
    projects: [{ trackedSeconds: 7200 }],
  });
  await db.userPreferences.update({
    where: { userId: owner.userId },
    data: { timezone: "Pacific/Apia" },
  });
  expect(await localReport(owner, "2011-12-30")).toMatchObject({
    timeZone: "Pacific/Apia",
    timeZoneFallback: false,
    projects: [],
  });
});

it("checks the current Team Owner and uses the new Owner's zone after transfer", async () => {
  const first = await personalOwner("Asia/Tokyo");
  const second = await createSignedInUser(db, "new-owner@example.com");
  const outsider = await createSignedInUser(db, "outside@example.com");
  const id = await createTeamWorkspace(db, first.userId, [
    { userId: second.userId, role: "MEMBER" },
  ]);
  const { id: projectId } = await db.project.create({
    data: { workspaceId: id, name: "Team", creationKey: randomUUID() },
  });
  await db.timeEntry.create({
    data: {
      workspaceId: id,
      projectId,
      creationKey: randomUUID(),
      startsAt: new Date("2025-01-01T15:00:00Z"),
      endsAt: new Date("2025-01-01T16:00:00Z"),
    },
  });
  const date = "2025-01-02";
  const member = { ...second, id };
  const owner = { ...first, id };
  expect((await requestReport({ ...outsider, id }, date, date, "local")).status).toBe(404);
  expect((await requestReport(member, date, date, "local")).status).toBe(403);
  expect((await requestCsv({ ...outsider, id }, date)).status).toBe(404);
  expect((await requestCsv(member, date)).status).toBe(403);
  await checkCsv(owner, await localReport(owner, date));
  expect(await localReport(owner, date)).toMatchObject({
    timeZone: "Asia/Tokyo",
    projects: [{ projectId, trackedSeconds: 3600 }],
  });
  const target = await db.workspaceMember.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId: id, userId: second.userId } },
    select: { userId: true, membershipVersion: true },
  });
  const transfer = await apiRequest(transferOwnership, `/workspaces/${id}/members`, {
    method: "PATCH",
    cookie: first.cookie,
    params: { id },
    headers: { origin: BASE_URL, "content-type": "application/json" },
    body: JSON.stringify(target),
  });
  expect(transfer.status).toBe(200);
  expect((await requestReport(owner, date, date, "local")).status).toBe(403);
  expect((await requestCsv(owner, date)).status).toBe(403);
  await checkCsv(member, await localReport(member, date));
  expect(await localReport(member, date)).toMatchObject({ timeZone: "UTC", projects: [] });
  expect(await localReport(member, "2025-01-01")).toMatchObject({
    projects: [{ projectId, trackedSeconds: 3600 }],
  });
});
