import { randomUUID } from "node:crypto";
import type { WorkspaceInvoices, SearchWorkspaceInvoicesInput } from "@devws/contracts";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST as download } from "@/app/api/v1/workspaces/[id]/invoices/search.csv/route";
import { GET, POST } from "@/app/api/v1/workspaces/[id]/invoices/search/route";
import { PATCH as transfer } from "@/app/api/v1/workspaces/[id]/members/route";
import { GET as list } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import { GET as detail } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/route";
import { POST as issue } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { getDb } from "@/lib/db";
import * as clock from "@/modules/invoices/clock";
import { API_BASE_URL, apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { captureLogs } from "../setup/logs";
import { csvNames, parseCsv } from "../setup/parse-csv";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(() => db.$disconnect());
const headers = { origin: BASE_URL, "content-type": "application/json" };
type Query = SearchWorkspaceInvoicesInput;
const day = { from: "2025-01-03", to: "2025-01-03" };
const jan = (n: number) => new Date(Date.UTC(2025, 0, n));
const ids = (result: WorkspaceInvoices) => result.items.map((row) => row.id);
const zone = (userId: string, timezone: string) =>
  db.userPreferences.update({ where: { userId }, data: { timezone } });

async function fixture() {
  const owner = await createSignedInUser(db, "owner@example.com");
  const { id } = await db.workspace.findFirstOrThrow({ where: { ownerId: owner.userId } });
  return { owner, id, ...reader(id, owner.cookie) };
}
function reader(id: string, cookie: string) {
  const path = `/workspaces/${id}/invoices/search`;
  const request =
    (handler: typeof POST, url: string) =>
    (query: object = {}, requestHeaders: Record<string, string> = headers) =>
      apiRequest(
        (request, context) => {
          expect(request.url).toBe(API_BASE_URL + url);
          return handler(request, context);
        },
        url,
        {
          method: "POST",
          params: { id },
          cookie,
          headers: requestHeaders,
          body: JSON.stringify(query),
        },
      );
  const read = request(POST, path);
  const csv = request(download, path + ".csv");
  const search = async (query: Query = {}): Promise<WorkspaceInvoices> => {
    const response = await read(query);
    const body = await response.json();
    expect(response.status, JSON.stringify(body.error)).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return body.data;
  };
  return { path, read, search, csv };
}
async function checkCsv(response: Response, result: WorkspaceInvoices) {
  expect(response.headers.get("content-disposition")).toBe('attachment; filename="invoices.csv"');
  expect(response.headers.get("x-time-zone")).toBe(result.timeZone);
  expect(response.headers.get("x-time-zone-fallback")).toBe(String(result.timeZoneFallback));
  expect(response.headers.get("x-range-start")).toBe(result.from);
  expect(response.headers.get("x-range-end")).toBe(result.to);
  const name = (value: string) => (csvNames.includes(value) ? "'" + value : value);
  const [header, ...rows] = await parseCsv(response);
  expect(header).toEqual([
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
  expect(rows).toEqual(
    result.items.map((item) => [
      item.number ?? "",
      item.payments?.status ?? "draft",
      String(item.payments?.overdue ?? false),
      name(item.clientName),
      name(item.projectName),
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
}

async function project(workspaceId: string, name = "Atlas", clientName = "Büro %_\\") {
  const { id: clientId } = await db.client.create({ data: { workspaceId, name: clientName } });
  const { id: projectId } = await db.project.create({
    data: { workspaceId, clientId, name, creationKey: randomUUID() },
  });
  return { workspaceId, clientId, projectId, projectName: name, clientName };
}
type Project = Awaited<ReturnType<typeof project>>;
async function invoice(
  p: Project,
  number: number | null,
  dueDate: Date | null = null,
  currency: "EUR" | "JPY" = "EUR",
  instant = jan(3),
  total = 100,
) {
  const amount = currency === "JPY" ? String(total) : total.toFixed(2);
  const row = await db.invoice.create({
    data: {
      ...p,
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

it("combines each filter and each pair, uses saved names and computes separate all-time balances", async () => {
  const { id, owner, search, csv } = await fixture();
  const a = await project(id);
  const b = await project(id, "Other", "Desk");
  const draft = await invoice(a, null, jan(2));
  const partial = await invoice(a, 12, jan(5), "EUR", jan(3), 100.07);
  await pay(id, partial, "20.06");
  const paid = await invoice(b, 13, jan(5), "JPY");
  await pay(id, paid, "100");
  const unpaid = await invoice(b, 14, null, "JPY", jan(4));
  const reversed = await invoice(a, 15, jan(5), "JPY", jan(4));
  const { id: paymentId } = await pay(id, reversed, "100");
  await db.invoicePaymentReversal.create({
    data: { workspaceId: id, invoiceId: reversed, paymentId },
  });
  const zero = await invoice(b, 16, jan(5), "EUR", jan(4), 0);
  const extra = await invoice(b, null, null, "JPY", jan(4));
  await db.client.update({ where: { id: a.clientId }, data: { name: "Renamed" } });
  await db.project.update({
    where: { id: a.projectId },
    data: { name: "Renamed", clientId: b.clientId, archivedAt: new Date() },
  });
  const rows = [
    { id: draft, p: a, currency: "EUR", state: "draft", late: false, inDay: true, cents: 10000 },
    {
      id: partial,
      p: a,
      currency: "EUR",
      state: "partially_paid",
      late: true,
      inDay: true,
      cents: 8001,
    },
    { id: paid, p: b, currency: "JPY", state: "paid", late: false, inDay: true, cents: 0 },
    { id: unpaid, p: b, currency: "JPY", state: "unpaid", late: false, inDay: false, cents: 10000 },
    {
      id: reversed,
      p: a,
      currency: "JPY",
      state: "unpaid",
      late: true,
      inDay: false,
      cents: 10000,
    },
    { id: zero, p: b, currency: "EUR", state: "paid", late: false, inDay: false, cents: 0 },
    { id: extra, p: b, currency: "JPY", state: "draft", late: false, inDay: false, cents: 10000 },
  ];
  const filters: Query[] = [
    { clientId: a.clientId },
    { projectId: b.projectId },
    { currency: "EUR" },
    { currency: "JPY" },
    { state: "draft" },
    { state: "partially_paid" },
    { state: "paid" },
    { state: "unpaid" },
    { overdue: true },
    day,
    { text: "AtLas" },
  ];
  for (const [index, first] of [{}, ...filters].entries()) {
    for (const second of [{}, ...filters.slice(index)]) {
      if (Object.keys(first).some((k) => k in second)) continue;
      const q: Query = { ...first, ...second };
      const result = await search(q);
      const scope = rows.filter(
        (r) =>
          (!q.clientId || r.p.clientId === q.clientId) &&
          (!q.projectId || r.p.projectId === q.projectId) &&
          (!q.currency || r.currency === q.currency),
      );
      const matches = scope.filter(
        (r) =>
          (!q.state || r.state === q.state) &&
          (!q.overdue || r.late) &&
          (!q.from || r.inDay) &&
          (!q.text || r.p === a),
      );
      expect(ids(result).sort(), JSON.stringify(q)).toEqual(matches.map((r) => r.id).sort());
      expect(result.allTimeTotals, JSON.stringify(q)).toEqual(
        [...new Set(scope.map((r) => r.currency))].sort().map((currency) => {
          const sum = (subset: typeof rows) => ({
            count: subset.length,
            amount: (subset.reduce((n, r) => n + r.cents, 0) / 100).toFixed(
              currency === "JPY" ? 0 : 2,
            ),
          });
          const group = scope.filter((r) => r.currency === currency);
          return {
            currency,
            outstanding: sum(group.filter((r) => r.state !== "draft" && r.cents > 0)),
            overdue: sum(group.filter((r) => r.late)),
            drafts: sum(group.filter((r) => r.state === "draft")),
          };
        }),
      );
    }
  }
  for (const q of [
    {},
    ...filters,
    { sort: "due", text: "büro" },
    { state: "draft", overdue: true },
  ] as const) {
    await checkCsv(await csv(q), await search(q));
  }
  const all = await search();
  expect(all).toMatchObject({ from: null, to: null, timeZone: "UTC", timeZoneFallback: false });
  for (const { projectId } of [a, b]) {
    const response = await apiRequest(list, `/workspaces/${id}/projects/${projectId}/invoices`, {
      params: { id, projectId },
      cookie: owner.cookie,
    });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(
      all.items
        .filter((row) => row.projectId === projectId)
        .sort((a, b) => b.id.localeCompare(a.id)),
    );
  }
  for (const r of rows) {
    const { projectId } = r.p;
    const path = `/workspaces/${id}/projects/${projectId}/invoices/${r.id}`;
    const response = await apiRequest(detail, path, {
      cookie: owner.cookie,
      params: { id, projectId, invoiceId: r.id },
    });
    expect(response.status).toBe(200);
    const item = (await response.json()).data;
    delete item.lines;
    if (item.payments) delete item.payments.history;
    expect(all.items.find((x) => x.id === r.id)).toEqual(item);
  }
  for (const text of ["büro", "BÜRO", "  ATLAS ", "%_", "_\\", "%_\\"]) {
    expect(ids(await search({ text })).sort()).toEqual([draft, partial, reversed].sort());
  }
  for (const text of ["Renamed", "in", "D%", "D_", "\\z", "🦊".repeat(100)]) {
    expect(await search({ text })).toMatchObject({ items: [], allTimeTotals: all.allTimeTotals });
  }
  for (const text of ["12", "INV-12", "inv-12"])
    expect(ids(await search({ text }))).toEqual([partial]);
});

it("pages tied dates and null due dates, binds every filter and keeps the project cursor", async () => {
  const { id, owner, search, read } = await fixture();
  const p = await project(id);
  const keys: string[] = [];
  for (let i = 0; i < 53; i++) keys.push(await invoice(p, i + 1, i < 27 ? jan(5) : null));
  const ordered = [...keys].sort().reverse();
  const first = await search();
  expect(ids(first)).toEqual(ordered.slice(0, 50));
  const next = await search({ cursor: first.nextCursor! });
  expect(ids(next)).toEqual(ordered.slice(50));
  expect(next.nextCursor).toBeNull();
  expect(next).not.toHaveProperty("allTimeTotals");
  const sorted = [...keys.slice(0, 27).sort(), ...keys.slice(27).sort()];
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await search({ sort: "due", limit: 9, cursor });
    expect(page.items.length).toBeLessThanOrEqual(9);
    if (cursor) expect(page).not.toHaveProperty("allTimeTotals");
    seen.push(...ids(page));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(seen).toEqual(sorted);
  const { projectId, clientId } = p;
  for (const change of [
    { ...day },
    { state: "unpaid" },
    { overdue: true },
    { clientId },
    { projectId },
    { currency: "EUR" },
    { text: "Atlas" },
    { sort: "due" },
    { limit: 4 },
  ]) {
    expect((await read({ ...change, cursor: first.nextCursor })).status).toBe(400);
  }
  const forged = JSON.parse(Buffer.from(first.nextCursor!, "base64url").toString());
  forged[1] = randomUUID();
  expect(
    (await read({ cursor: Buffer.from(JSON.stringify(forged)).toString("base64url") })).status,
  ).toBe(400);
  const team = await createTeamWorkspace(db, owner.userId);
  expect((await reader(team, owner.cookie).read({ cursor: first.nextCursor })).status).toBe(400);
  await zone(owner.userId, "Asia/Tokyo");
  expect((await read({ cursor: first.nextCursor })).status).toBe(400);
  const path = `/workspaces/${id}/projects/${projectId}/invoices`;
  const projectPage = async (after = "") => {
    const response = await apiRequest(list, path + after, {
      params: { id, projectId },
      cookie: owner.cookie,
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  const items = [...first.items, ...next.items];
  const expected = ordered.map((key) => items.find((row) => row.id === key));
  for (const i of [0, 20, 40]) {
    const page = await projectPage(i ? `?after=${ordered[i - 1]}` : "");
    expect(page.data).toEqual(expected.slice(i, i + 20));
    expect(page.pagination.nextCursor).toBe(ordered[i + 20] ? ordered[i + 19] : null);
  }
});

it("uses the last sort key across a new invoice, payment and finalization", async () => {
  const { id, search } = await fixture();
  const p = await project(id);
  const tail = await invoice(p, 1, null, "EUR", jan(2));
  const middle = await invoice(p, null, null, "EUR", jan(3));
  const head = await invoice(p, 2, null, "EUR", jan(4));
  const first = await search({ limit: 1 });
  expect(ids(first)).toEqual([head]);
  await invoice(p, null, null, "EUR", jan(6));
  await pay(id, tail, "10.03");
  await finalize(middle, 3, jan(5));
  const page = await search({ limit: 1, cursor: first.nextCursor! });
  expect(ids(page)).toEqual([tail]);
  expect(page.items[0]?.payments).toEqual({
    netPaid: "10.03",
    outstanding: "89.97",
    status: "partially_paid",
    overdue: false,
  });
  expect(page.nextCursor).toBeNull();
});

it.each([
  ["Pacific/Kiritimati", "2025-01-02T10:00:00Z"],
  ["Pacific/Pago_Pago", "2025-01-03T11:00:00Z"],
])("uses both boundaries and the local overdue day in %s", async (timeZone, midnight) => {
  const { owner, search, id } = await fixture();
  const p = await project(id);
  await zone(owner.userId, timeZone);
  const now = new Date(midnight);
  const original = clock.invoiceClock;
  vi.spyOn(clock, "invoiceClock").mockImplementation(async (...args) => ({
    ...(await original(...args)),
    now,
  }));
  const yesterday = await invoice(p, 1, jan(2), "EUR", jan(1));
  const today = await invoice(p, 2, jan(3), "EUR", jan(1));
  const tomorrow = await invoice(p, 3, jan(4), "EUR", jan(1));
  const noDate = await invoice(p, 4, null, "EUR", jan(1));
  const draft = await invoice(p, null, jan(2), "EUR", new Date(+now + 86400000 - 1));
  const start = await invoice(p, 5, null, "EUR", now);
  await invoice(p, null, null, "EUR", new Date(+now - 1));
  await invoice(p, 6, null, "EUR", new Date(+now + 86400000));
  const result = await search(day);
  expect(result).toMatchObject({ ...day, timeZone, timeZoneFallback: false });
  expect(ids(result)).toEqual([draft, start]);
  const all = await search({ sort: "due" });
  expect(ids(all).slice(0, 4)).toEqual([...[draft, yesterday].sort(), today, tomorrow]);
  expect(ids(all)).toContain(noDate);
  expect(ids(await search({ overdue: true }))).toEqual([yesterday]);
  expect(result.allTimeTotals?.[0]?.overdue).toEqual({ count: 1, amount: "100.00" });
  await db.userPreferences.delete({ where: { userId: owner.userId } });
  expect(await search()).toMatchObject({ timeZone: "UTC", timeZoneFallback: false });
  expect(await db.userPreferences.count({ where: { userId: owner.userId } })).toBe(0);
  await db.userPreferences.create({ data: { userId: owner.userId, timezone: "Invalid/Zone" } });
  expect(await search()).toMatchObject({ timeZone: "UTC", timeZoneFallback: true });
});

it("protects the saved client and project names in invoice CSV and reads one snapshot", async () => {
  const { id, owner, csv, search } = await fixture();
  await zone(owner.userId, "Asia/Tokyo");
  for (const name of csvNames) {
    const p = await project(id, name, name);
    await invoice(p, null);
  }
  const p = await project(id);
  const draft = await invoice(p, null);
  const unpaid = await invoice(p, 1);
  const before = await search(day);
  expect(before.items).toHaveLength(csvNames.length + 2);
  const original = clock.invoiceClock;
  vi.spyOn(clock, "invoiceClock").mockImplementationOnce(async (tx, ...args) => {
    await pay(id, unpaid, "25.00");
    await finalize(draft, 2, jan(4));
    return original(tx, ...args);
  });
  await checkCsv(await csv(day), before);
  const after = await search(day);
  expect(after.items).toHaveLength(before.items.length - 1);
  await checkCsv(await csv(day), after);
});

it("downloads exactly 10,000 matching invoices and rejects 10,001 without a partial file", async () => {
  const { id, csv } = await fixture();
  const p = await project(id);
  await db.$executeRaw`INSERT INTO "Invoice" (id,"workspaceId","projectId","clientId","projectName","clientName",currency,total)
    SELECT gen_random_uuid(),${id}::uuid,${p.projectId}::uuid,${p.clientId}::uuid,'Atlas','Desk',
      (CASE WHEN n=10001 THEN 'EUR' ELSE 'JPY' END)::"ProjectCurrency",n
    FROM generate_series(1,10001) n`;
  const result = await csv({ currency: "JPY" });
  const [, ...rows] = await parseCsv(result);
  expect(rows).toHaveLength(10000);
  expect(new Set(rows.map((r) => r[12])).size).toBe(10000);
  expect(rows.map((r) => Number(r[6])).sort((a, b) => a - b)).toEqual(
    Array.from({ length: 10000 }, (_, i) => i + 1),
  );
  const tooMany = await csv({ text: "Atlas" });
  expect(tooMany.status).toBe(400);
  expect(tooMany.headers.has("content-disposition")).toBe(false);
  expect(tooMany.headers.get("cache-control")).toBe("no-store");
  expect((await tooMany.json()).error).toMatchObject({
    code: "INVOICE_EXPORT_LIMIT",
    message: "Select fewer invoices. The export exceeds the invoice count or file size limit.",
  });
});

it("rejects the finished UTF-8 invoice CSV above the file limit without an attachment", async () => {
  const { id, csv } = await fixture();
  const p = await project(id);
  // The names alone need 4,800,000 bytes but only 1,600,000 characters.
  await db.$executeRaw`INSERT INTO "Invoice" (id,"workspaceId","projectId","clientId","projectName","clientName",currency,total)
    SELECT gen_random_uuid(),${id}::uuid,${p.projectId}::uuid,${p.clientId}::uuid,repeat('港',200),repeat('森',200),'EUR',1
    FROM generate_series(1,4000)`;
  const result = await csv();
  expect(result.status).toBe(400);
  expect(result.headers.has("content-disposition")).toBe(false);
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect((await result.json()).error).toMatchObject({
    code: "INVOICE_EXPORT_LIMIT",
    message: "Select fewer invoices. The export exceeds the invoice count or file size limit.",
  });
});

it("rejects malformed or incomplete filters and keeps search text out of URLs, logs and errors", async () => {
  const { id, path, owner, read, csv } = await fixture();
  expect((await csv({}, { ...headers, origin: BASE_URL + ".invalid" })).status).toBe(403);
  expect((await csv({}, { "content-type": "application/json" })).status).toBe(403);
  for (const body of [
    { limit: 1 },
    { cursor: "YWJj" },
    { from: day.from },
    { to: day.to },
    { extra: 1 },
  ])
    expect((await csv(body)).status).toBe(400);
  const cookie = owner.cookie;
  const options = { params: { id }, cookie };
  const get = await apiRequest(GET, path, options);
  expect(get.status).toBe(405);
  expect(get.headers.get("allow")).toBe("POST, OPTIONS");
  expect((await read({}, { "content-type": "application/json" })).status).toBe(403);
  expect((await read({}, { ...headers, origin: BASE_URL + ".invalid" })).status).toBe(403);
  expect((await read({}, { ...headers, "content-type": "text/plain" })).status).toBe(400);
  expect(
    (await apiRequest(POST, path, { ...options, headers, method: "POST", body: "{}".padEnd(4097) }))
      .status,
  ).toBe(413);
  for (const invalid of [
    { from: day.from },
    { to: day.to },
    { from: "2025-01-04", to: day.to },
    { from: "2024-01-01", to: day.to },
    { ...day, to: "2025-02-29" },
    { currency: "XXX" },
    { state: "open" },
    { overdue: false },
    { overdue: "true" },
    { projectId: "abc" },
    { clientId: 17 },
    { sort: "oldest" },
    { limit: 0 },
    { limit: 51 },
    { limit: 1.5 },
    { text: " 🦊 " },
    { text: "ab\0" },
    { text: "🦊".repeat(101) },
    { cursor: "bad" },
    { extra: 1 },
  ]) {
    expect((await read(invalid)).status, JSON.stringify(invalid)).toBe(400);
  }
  const where = { userId: owner.userId };
  const expiresAt = new Date(Date.now() + 60000);
  await db.session.updateMany({ where, data: { expiresAt } });
  const logs = captureLogs();
  try {
    const privateText = "SensitiveSyntheticClient";
    for (const [text, status] of [
      [privateText, 200],
      [privateText.repeat(6), 400],
    ] as const) {
      for (const send of [read, csv]) {
        const result = await send({ text });
        expect(result.headers.get("content-disposition")).toBe(
          send === csv && status === 200 ? 'attachment; filename="invoices.csv"' : null,
        );
        expect(result.status).toBe(status);
        expect(result.headers.has("set-cookie")).toBe(false);
        expect(await result.text()).not.toContain(privateText);
      }
    }
    expect(logs.lines().filter((line) => line.event === "api.request")).toHaveLength(4);
    expect(logs.text()).not.toContain(privateText);
    expect(await db.session.count({ where: { ...where, expiresAt } })).toBe(1);
  } finally {
    logs.restore();
  }
});

it("limits financial data to the current Owner through transfers in both directions and rejects tokens", async () => {
  const { owner, id: personal, search } = await fixture();
  const member = await createSignedInUser(db, "member@example.com");
  const id = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const p = await project(id);
  const item = await invoice(p, 1);
  const foreign = await project(personal);
  await invoice(foreign, 1);
  const first = reader(id, owner.cookie);
  const second = reader(id, member.cookie);
  expect((await second.read()).status).toBe(403);
  expect((await second.csv()).status).toBe(403);
  expect((await reader(personal, member.cookie).csv()).status).toBe(404);
  expect((await reader(personal, member.cookie).read()).status).toBe(404);
  for (const key of ["clientId", "projectId"] as const) {
    const unknown = await search({ [key]: randomUUID() });
    expect(unknown).toMatchObject({ items: [], allTimeTotals: [] });
    expect(await search({ [key]: p[key] })).toEqual(unknown);
    await checkCsv(await reader(personal, owner.cookie).csv({ [key]: p[key] }), unknown);
  }
  const projectId = foreign.projectId;
  const token = await apiRequest(
    issue,
    `/workspaces/${personal}/projects/${projectId}/terminal-tokens`,
    {
      method: "POST",
      headers,
      params: { id: personal, projectId },
      cookie: owner.cookie,
      body: JSON.stringify({ purpose: "TIMER", control: true }),
    },
  );
  expect(token.status).toBe(201);
  const authorization = "Bearer " + (await token.json()).data.token;
  expect(
    (
      await apiRequest(POST, first.path, {
        method: "POST",
        params: { id },
        headers: { ...headers, authorization },
        body: "{}",
      })
    ).status,
  ).toBe(401);
  expect((await first.read({}, { ...headers, authorization })).status).toBe(400);
  for (const [from, to] of [
    [owner, member],
    [member, owner],
  ] as const) {
    const target = await db.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: id, userId: to.userId } },
      select: { userId: true, membershipVersion: true },
    });
    expect(
      (
        await apiRequest(transfer, `/workspaces/${id}/members`, {
          method: "PATCH",
          headers,
          params: { id },
          cookie: from.cookie,
          body: JSON.stringify(target),
        })
      ).status,
    ).toBe(200);
    expect((await reader(id, from.cookie).read()).status).toBe(403);
    expect(ids(await reader(id, to.cookie).search())).toEqual([item]);
    expect((await reader(id, from.cookie).csv()).status).toBe(403);
    const current = reader(id, to.cookie);
    await checkCsv(await current.csv(), await current.search());
  }
});

it("reads more than 500 projects and includes a draft and a payment only in the same snapshot", async () => {
  const { id, search } = await fixture();
  const p = await project(id);
  const a = await invoice(p, 1);
  const b = await invoice(p, null);
  await db.$executeRaw`INSERT INTO "Project" (id,"workspaceId","creationKey",name,"updatedAt","clientId")
 SELECT gen_random_uuid(),${id}::uuid,gen_random_uuid(),'Project '||n,now(),${p.clientId}::uuid FROM generate_series(1,500) n`;
  await db.$executeRaw`INSERT INTO "Invoice" (id,"workspaceId","projectId","clientId","projectName","clientName",currency,total)
 SELECT gen_random_uuid(),"workspaceId",id,"clientId",name,'Other','EUR',1 FROM "Project" WHERE "workspaceId"=${id}::uuid AND id<>${p.projectId}::uuid`;
  const original = clock.invoiceClock;
  vi.spyOn(clock, "invoiceClock").mockImplementationOnce(async (tx, ...args) => {
    const [settings] = await tx.$queryRaw<
      { mode: string; isolation: string }[]
    >`SELECT current_setting('transaction_read_only') AS mode,current_setting('transaction_isolation') AS isolation`;
    expect(settings).toEqual({ mode: "on", isolation: "repeatable read" });
    await pay(id, a, "70.00");
    await finalize(b, 2, jan(4));
    return original(tx, ...args);
  });
  const query = { text: "Atlas" };
  const before = await search(query);
  expect(before.items.find((row) => row.id === b)?.payments).toBeNull();
  expect(before.items.find((row) => row.id === a)?.payments?.outstanding).toBe("100.00");
  expect(before.allTimeTotals).toMatchObject([
    { drafts: { count: 501, amount: "600.00" }, outstanding: { count: 1, amount: "100.00" } },
  ]);
  const after = await search(query);
  expect(after.allTimeTotals).toMatchObject([
    { drafts: { count: 500, amount: "500.00" }, outstanding: { count: 2, amount: "130.00" } },
  ]);
});

it("accepts the first local day in Tokyo when its start precedes year one UTC", async () => {
  const { owner, search } = await fixture();
  await zone(owner.userId, "Asia/Tokyo");
  const dates = { from: "0001-01-01", to: "0001-01-01" };
  expect(await search(dates)).toMatchObject({ ...dates, items: [], timeZone: "Asia/Tokyo" });
});
