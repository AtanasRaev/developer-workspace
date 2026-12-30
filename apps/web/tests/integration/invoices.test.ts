import { randomUUID } from "node:crypto";
import {
  InvoiceDetailItem,
  InvoiceItem,
  InvoicePaymentItem,
  InvoicePaymentReversalItem,
  InvoicePicker,
  TimeEntryItem,
} from "@devws/contracts";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as renameTeam } from "@/app/api/v1/workspaces/[id]/route";
import { PATCH as changeName } from "@/app/api/v1/me/route";
import { PATCH as transferOwnership } from "@/app/api/v1/workspaces/[id]/members/route";
import { GET as workspaceExport } from "@/app/api/v1/workspaces/[id]/export.zip/route";
import { getInvoice } from "@/modules/invoices";
import { exportFiles } from "../setup/export-zip";
import * as clock from "@/modules/invoices/clock";
import {
  DELETE,
  GET,
  PATCH,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/route";
import { POST as postPayment } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/payments/route";
import { POST as postReversal } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/payments/[paymentId]/reversal/route";
import { GET as picker } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/eligible-entries/route";
import {
  GET as list,
  POST,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import { PATCH as correctEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import { POST as createEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import type { ProjectCurrency } from "@/generated/prisma/client";
import { getDb, poolConfig } from "@/lib/db";
import { assertConnectedToTestDatabase } from "../../prisma/db-target-guard";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const headers = { origin: BASE_URL, "content-type": "application/json" };
const origin = new Date("2024-12-30T00:00:00Z").getTime();
const at = (second: number) => new Date(origin + second * 1000).toISOString().replace(".000Z", "Z");

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

async function setupProject(workspaceId: string, cookie: string) {
  const client = await db.client.create({ data: { workspaceId, name: "Private invoice client" } });
  const project = await db.project.create({
    data: {
      workspaceId,
      clientId: client.id,
      name: "Private invoice project",
      creationKey: randomUUID(),
    },
  });
  return { workspaceId, projectId: project.id, clientId: client.id, cookie };
}

async function setup() {
  const owner = await createSignedInUser(db, "invoice-owner@example.com");
  const member = await createSignedInUser(db, "invoice-member@example.com");
  const outsider = await createSignedInUser(db, "invoice-outsider@example.com");
  const workspaceId = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  return { project: await setupProject(workspaceId, owner.cookie), owner, member, outsider };
}

type Project = Awaited<ReturnType<typeof setupProject>>;
type Handler = Parameters<typeof apiRequest>[0];

async function data(res: Response, status: number) {
  const body = await res.json();
  expect(res.status, JSON.stringify(body.error)).toBe(status);
  expect(res.headers.get("cache-control")).toBe("no-store");
  return body.data;
}

function request(
  project: Project,
  handler: Handler,
  method = "GET",
  options: {
    invoiceId?: string;
    body?: object;
    suffix?: string;
    cookie?: string;
    paymentId?: string;
  } = {},
) {
  const { invoiceId, body, suffix = "", cookie = project.cookie, paymentId } = options;
  return apiRequest(
    handler,
    `/workspaces/${project.workspaceId}/projects/${project.projectId}/invoices${invoiceId ? `/${invoiceId}` : ""}${suffix}`,
    {
      method,
      cookie,
      params: {
        id: project.workspaceId,
        projectId: project.projectId,
        ...(invoiceId ? { invoiceId } : {}),
        ...(paymentId ? { paymentId } : {}),
      },
      headers,
      body: body && JSON.stringify(body),
    },
  );
}

function rate(
  { workspaceId, projectId }: Project,
  revision: number,
  second: number,
  amount: string,
  currency: ProjectCurrency,
) {
  return db.projectRate.create({
    data: { workspaceId, projectId, effectiveAt: new Date(at(second)), revision, amount, currency },
  });
}

async function entry(
  { workspaceId, projectId, cookie }: Project,
  start: number,
  end: number,
  billable = true,
) {
  return TimeEntryItem.parse(
    await data(
      await apiRequest(
        createEntry,
        `/workspaces/${workspaceId}/projects/${projectId}/time-entries`,
        {
          method: "POST",
          cookie,
          params: { id: workspaceId, projectId },
          headers,
          body: JSON.stringify({
            startsAt: at(start),
            endsAt: at(end),
            billable,
            creationKey: randomUUID(),
          }),
        },
      ),
      201,
    ),
  );
}

function create(project: Project, entryIds: string[], clientId = project.clientId) {
  return request(project, POST, "POST", { body: { clientId, entryIds } });
}

async function draft(project: Project, entryIds: string[]) {
  return InvoiceItem.parse(await data(await create(project, entryIds), 201));
}

function finalize(project: Project, invoiceId: string) {
  return request(project, PATCH, "PATCH", { invoiceId, body: { action: "finalize" } });
}

function discard(project: Project, invoiceId: string) {
  return request(project, DELETE, "DELETE", { invoiceId, body: { action: "discard" } });
}

function updateDate(project: Project, invoiceId: string, dueDate: string | null) {
  return request(project, PATCH, "PATCH", { invoiceId, body: { action: "update", dueDate } });
}

function setZone(userId: string, timezone: string) {
  return db.userPreferences.update({ where: { userId }, data: { timezone } });
}

// Keep the real preference read in the transaction. Set only the database instant.
function controlClock(instant: string) {
  const read = clock.invoiceClock;
  const state = { now: new Date(instant) };
  vi.spyOn(clock, "invoiceClock").mockImplementation(async (...args) => ({
    ...(await read(...args)),
    now: state.now,
  }));
  return state;
}

afterEach(() => vi.restoreAllMocks());

// Queue both API calls behind a workspace lock in a known order.
async function queuedWrites(
  project: Project,
  first: () => Promise<Response>,
  second: () => Promise<Response>,
) {
  const holder = new Client(poolConfig(process.env.TEST_DATABASE_URL!));
  await holder.connect();
  try {
    assertConnectedToTestDatabase(
      (await holder.query("SELECT current_database() AS name")).rows[0].name,
    );
    await holder.query("BEGIN");
    await holder.query('SELECT id FROM "Workspace" WHERE id = $1 FOR NO KEY UPDATE', [
      project.workspaceId,
    ]);
    const wait = (count: number) =>
      expect
        .poll(
          async () => {
            const [row] = await db.$queryRaw<[{ waiting: number }]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%"Workspace"%FOR NO KEY UPDATE%'
      `;
            return row.waiting;
          },
          { interval: 20, timeout: 3500 },
        )
        .toBe(count);
    const a = first();
    await wait(1);
    const b = second();
    await wait(2);
    await holder.query("COMMIT");
    return await Promise.all([a, b]);
  } finally {
    await holder.end();
  }
}

describe("Invoice due dates", () => {
  it("accepts only plain dates and changes or clears the draft date on an archived project", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "36", "EUR");
    const entryIds = [(await entry(project, 1, 2)).id];
    const make = (dueDate: unknown) =>
      request(project, POST, "POST", {
        body: { entryIds, clientId: project.clientId, dueDate },
      });
    const invalid = [
      "0000-01-01",
      "10000-01-01",
      "2025-02-29",
      "2024-01-01T00:00:00Z",
      "2026-2-01",
      0,
    ];
    for (const date of invalid) expect((await make(date)).status).toBe(400);
    const empty = await data(await make(null), 201);
    expect(empty.dueDate).toBeNull();
    await data(await discard(project, empty.id), 200);
    const invoice = InvoiceItem.parse(await data(await make("0001-01-01"), 201));
    expect(invoice.dueDate).toBe("0001-01-01");
    await db.project.update({ where: { id: project.projectId }, data: { archivedAt: new Date() } });
    for (const body of [
      ...invalid.map((dueDate) => ({ action: "update", dueDate })),
      { action: "update" },
      { action: "update", dueDate: null, total: "1.00" },
      { action: "finalize", dueDate: null },
    ])
      expect((await request(project, PATCH, "PATCH", { invoiceId: invoice.id, body })).status).toBe(
        400,
      );
    for (const dueDate of ["2024-02-29", "9999-12-31", null]) {
      const updated = await data(await updateDate(project, invoice.id, dueDate), 200);
      expect(updated).toEqual({ ...invoice, dueDate });
      expect(await data(await request(project, list), 200)).toMatchObject([
        { id: invoice.id, dueDate },
      ]);
      expect(
        await data(await request(project, GET, "GET", { invoiceId: invoice.id }), 200),
      ).toEqual({ ...updated, payments: null });
    }
    const final = await data(await finalize(project, invoice.id), 200);
    expect(final.dueDate).toBeNull();
    expect((await updateDate(project, invoice.id, "9999-12-31")).status).toBe(409);
    expect(await data(await finalize(project, invoice.id), 200)).toEqual(final);
  });

  it.each([
    ["Pacific/Kiritimati", "2025-03-08T10:00:00.000Z"],
    ["Pacific/Pago_Pago", "2025-03-10T10:59:59.999Z"],
    ["America/New_York", "2025-03-10T03:59:59.999Z"],
  ])("checks yesterday, today and tomorrow on March 9 in %s", async (zone, instant) => {
    const { project, owner } = await setup();
    await setZone(owner.userId, zone);
    await rate(project, 1, 0, "36", "EUR");
    const time = controlClock(instant);
    const { id } = await draft(project, [(await entry(project, 1, 2)).id]);
    await data(await updateDate(project, id, "2025-03-08"), 200);
    const refused = await finalize(project, id);
    expect(refused.status).toBe(409);
    expect((await refused.json()).error).toMatchObject({
      code: "CONFLICT",
      details: [{ path: ["dueDate"], code: "due_date_past" }],
    });
    await data(await updateDate(project, id, "2025-03-09"), 200);
    const final = await data(await finalize(project, id), 200);
    expect(final).toMatchObject({ number: "1", dueDate: "2025-03-09", finalizedAt: instant });
    const future = await draft(project, [(await entry(project, 2, 3)).id]);
    await data(await updateDate(project, future.id, "2025-03-10"), 200);
    expect((await finalize(project, future.id)).status).toBe(200);
    time.now = new Date("2025-03-12");
    expect(await data(await finalize(project, id), 200)).toEqual(final);
    expect((await updateDate(project, id, null)).status).toBe(409);
  });

  it("serializes the date update and finalization in both lock orders", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "36", "EUR");
    for (const i of [1, 2]) {
      const { id } = await draft(project, [(await entry(project, i, i + 1)).id]);
      const update = () => updateDate(project, id, "9999-12-31");
      const finish = () => finalize(project, id);
      const [first, second] =
        i === 1
          ? await queuedWrites(project, update, finish)
          : await queuedWrites(project, finish, update);
      const dueDate = i === 1 ? "9999-12-31" : null;
      expect((await data(first, 200)).dueDate).toBe(dueDate);
      if (i === 1) expect((await data(second, 200)).dueDate).toBe(dueDate);
      else expect(second.status).toBe(409);
      expect(await data(await finalize(project, id), 200)).toMatchObject({
        dueDate,
        number: String(i),
      });
    }
  });

  it("blocks mixed changes, a date too early for any zone and changes after finalization in owner SQL", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "36", "EUR");
    const { id } = await draft(project, [(await entry(project, 1, 2)).id]);
    const sql = new Client(poolConfig(process.env.TEST_DATABASE_URL!));
    await sql.connect();
    try {
      assertConnectedToTestDatabase(
        (await sql.query("SELECT current_database() AS name")).rows[0].name,
      );
      const change = (fields: string) =>
        sql.query(`UPDATE "Invoice" SET ${fields} WHERE id=$1`, [id]);
      const due = `"dueDate" = '2025-02-01'`;
      const finish = `number = 1, "finalizedAt" = '2025-02-03 00:01Z'`;
      for (const fields of [`${due}, "clientName" = 'Change'`, `${due}, ${finish}`]) {
        await expect(change(fields)).rejects.toMatchObject({ constraint: "Invoice_state_guard" });
      }
      for (const date of ["0001-01-01 BC", "10000-01-01", "infinity"]) {
        await expect(change(`"dueDate" = '${date}'`)).rejects.toMatchObject({
          constraint: "Invoice_dueDate_range_check",
        });
      }
      await change(due);
      await sql.query("SET TIME ZONE 'America/Los_Angeles'");
      await expect(change(finish)).rejects.toMatchObject({ constraint: "Invoice_dueDate_check" });
      await change(`"dueDate" = '2025-02-02'`);
      await change(finish);
      const saved = () => db.invoice.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      const before = await saved();
      await expect(change('"dueDate" = NULL')).rejects.toMatchObject({
        constraint: "Invoice_state_guard",
      });
      expect(await saved()).toEqual(before);
    } finally {
      await sql.end();
    }
  });
});

function editLines(
  project: Project,
  invoiceId: string,
  lines: { sourceEntryId: string; text: string | null }[],
  dueDate?: string | null,
) {
  return request(project, PATCH, "PATCH", {
    invoiceId,
    body: { action: "update", lines, dueDate },
  });
}

function taskFor({ workspaceId, projectId }: Project, title: string) {
  return db.task.create({
    data: { workspaceId, projectId, title, type: "FEATURE", creationKey: randomUUID() },
  });
}

describe("Invoice line text", () => {
  it("uses the project for format-only titles and preserves visible titles on creation and reset", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "36", "EUR");
    const a = await entry(project, 1, 2);
    const b = await entry(project, 2, 3);
    const hidden = "\u200b \u2060\u00a0\u200d";
    const visible = hidden + "Review\u200b";
    const task = await taskFor(project, hidden);
    const other = await taskFor(project, visible);
    await db.timeEntry.update({ where: { id: a.id }, data: { taskId: task.id } });
    await db.timeEntry.update({ where: { id: b.id }, data: { taskId: other.id } });
    const saved = await draft(project, [a.id, b.id]);
    expect(saved.lines.map((line) => line.text)).toEqual([saved.projectName, visible]);
    await db.task.update({ where: { id: task.id }, data: { title: visible } });
    await db.task.update({ where: { id: other.id }, data: { title: hidden } });
    const reset = await editLines(
      project,
      saved.id,
      saved.lines.map(({ sourceEntryId }) => ({ sourceEntryId, text: null })),
    );
    expect(await data(reset, 200)).toMatchObject({
      lines: [{ text: visible }, { text: saved.projectName }],
    });
  });

  it("edits and resets several lines without reading a renamed project or a private description", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "36", "EUR");
    const a = await entry(project, 1, 2);
    const b = await entry(project, 2, 3);
    const limit = "🦊".repeat(200);
    await db.project.update({ where: { id: project.projectId }, data: { name: limit } });
    const task = await taskFor(project, "Review\nchanges");
    await db.timeEntry.update({
      where: { id: a.id },
      data: { taskId: task.id, description: "Private note" },
    });
    await db.task.update({ where: { id: task.id }, data: { archivedAt: new Date() } });
    const saved = await draft(project, [a.id, b.id]);
    expect(saved.lines.map((line) => line.text)).toEqual(["Review changes", saved.projectName]);
    const edit = (first: string | null, second: string | null, date?: string) =>
      editLines(
        project,
        saved.id,
        [
          { sourceEntryId: b.id, text: second },
          { sourceEntryId: a.id, text: first },
        ],
        date,
      );
    const updated = await data(await edit("<b>Work</b>", "x".repeat(200), "9999-12-31"), 200);
    expect(updated).toMatchObject({
      dueDate: "9999-12-31",
      lines: [{ text: "<b>Work</b>" }, { text: "x".repeat(200) }],
    });
    await db.project.update({ where: { id: project.projectId }, data: { name: "Changed" } });
    await db.task.update({ where: { id: task.id }, data: { title: "Current title" } });
    await db.timeEntry.delete({ where: { id: b.id } });
    const detail = () => request(project, GET, "GET", { invoiceId: saved.id });
    expect(await data(await detail(), 200)).toEqual({ ...updated, payments: null });
    const reset = await data(await edit(null, null), 200);
    expect(reset).toMatchObject({
      dueDate: "9999-12-31",
      lines: [{ text: "Current title" }, { text: saved.projectName }],
    });
    await db.timeEntry.update({ where: { id: a.id }, data: { taskId: null } });
    await db.task.delete({ where: { id: task.id } });
    expect(await data(await detail(), 200)).toEqual({ ...reset, payments: null });
    expect(await data(await edit(null, null), 200)).toMatchObject({
      lines: [{ text: saved.projectName }, { text: saved.projectName }],
    });
  });

  it("rejects invalid text, repeated IDs and missing lines without saving any part of the update", async () => {
    const { project, owner, member } = await setup();
    await rate(project, 1, 0, "36", "EUR");
    const { id: sourceEntryId } = await entry(project, 1, 2);
    const saved = await draft(project, [sourceEntryId]);
    const other = await entry(project, 2, 3);
    const otherDraft = await draft(project, [other.id]);
    const personal = await db.workspace.findFirstOrThrow({
      where: { ownerId: owner.userId, type: "PERSONAL" },
    });
    const foreign = await setupProject(personal.id, owner.cookie);
    await rate(foreign, 1, 0, "36", "EUR");
    const outside = await entry(foreign, 3, 4);
    await draft(foreign, [outside.id]);
    const line = { sourceEntryId, text: "Change" };
    expect((await editLines({ ...project, cookie: member.cookie }, saved.id, [line])).status).toBe(
      403,
    );
    expect((await editLines(foreign, saved.id, [line])).status).toBe(404);
    for (const id of [other.id, outside.id, randomUUID()]) {
      const result = await editLines(
        project,
        saved.id,
        [line, { ...line, sourceEntryId: id }],
        "9999-12-31",
      );
      expect(result.status).toBe(409);
      expect((await result.json()).error.code).toBe("CONFLICT");
    }
    const invalid = [
      "",
      "  ",
      " text",
      "text\u00a0",
      "a\nb",
      "a\rb",
      "a\u2028b",
      "a\u2029b",
      "a\u0001b",
      "a\u0085b",
      "\ud800",
      "x".repeat(201),
      "🦊".repeat(200) + "a",
    ];
    for (const lines of [
      [],
      [line, { ...line, sourceEntryId: sourceEntryId.toUpperCase() }],
      Array.from({ length: 101 }, () => ({ ...line, sourceEntryId: randomUUID() })),
      ...invalid.map((text) => [{ sourceEntryId, text }]),
    ])
      expect((await editLines(project, saved.id, lines)).status).toBe(400);
    for (const invoice of [saved, otherDraft]) {
      expect(
        await data(await request(project, GET, "GET", { invoiceId: invoice.id }), 200),
      ).toEqual({ ...invoice, payments: null });
    }
  });

  it("freezes Member and former Member session titles through source changes and Team transfer", async () => {
    const { project, owner, member, outsider } = await setup();
    const { workspaceId, projectId } = project;
    const task = await taskFor(project, "Original title");
    const replacement = await taskFor(project, "Other task");
    await db.workspaceMember.create({
      data: { workspaceId, userId: outsider.userId, role: "MEMBER" },
    });
    await rate(project, 1, 0, "36", "EUR");
    const ids = [];
    for (const [i, user] of [member, outsider].entries()) {
      const { id } = await entry(project, i, i + 1);
      const startRequestKey = randomUUID();
      await db.projectTimerRequest.create({
        data: {
          workspaceId,
          projectId,
          action: "start",
          inputRevision: 0,
          requestKey: startRequestKey,
          memberRequestKey: randomUUID(),
          timerUserId: user.userId,
        },
      });
      const session = await db.completedTimerSession.create({
        data: {
          workspaceId,
          projectId,
          startRequestKey,
          stoppedAt: new Date(at(i + 1)),
          taskId: task.id,
          description: "Private session note",
        },
      });
      await db.timeEntry.update({
        where: { id },
        data: { timerUserId: user.userId, completedSessionId: session.id },
      });
      ids.push(id);
    }
    await db.workspaceMember.delete({
      where: { workspaceId_userId: { workspaceId, userId: outsider.userId } },
    });
    const publicData = async (res: Response, status = 200) => {
      const body = await data(res, status);
      expect(JSON.stringify(body)).not.toMatch(
        /description|Private session note|timerUserId|userId/i,
      );
      return body;
    };
    const preview = InvoicePicker.parse(
      await publicData(await request(project, picker, "GET", { suffix: "/eligible-entries" })),
    );
    expect(preview.entries.map((row) => row.text)).toEqual(["Original title", "Original title"]);
    const saved = InvoiceItem.parse(await publicData(await create(project, ids), 201));
    expect(saved.lines.map((row) => row.text)).toEqual(["Original title", "Original title"]);
    await publicData(await request(project, list));
    const reset = await publicData(
      await editLines(
        project,
        saved.id,
        ids.map((sourceEntryId) => ({ sourceEntryId, text: null })),
      ),
    );
    expect(reset).toEqual(saved);
    const [final] = await Promise.all([
      finalize(project, saved.id).then((res) => publicData(res)),
      db.task.update({ where: { id: task.id }, data: { title: "Concurrent rename" } }),
    ]);
    expect(final.lines).toEqual(saved.lines);
    async function snapshot(user: typeof owner) {
      const detail = await publicData(
        await request(project, GET, "GET", { invoiceId: saved.id, cookie: user.cookie }),
      );
      const print = await getInvoice(
        { userId: user.userId, authMethod: "session", sessionId: randomUUID() },
        { workspaceId, projectId },
        saved.id,
      );
      expect(print).toEqual(final);
      const archive = await exportFiles(
        await apiRequest(workspaceExport, `/workspaces/${workspaceId}/export.zip`, {
          cookie: user.cookie,
          params: { id: workspaceId },
        }),
      );
      const lines = archive["invoiceLines.json"]!;
      expect(JSON.parse(lines)).toMatchObject([
        { text: "Original title" },
        { text: "Original title" },
      ]);
      return JSON.stringify([
        detail,
        print,
        lines,
        archive["invoices.json"],
        archive["invoices.csv"],
      ]);
    }
    const before = await snapshot(owner);
    await db.task.update({
      where: { id: task.id },
      data: { title: "Changed", archivedAt: new Date() },
    });
    await db.project.update({
      where: { id: projectId },
      data: { name: "Other name", archivedAt: new Date() },
    });
    await db.completedTimerSession.updateMany({
      where: { workspaceId, projectId },
      data: { taskId: replacement.id, description: "Changed note" },
    });
    await db.task.delete({ where: { id: task.id } });
    const target = await db.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId, userId: member.userId } },
      select: { userId: true, membershipVersion: true },
    });
    expect(
      (
        await apiRequest(transferOwnership, `/workspaces/${workspaceId}/members`, {
          method: "PATCH",
          cookie: owner.cookie,
          headers,
          params: { id: workspaceId },
          body: JSON.stringify(target),
        })
      ).status,
    ).toBe(200);
    expect(await snapshot(member)).toBe(before);
  });

  it("checks all expected values before either write, including a finalization retry", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "36", "EUR");
    const first = await entry(project, 1, 2);
    const second = await entry(project, 2, 3);
    const saved = await draft(project, [first.id, second.id]);
    const lines = saved.lines.map(({ sourceEntryId, text }) => ({ sourceEntryId, text }));
    const expected = { dueDate: null, lines: [...lines].reverse() };
    const patch = (body: object) => request(project, PATCH, "PATCH", { invoiceId: saved.id, body });
    const update = {
      action: "update",
      dueDate: "9999-12-31",
      lines: [{ sourceEntryId: first.id, text: "New" }],
    };
    for (const mismatch of [
      { ...expected, dueDate: "9999-12-31" },
      { ...expected, lines: [lines[0], { ...lines[1], text: "Other" }] },
      { ...expected, lines: lines.slice(1) },
      { ...expected, lines: [] },
      { ...expected, lines: [...lines, lines[0]] },
      { ...expected, lines: [lines[0], { ...lines[1], sourceEntryId: randomUUID() }] },
    ]) {
      for (const action of [update, { action: "finalize" }]) {
        const response = await patch({ ...action, expected: mismatch });
        expect(response.status).toBe(409);
        expect((await response.json()).error.details).toEqual([
          { path: ["expected"], code: "invoice_changed" },
        ]);
      }
    }
    expect((await patch({ action: "update", expected })).status).toBe(400);
    const changed = await data(await patch({ ...update, expected }), 200);
    expect(changed.dueDate).toBe(update.dueDate);
    const finish = {
      action: "finalize",
      expected: { dueDate: update.dueDate, lines: [...update.lines, lines[1]] },
    };
    const final = await data(await patch(finish), 200);
    expect(final.number).toBe("1");
    expect(await data(await patch(finish), 200)).toEqual(final);
    expect((await patch({ action: "finalize", expected })).status).toBe(409);
    expect(await data(await finalize(project, saved.id), 200)).toEqual(final);
  });

  it("compares the expected text under the workspace lock in both write orders", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "36", "EUR");
    for (const i of [1, 2]) {
      const { id: sourceEntryId } = await entry(project, i, i + 1);
      const saved = await draft(project, [sourceEntryId]);
      const expected = { dueDate: null, lines: [{ sourceEntryId, text: saved.projectName }] };
      const patch = (body: object) =>
        request(project, PATCH, "PATCH", { invoiceId: saved.id, body: { ...body, expected } });
      const edit = () => patch({ action: "update", lines: [{ sourceEntryId, text: "Changed" }] });
      const finish = () => patch({ action: "finalize" });
      const [a, b] =
        i === 1
          ? await queuedWrites(project, edit, finish)
          : await queuedWrites(project, finish, edit);
      expect(a.status).toBe(200);
      expect(b.status).toBe(409);
      const current = await data(await request(project, GET, "GET", { invoiceId: saved.id }), 200);
      expect(current.number).toBe(i === 1 ? null : "1");
      expect(current.lines[0].text).toBe(i === 1 ? "Changed" : saved.projectName);
    }
  });

  it("serializes edits with finalization in both lock orders", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "36", "EUR");
    for (const i of [1, 2]) {
      const { id: sourceEntryId } = await entry(project, i, i + 1);
      const saved = await draft(project, [sourceEntryId]);
      const edit = () => editLines(project, saved.id, [{ sourceEntryId, text: "Changed" }]);
      const finish = () => finalize(project, saved.id);
      const [a, b] =
        i === 1
          ? await queuedWrites(project, edit, finish)
          : await queuedWrites(project, finish, edit);
      expect(a.status).toBe(200);
      expect(b.status).toBe(i === 1 ? 200 : 409);
      expect((await data(await finish(), 200)).lines[0].text).toBe(
        i === 1 ? "Changed" : saved.projectName,
      );
    }
  });

  it("keeps old lines null until edited and rejects mixed SQL changes and stale finalization", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "36", "EUR");
    const ids = [(await entry(project, 1, 2)).id, (await entry(project, 2, 3)).id];
    const { id } = await draft(project, ids);
    await db.invoiceLine.updateMany({ where: { invoiceId: id }, data: { text: null } });
    expect(
      (await data(await request(project, GET, "GET", { invoiceId: id }), 200)).lines,
    ).toMatchObject([{ text: null }, { text: null }]);
    const sql = new Client(poolConfig(process.env.TEST_DATABASE_URL!));
    await sql.connect();
    try {
      assertConnectedToTestDatabase(
        (await sql.query("SELECT current_database() AS name")).rows[0].name,
      );
      const change = (text: string) =>
        sql.query('UPDATE "InvoiceLine" SET "text"=$1 WHERE "invoiceId"=$2', [text, id]);
      for (const text of [
        "",
        "  ",
        " x",
        "x\u00a0",
        "a\nb",
        "a\u0001b",
        "a\u0085b",
        "a\u2028b",
        "a\u2029b",
        "x".repeat(201),
        "🦊".repeat(201),
      ]) {
        await expect(change(text)).rejects.toMatchObject({ constraint: "InvoiceLine_text_check" });
      }
      await expect(
        sql.query('UPDATE "InvoiceLine" SET "text"=$1, amount=amount+1 WHERE "invoiceId"=$2', [
          "Changed",
          id,
        ]),
      ).rejects.toMatchObject({ constraint: "InvoiceLine_snapshot_guard" });
      await sql.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await sql.query('SELECT * FROM "InvoiceLine" WHERE "invoiceId"=$1', [id]);
      await data(await editLines(project, id, [{ sourceEntryId: ids[1]!, text: "New text" }]), 200);
      await expect(
        sql.query('UPDATE "Invoice" SET number=1, "finalizedAt"=now() WHERE id=$1', [id]),
      ).rejects.toMatchObject({ code: "40001" });
      await sql.query("ROLLBACK");
      expect((await data(await finalize(project, id), 200)).lines).toMatchObject([
        { text: null },
        { text: "New text" },
      ]);
      await expect(change("Later")).rejects.toMatchObject({
        constraint: "InvoiceLine_snapshot_guard",
      });
    } finally {
      await sql.end();
    }
  });
});

describe("Invoice preparation", () => {
  it("allows mixed rates in one currency and preserves the exact rate breakdown through source changes", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "9.1234", "EUR");
    await rate(project, 2, 2, "18.2345", "EUR");
    const first = await entry(project, 0, 1);
    const second = await entry(project, 1, 3);
    const third = await entry(project, 3, 4);
    const eligible = InvoicePicker.parse(
      await data(await request(project, picker, "GET", { suffix: "/eligible-entries" }), 200),
    );
    expect(eligible.entries.map(({ id }) => id)).toEqual([third.id, second.id, first.id]);
    expect(eligible.entries.map((row) => row.amount)).toEqual(["0.01", "0.01", "0.00"]);
    expect(eligible.entries[1]).toMatchObject({
      text: "Private invoice project",
      rateParts: [
        { hourlyRate: "9.1234", billableSeconds: 1 },
        { hourlyRate: "18.2345", billableSeconds: 1 },
      ],
    });
    const invoice = await draft(project, [third.id, first.id, second.id]);
    expect(invoice).toMatchObject({
      number: null,
      finalizedAt: null,
      dueDate: null,
      clientName: "Private invoice client",
      projectName: "Private invoice project",
      currency: "EUR",
      total: "0.02",
      lines: [
        {
          sourceEntryId: first.id,
          durationSeconds: 1,
          amount: "0.00",
          rateBreakdown: [{ hourlyRate: "9.1234", billableSeconds: 1, amount: "0.00" }],
        },
        {
          sourceEntryId: second.id,
          durationSeconds: 2,
          amount: "0.01",
          rateBreakdown: [
            { hourlyRate: "9.1234", billableSeconds: 1, amount: "0.01" },
            { hourlyRate: "18.2345", billableSeconds: 1, amount: "0.00" },
          ],
        },
        {
          sourceEntryId: third.id,
          durationSeconds: 1,
          amount: "0.01",
          rateBreakdown: [{ hourlyRate: "18.2345", billableSeconds: 1, amount: "0.01" }],
        },
      ],
    });
    await db.project.update({
      where: { id: project.projectId },
      data: { name: "Changed project", clientId: null },
    });
    await db.client.update({ where: { id: project.clientId }, data: { name: "Changed client" } });
    await rate(project, 3, 4, "200", "EUR");
    const { workspaceId, projectId, cookie } = project;
    await data(
      await apiRequest(
        correctEntry,
        `/workspaces/${workspaceId}/projects/${projectId}/time-entries/${second.id}`,
        {
          method: "PATCH",
          cookie,
          params: { id: workspaceId, projectId, entryId: second.id },
          headers,
          body: JSON.stringify({
            revision: second.revision,
            startsAt: at(1),
            endsAt: at(2),
            billable: false,
          }),
        },
      ),
      200,
    );
    expect(await data(await request(project, GET, "GET", { invoiceId: invoice.id }), 200)).toEqual({
      ...invoice,
      payments: null,
    });
    const finalized = InvoiceItem.parse(await data(await finalize(project, invoice.id), 200));
    expect(finalized).toEqual({ ...invoice, number: "1", finalizedAt: expect.any(String) });
    await db.timeEntry.deleteMany({ where: { id: { in: [first.id, second.id, third.id] } } });
    expect(await data(await request(project, GET, "GET", { invoiceId: invoice.id }), 200)).toEqual({
      ...finalized,
      payments: {
        netPaid: "0.00",
        outstanding: finalized.total,
        status: "unpaid",
        overdue: false,
        history: [],
      },
    });
    expect(await db.invoiceLine.count({ where: { workspaceId, invoiceId: invoice.id } })).toBe(3);
    expect((await discard(project, invoice.id)).status).toBe(409);
    await db.workspace.delete({ where: { id: workspaceId } });
    expect(await db.invoiceLine.count({ where: { workspaceId } })).toBe(0);
  });

  it("rejects invalid selections and uses whole-unit rounding for JPY", async () => {
    const { project, owner } = await setup();
    const another = await setupProject(project.workspaceId, owner.cookie);
    await rate(project, 1, 0, "18", "EUR");
    await rate(project, 2, 5, "1800", "JPY");
    const missing = await entry(project, -1, 1);
    const eur = await entry(project, 1, 2);
    const nonBillable = await entry(project, 2, 3, false);
    const mixed = await entry(project, 4, 6);
    const jpy = await entry(project, 6, 7);
    await rate(another, 1, 0, "25", "EUR");
    const other = await entry(another, 20, 21);

    const result = InvoicePicker.parse(
      await data(await request(project, picker, "GET", { suffix: "/eligible-entries" }), 200),
    );
    expect(result.entries.map(({ id }) => id).sort()).toEqual([eur.id, jpy.id].sort());
    for (const ids of [
      [missing.id],
      [mixed.id],
      [nonBillable.id],
      [other.id],
      [eur.id, jpy.id],
      [randomUUID()],
    ]) {
      expect((await create(project, ids)).status).toBe(409);
    }
    expect((await create(project, [eur.id], another.clientId)).status).toBe(409);
    expect((await create(project, [eur.id, eur.id.toUpperCase()])).status).toBe(400);
    expect((await create(project, [])).status).toBe(400);
    expect(
      (
        await create(
          project,
          Array.from({ length: 101 }, () => randomUUID()),
        )
      ).status,
    ).toBe(400);
    expect(await db.invoice.count()).toBe(0);
    expect(await draft(project, [jpy.id])).toMatchObject({
      currency: "JPY",
      total: "1",
      lines: [
        {
          amount: "1",
          rateBreakdown: [{ hourlyRate: "1800.0000", billableSeconds: 1, amount: "1" }],
        },
      ],
    });
    await db.project.update({ where: { id: project.projectId }, data: { clientId: null } });
    expect((await create(project, [eur.id])).status).toBe(409);
  });

  async function seedPicker(project: Project, count: number) {
    const { workspaceId, projectId } = project;
    const rows = Array.from({ length: count }, () => randomUUID())
      .sort()
      .map((id, index) => ({
        id,
        workspaceId,
        projectId,
        creationKey: randomUUID(),
        startsAt: new Date(at(index + 1)),
        endsAt: new Date(at(index + 2)),
        billable: true,
      }));
    await db.$transaction(async (tx) => {
      await tx.timeEntry.createMany({ data: rows });
      await tx.timeEntryPriceSegment.createMany({
        data: rows.map(({ id, startsAt, endsAt }) => ({
          workspaceId,
          entryId: id,
          startsAt,
          endsAt,
          rateAmount: "0",
          currency: "EUR",
          rateRevision: 1,
        })),
      });
    });
    return rows.map(({ id }) => id).reverse();
  }

  it.each([0, 105])(
    "keeps all 103 entries once after the page boundary moves to second %i",
    async (start) => {
      const { project } = await setup();
      const { workspaceId, projectId, cookie } = project;
      await rate(project, 1, 0, "0", "EUR");
      const ids = await seedPicker(project, 103);
      const read = async (after = "") =>
        InvoicePicker.parse(
          await data(
            await request(project, picker, "GET", {
              suffix: "/eligible-entries" + (after ? "?after=" + after : ""),
            }),
            200,
          ),
        );
      const first = await read();
      expect(first.entries).toHaveLength(100);
      const entryId = ids[99]!;
      expect(first.nextAfter).toBe(entryId);
      await data(
        await apiRequest(
          correctEntry,
          `/workspaces/${workspaceId}/projects/${projectId}/time-entries/${entryId}`,
          {
            method: "PATCH",
            cookie,
            params: { id: workspaceId, projectId, entryId },
            headers,
            body: JSON.stringify({
              revision: 0,
              startsAt: at(start),
              endsAt: at(start + 1),
              billable: true,
            }),
          },
        ),
        200,
      );
      const second = await read(entryId);
      expect(second.nextAfter).toBeNull();
      expect([...first.entries, ...second.entries].map((row) => row.id)).toEqual(ids);
      expect((await read()).entries.map((row) => row.id)).toEqual(ids.slice(0, 100));
    },
  );

  it("bounds and pages the picker without repeating entries", async () => {
    const { project } = await setup();
    await seedPicker(project, 101);
    const first = InvoicePicker.parse(
      await data(await request(project, picker, "GET", { suffix: "/eligible-entries" }), 200),
    );
    expect(first.entries).toHaveLength(100);
    expect(first).toMatchObject({ projectColor: null, projectIcon: null });
    await db.project.update({
      where: { id: project.projectId },
      data: { color: "mint", icon: "orbit" },
    });
    const second = InvoicePicker.parse(
      await data(
        await request(project, picker, "GET", {
          suffix: `/eligible-entries?after=${first.nextAfter}`,
        }),
        200,
      ),
    );
    expect(second.entries).toHaveLength(1);
    expect(second).toMatchObject({ projectColor: "mint", projectIcon: "orbit" });
    expect(second.nextAfter).toBeNull();
    expect(new Set([...first.entries, ...second.entries].map(({ id }) => id)).size).toBe(101);
    const invoice = await draft(
      project,
      first.entries.map(({ id }) => id),
    );
    expect(invoice).toMatchObject({ total: "0.00" });
    const lines = invoice.lines.map(({ sourceEntryId }) => ({
      sourceEntryId,
      text: "🦊".repeat(200),
    }));
    expect((await data(await editLines(project, invoice.id, lines), 200)).lines).toMatchObject(
      lines,
    );
  });

  it("serializes concurrent claims, discards a draft atomically, and blocks direct duplicate claims", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "18", "EUR");
    const source = await entry(project, 0, 1);
    const other = await entry(project, 1, 2);
    const results = await Promise.all([create(project, [source.id]), create(project, [source.id])]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    const saved = await db.invoice.findFirstOrThrow();
    const another = await draft(project, [other.id]);
    await expect(db.$executeRaw`
      INSERT INTO "InvoiceLine"
      SELECT "workspaceId", "sourceEntryId", ${another.id}::uuid, "sourceRevision",
        "startsAt", "endsAt", "durationSeconds", "amount", "rateBreakdown"
      FROM "InvoiceLine" WHERE "invoiceId" = ${saved.id}::uuid
    `).rejects.toMatchObject({
      meta: { driverAdapterError: { cause: { originalCode: "23505" } } },
    });
    await data(await discard(project, saved.id), 200);
    expect(await db.invoiceLine.count({ where: { sourceEntryId: source.id } })).toBe(0);
    expect((await draft(project, [source.id])).id).not.toBe(saved.id);
  });

  it("requires a non-empty rate breakdown that matches the saved duration and line amount", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "3600", "EUR");
    const invoice = await draft(project, [(await entry(project, 0, 1)).id]);
    const segment = { hourlyRate: "3600.0000", billableSeconds: 1, amount: "1.00" };
    for (const breakdown of [
      [],
      segment,
      [{ ...segment, hourlyRate: "3600" }],
      [{ ...segment, billableSeconds: 2 }],
      [{ ...segment, amount: "0.99" }],
    ]) {
      await expect(db.$executeRaw`
        INSERT INTO "InvoiceLine"
        SELECT "workspaceId", ${randomUUID()}::uuid, "invoiceId", "sourceRevision",
          "startsAt", "endsAt", "durationSeconds", "amount", ${JSON.stringify(breakdown)}::jsonb
        FROM "InvoiceLine" WHERE "invoiceId" = ${invoice.id}::uuid
      `).rejects.toMatchObject({
        meta: { driverAdapterError: { cause: { code: "23514" } } },
      });
    }
    await expect(db.$executeRaw`
      UPDATE "InvoiceLine"
      SET "rateBreakdown" = ${JSON.stringify([{ ...segment, hourlyRate: "3601.0000" }])}::jsonb
      WHERE "invoiceId" = ${invoice.id}::uuid
    `).rejects.toMatchObject({
      meta: { driverAdapterError: { cause: { code: "23514" } } },
    });
  });

  it.each([
    ["RepeatableRead", "40001"],
    ["ReadCommitted", "23514"],
  ] as const)(
    "rejects an incorrect total after a concurrent insert at %s",
    async (isolationLevel, code) => {
      const { project } = await setup();
      await rate(project, 1, 0, "3600", "EUR");
      const invoice = await draft(project, [(await entry(project, 0, 1)).id]);
      const additionalSource = randomUUID();

      await expect(
        db.$transaction(
          async (finalizer) => {
            expect(await finalizer.invoiceLine.count({ where: { invoiceId: invoice.id } })).toBe(1);
            // The pool uses a second connection while the finalizer holds its snapshot.
            await db.$executeRaw`
          INSERT INTO "InvoiceLine"
          SELECT "workspaceId", ${additionalSource}::uuid, "invoiceId", "sourceRevision",
            "startsAt", "endsAt", "durationSeconds", "amount", "rateBreakdown"
          FROM "InvoiceLine" WHERE "invoiceId" = ${invoice.id}::uuid
        `;
            await finalizer.$executeRaw`
          UPDATE "Invoice" SET "number" = 1, "finalizedAt" = now() WHERE id = ${invoice.id}::uuid
        `;
          },
          { isolationLevel },
        ),
      ).rejects.toMatchObject({
        meta: { driverAdapterError: { cause: { originalCode: code } } },
      });

      const saved = await db.invoice.findUniqueOrThrow({
        where: { id: invoice.id },
        include: { lines: true },
      });
      expect(saved.number).toBeNull();
      expect(saved.total.toFixed(2)).toBe("1.00");
      expect(saved.lines.map((line) => line.amount.toFixed(2))).toEqual(["1.00", "1.00"]);
    },
  );

  it("allocates numbers by workspace, returns the same finalization on retry and serializes discard with finalize", async () => {
    const { project, owner } = await setup();
    const personal = await db.workspace.findFirstOrThrow({
      where: { ownerId: owner.userId, type: "PERSONAL" },
    });
    const other = await setupProject(personal.id, owner.cookie);
    await rate(project, 1, 0, "36", "EUR");
    await rate(other, 1, 0, "36", "EUR");
    const first = await draft(project, [(await entry(project, 1, 2)).id]);
    const second = await draft(project, [(await entry(project, 2, 3)).id]);
    const third = await draft(project, [(await entry(project, 3, 4)).id]);
    const elsewhere = await draft(other, [(await entry(other, 1, 2)).id]);

    const results = await Promise.all([
      finalize(project, first.id),
      finalize(project, second.id),
      finalize(project, first.id),
      finalize(other, elsewhere.id),
    ]);
    const [a, b, retry, independent] = await Promise.all(
      results.map(async (res) => InvoiceItem.parse(await data(res, 200))),
    );
    expect(a).toEqual(retry);
    expect([a?.number, b?.number].sort()).toEqual(["1", "2"]);
    expect(independent?.number).toBe("1");
    const [fin, del] = await Promise.all([finalize(project, third.id), discard(project, third.id)]);
    expect([
      [200, 409],
      [404, 200],
    ]).toContainEqual([fin.status, del.status]);
    expect(await db.invoiceLine.count({ where: { invoiceId: third.id } })).toBe(fin.ok ? 1 : 0);

    const next = await draft(project, [(await entry(project, 4, 5)).id]);
    await expect(db.$executeRaw`
      UPDATE "Invoice" SET "number" = ${BigInt(a!.number!)}, "finalizedAt" = now() WHERE id = ${next.id}::uuid
    `).rejects.toMatchObject({
      meta: { driverAdapterError: { cause: { originalCode: "23505" } } },
    });
    for (const sql of [
      db.$executeRaw`UPDATE "Invoice" SET "number" = NULL, "finalizedAt" = NULL WHERE id = ${first.id}::uuid`,
      db.$executeRaw`DELETE FROM "Invoice" WHERE id = ${first.id}::uuid`,
      db.$executeRaw`UPDATE "InvoiceLine" SET amount = 0 WHERE "invoiceId" = ${first.id}::uuid`,
      db.$executeRaw`DELETE FROM "InvoiceLine" WHERE "invoiceId" = ${first.id}::uuid`,
    ]) {
      await expect(sql).rejects.toMatchObject({
        meta: { driverAdapterError: { cause: { code: "23514" } } },
      });
    }
  });

  it("withholds financial data and writes from unauthenticated, member and cross-workspace requests", async () => {
    const { project, owner, member, outsider } = await setup();
    await rate(project, 1, 0, "18", "EUR");
    const source = await entry(project, 1, 2);
    const invoice = await draft(project, [source.id]);
    const otherProject = await setupProject(project.workspaceId, owner.cookie);
    expect((await updateDate(otherProject, invoice.id, null)).status).toBe(404);
    expect((await updateDate(project, randomUUID(), null)).status).toBe(404);
    const personal = await db.workspace.findFirstOrThrow({
      where: { ownerId: owner.userId, type: "PERSONAL" },
    });
    const foreign = await setupProject(personal.id, owner.cookie);
    expect((await updateDate(foreign, invoice.id, null)).status).toBe(404);
    expect(
      (await updateDate({ ...project, workspaceId: foreign.workspaceId }, invoice.id, null)).status,
    ).toBe(404);
    expect((await request(otherProject, GET, "GET", { invoiceId: invoice.id })).status).toBe(404);

    for (const [cookie, status] of [
      ["", 401],
      [member.cookie, 403],
      [outsider.cookie, 404],
    ] as const) {
      const responses = await Promise.all([
        request(project, list, "GET", { cookie }),
        updateDate({ ...project, cookie }, invoice.id, "2025-02-01"),
        request(project, picker, "GET", { cookie, suffix: "/eligible-entries" }),
        request(project, GET, "GET", { cookie, invoiceId: invoice.id }),
        request(project, POST, "POST", {
          cookie,
          body: { clientId: project.clientId, entryIds: [source.id] },
        }),
        request(project, PATCH, "PATCH", {
          cookie,
          invoiceId: invoice.id,
          body: { action: "finalize" },
        }),
        request(project, DELETE, "DELETE", {
          cookie,
          invoiceId: invoice.id,
          body: { action: "discard" },
        }),
      ]);
      for (const response of responses) {
        expect(response.status).toBe(status);
        const body = await response.text();
        for (const privateValue of [
          invoice.id,
          source.id,
          invoice.projectName,
          invoice.clientName,
          "sourceEntryId",
          "clientName",
          "total",
        ]) {
          expect(body).not.toContain(privateValue);
        }
      }
    }
    expect(await data(await request(project, GET, "GET", { invoiceId: invoice.id }), 200)).toEqual({
      ...invoice,
      payments: null,
    });
  });
});

describe("Manual invoice payments", () => {
  function paymentInput(amount: string, paymentDate = "2024-02-29") {
    return { requestId: randomUUID(), amount, paymentDate };
  }

  function record(project: Project, invoiceId: string, body: object, cookie = project.cookie) {
    return request(project, postPayment, "POST", { invoiceId, suffix: "/payments", body, cookie });
  }

  function reverse(
    project: Project,
    invoiceId: string,
    paymentId: string,
    cookie = project.cookie,
  ) {
    return request(project, postReversal, "POST", {
      invoiceId,
      paymentId,
      suffix: `/payments/${paymentId}/reversal`,
      body: { action: "reverse" },
      cookie,
    });
  }

  async function detail(project: Project, invoiceId: string) {
    return InvoiceDetailItem.parse(
      await data(await request(project, GET, "GET", { invoiceId }), 200),
    );
  }

  async function makeInvoice(project: Project, second = 0, finalized = true) {
    const source = await entry(project, second, second + 3);
    const invoice = await draft(project, [source.id]);
    if (finalized) await data(await finalize(project, invoice.id), 200);
    return invoice.id;
  }

  it("keeps a finalized invoice unchanged when the Owner changes both names", async () => {
    const { project, owner } = await setup();
    await rate(project, 1, 0, "360", "EUR");
    const invoiceId = await makeInvoice(project);
    const read = async () => data(await request(project, GET, "GET", { invoiceId }), 200);
    const before = await read();
    const id = project.workspaceId;
    const options = {
      method: "PATCH",
      cookie: owner.cookie,
      headers,
      body: JSON.stringify({ name: "New name" }),
    };
    await data(await apiRequest(changeName, "/me", options), 200);
    await data(
      await apiRequest(renameTeam, `/workspaces/${id}`, { ...options, params: { id } }),
      200,
    );
    expect(await read()).toEqual(before);
  });

  it("recalculates overdue after local midnight, a zone change, payments, reversal and Team transfer", async () => {
    const { project, owner, member } = await setup();
    await rate(project, 1, 0, "360", "EUR");
    await setZone(owner.userId, "America/New_York");
    await setZone(member.userId, "Pacific/Pago_Pago");
    const time = controlClock("2025-03-10T03:59:59.999Z");
    const id = await makeInvoice(project, 0, false);
    await data(await updateDate(project, id, "2025-03-09"), 200);
    const final = await data(await finalize(project, id), 200);
    const summary = async () => (await detail(project, id)).payments;
    expect(await summary()).toMatchObject({ status: "unpaid", overdue: false });
    time.now = new Date("2025-03-10T04:00:00.000Z");
    expect(await summary()).toMatchObject({ status: "unpaid", overdue: true });
    await setZone(owner.userId, "Pacific/Pago_Pago");
    expect((await summary())?.overdue).toBe(false);
    await setZone(owner.userId, "UTC");
    await data(await record(project, id, paymentInput("0.10")), 201);
    expect(await summary()).toMatchObject({
      status: "partially_paid",
      overdue: true,
      outstanding: "0.20",
    });
    const full = await data(await record(project, id, paymentInput("0.20")), 201);
    expect(await summary()).toMatchObject({ status: "paid", overdue: false, outstanding: "0.00" });
    await data(await reverse(project, id, full.id), 200);
    expect(await summary()).toMatchObject({
      status: "partially_paid",
      overdue: true,
      outstanding: "0.20",
    });
    const pending = await makeInvoice(project, 4, false);
    const workspaceId = project.workspaceId;
    const target = await db.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId, userId: member.userId } },
      select: { userId: true, membershipVersion: true },
    });
    const transfer = await apiRequest(transferOwnership, `/workspaces/${workspaceId}/members`, {
      method: "PATCH",
      cookie: owner.cookie,
      headers,
      params: { id: workspaceId },
      body: JSON.stringify(target),
    });
    expect(transfer.status).toBe(200);
    expect((await updateDate(project, pending, null)).status).toBe(403);
    expect((await request(project, GET, "GET", { invoiceId: id })).status).toBe(403);
    const next = { ...project, cookie: member.cookie };
    expect(await detail(next, id)).toMatchObject({ ...final, payments: { overdue: false } });
    await data(await updateDate(next, pending, "2025-03-09"), 200);
    expect((await finalize(next, pending)).status).toBe(200);
  });

  it("records a competing payment only after finalization", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "360", "EUR");
    const id = await makeInvoice(project, 0, false);
    await data(await updateDate(project, id, "9999-12-31"), 200);
    const [closed, paid] = await queuedWrites(
      project,
      () => finalize(project, id),
      () => record(project, id, paymentInput("0.30")),
    );
    expect([closed.status, paid.status]).toEqual([200, 201]);
    expect((await detail(project, id)).payments).toMatchObject({ status: "paid", overdue: false });
  });

  describe("database payment guards", () => {
    let runtime: Client;
    let peer: Client;
    let createdRuntime = false;

    async function connectRuntime() {
      const connection = new Client(poolConfig(process.env.TEST_DATABASE_URL!));
      await connection.connect();
      try {
        const { rows } = await connection.query<{ name: string }>(
          "SELECT current_database() AS name",
        );
        assertConnectedToTestDatabase(rows[0]!.name);
        await connection.query("SET ROLE devws_app_runtime; SET statement_timeout = '8s'");
        return connection;
      } catch (error) {
        await connection.end();
        throw error;
      }
    }

    beforeAll(async () => {
      const [database] = await db.$queryRaw<{ name: string; missingRole: boolean }[]>`
        SELECT current_database() AS name, to_regrole('devws_app_runtime') IS NULL AS "missingRole"
      `;
      assertConnectedToTestDatabase(database!.name);
      if (database!.missingRole) {
        // CI applies the migrations before it creates the runtime role.
        await db.$executeRaw`CREATE ROLE devws_app_runtime`;
        createdRuntime = true;
        await db.$executeRaw`GRANT SELECT, DELETE ON "Invoice" TO devws_app_runtime`;
        await db.$executeRaw`GRANT UPDATE ("finalizedAt") ON "Invoice" TO devws_app_runtime`;
        await db.$executeRaw`GRANT SELECT ON "Workspace" TO devws_app_runtime`;
        await db.$executeRaw`
          GRANT SELECT, INSERT ON "InvoicePayment", "InvoicePaymentReversal" TO devws_app_runtime
        `;
      }
      runtime = await connectRuntime();
      peer = await connectRuntime();
    });

    afterAll(async () => {
      await Promise.all([peer?.end(), runtime?.end()]);
      if (createdRuntime) {
        await db.$executeRaw`DROP OWNED BY devws_app_runtime`;
        await db.$executeRaw`DROP ROLE devws_app_runtime`;
      }
    });

    async function insertPayment(
      connection: Client,
      project: Project,
      invoiceId: string,
      amount: string,
      { id = randomUUID(), requestId = randomUUID() }: { id?: string; requestId?: string } = {},
    ) {
      const { rows } = await connection.query<{ id: string }>(
        `INSERT INTO "InvoicePayment" (id, "workspaceId", "invoiceId", "requestId", amount, "paymentDate")
         VALUES ($1, $2, $3, $4, $5, DATE '2024-02-29') RETURNING id`,
        [id, project.workspaceId, invoiceId, requestId, amount],
      );
      return rows[0]!.id;
    }

    async function insertReversal(
      connection: Client,
      project: Project,
      invoiceId: string,
      paymentId: string,
      id: string = randomUUID(),
    ) {
      const { rows } = await connection.query<{ id: string }>(
        `INSERT INTO "InvoicePaymentReversal" (id, "workspaceId", "invoiceId", "paymentId")
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [id, project.workspaceId, invoiceId, paymentId],
      );
      return rows[0]!.id;
    }

    async function waitForPeer() {
      const {
        rows: [holder],
      } = await runtime.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      await expect
        .poll(
          async () => {
            const [blocked] = await db.$queryRaw<{ waiting: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity WHERE ${holder!.pid}::integer = ANY(pg_blocking_pids(pid))
          ) AS waiting
        `;
            return blocked?.waiting;
          },
          { interval: 25, timeout: 5_000 },
        )
        .toBe(true);
    }

    it("gives the runtime only SELECT and INSERT on payments and reversals", async () => {
      const { rows } = await runtime.query(
        `SELECT name, array_agg(privilege ORDER BY privilege)
                 FILTER (WHERE has_table_privilege(name, privilege)) AS privileges
         FROM unnest(ARRAY['"InvoicePayment"', '"InvoicePaymentReversal"', '"InvoicePaymentRecordId"']) AS name
         CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) AS privilege
         GROUP BY name ORDER BY name`,
      );
      expect(rows).toEqual([
        { name: '"InvoicePayment"', privileges: ["INSERT", "SELECT"] },
        { name: '"InvoicePaymentRecordId"', privileges: null },
        { name: '"InvoicePaymentReversal"', privileges: ["INSERT", "SELECT"] },
      ]);
      const { rows: guards } = await runtime.query(
        `SELECT name, has_function_privilege(name, 'EXECUTE') AS "canExecute"
         FROM unnest(ARRAY['assign_invoice_payment_record_id()', 'guard_invoice_payment()']) AS name
         ORDER BY name`,
      );
      expect(guards).toEqual([
        { name: "assign_invoice_payment_record_id()", canExecute: false },
        { name: "guard_invoice_payment()", canExecute: false },
      ]);
    });

    it("rejects a draft payment and preserves payments when invoice deletion fails", async () => {
      const { project } = await setup();
      await rate(project, 1, 0, "1200.0000", "JPY");
      const id = await makeInvoice(project, 0, false);
      await expect(insertPayment(runtime, project, id, "1")).rejects.toMatchObject({
        code: "23514",
        constraint: "InvoicePayment_finalized_invoice_guard",
      });

      await data(await finalize(project, id), 200);
      const paymentId = await insertPayment(runtime, project, id, "1");
      expect((await discard(project, id)).status).toBe(409);
      await expect(
        runtime.query('DELETE FROM "Invoice" WHERE "workspaceId" = $1 AND id = $2', [
          project.workspaceId,
          id,
        ]),
      ).rejects.toMatchObject({ code: "23514", constraint: "Invoice_state_guard" });
      // The invoice state guard permits administrative workspace deletion. The payment FK blocks it.
      await expect(
        db.$executeRaw`DELETE FROM "Workspace" WHERE id = ${project.workspaceId}::uuid`,
      ).rejects.toThrow("InvoicePayment_workspaceId_invoiceId_fkey");
      expect((await detail(project, id)).payments?.history).toMatchObject([{ id: paymentId }]);
    });

    it.each([
      { currency: "EUR", bad: ["0.009", "1.000"], good: "1.00" },
      { currency: "JPY", bad: ["0.01", "1.0"], good: "1" },
    ] as const)(
      "rejects excess $currency scale and reads and reverses a valid payment",
      async ({ currency, bad, good }) => {
        const { project } = await setup();
        await rate(project, 1, 0, "2400.0000", currency);
        const id = await makeInvoice(project);
        for (const amount of bad) {
          await expect(insertPayment(runtime, project, id, amount)).rejects.toMatchObject({
            code: "23514",
            constraint: "InvoicePayment_scale_guard",
          });
        }
        const paymentId = await insertPayment(runtime, project, id, good);
        expect((await detail(project, id)).payments?.history).toMatchObject([
          { id: paymentId, amount: good },
        ]);
        await data(await reverse(project, id, paymentId), 200);
        expect((await detail(project, id)).payments?.history).toHaveLength(2);
      },
    );

    it("rejects a statement that inserts and reverses an overpayment", async () => {
      const { project } = await setup();
      await rate(project, 1, 0, "360.0000", "EUR");
      const id = await makeInvoice(project);
      const paid = await insertPayment(runtime, project, id, "0.30");

      await expect(
        runtime.query(
          `WITH payment AS (
             INSERT INTO "InvoicePayment" (id, "workspaceId", "invoiceId", "requestId", amount, "paymentDate")
             VALUES ($1, $2, $3, $4, 1000.00, DATE '2024-02-29')
             RETURNING id, "workspaceId", "invoiceId"
           )
           INSERT INTO "InvoicePaymentReversal" (id, "workspaceId", "invoiceId", "paymentId")
           SELECT $5, "workspaceId", "invoiceId", id FROM payment`,
          [randomUUID(), project.workspaceId, id, randomUUID(), randomUUID()],
        ),
      ).rejects.toMatchObject({ code: "23514", constraint: "InvoicePayment_balance_guard" });
      expect((await detail(project, id)).payments).toMatchObject({
        netPaid: "0.30",
        overdue: false,
        history: [{ id: paid }],
      });
    });

    it("checks each payment in a multi-row insert and rolls back the full statement", async () => {
      const { project } = await setup();
      await rate(project, 1, 0, "360.0000", "EUR");
      const id = await makeInvoice(project);
      const insert = (lastAmount: string) =>
        runtime.query(
          `INSERT INTO "InvoicePayment" (id, "workspaceId", "invoiceId", "requestId", amount, "paymentDate")
           VALUES ($1, $2, $3, $4, 0.20, DATE '2024-02-29'),
                  ($5, $2, $3, $6, $7, DATE '2024-02-29')`,
          [
            randomUUID(),
            project.workspaceId,
            id,
            randomUUID(),
            randomUUID(),
            randomUUID(),
            lastAmount,
          ],
        );

      await expect(insert("0.20")).rejects.toMatchObject({
        code: "23514",
        constraint: "InvoicePayment_balance_guard",
      });
      expect((await detail(project, id)).payments?.history).toEqual([]);
      await insert("0.10");
      const payments = (await detail(project, id)).payments;
      expect(payments?.netPaid).toBe("0.30");
      expect(payments?.history).toHaveLength(2);
    });

    it.each(["infinity", "10000-01-01"])(
      "replaces an explicit recording time of %s on payments and reversals",
      async (timestamp) => {
        const { project } = await setup();
        await rate(project, 1, 0, "360.0000", "EUR");
        const id = await makeInvoice(project);
        const payment = await runtime.query<{ id: string; usesStatementTime: boolean }>(
          `INSERT INTO "InvoicePayment" (id, "workspaceId", "invoiceId", "requestId", amount, "paymentDate", "recordedAt")
           VALUES ($1, $2, $3, $4, 0.30, DATE '2024-02-29', $5)
           RETURNING id, ("recordedAt" = statement_timestamp()::timestamptz(3)) AS "usesStatementTime"`,
          [randomUUID(), project.workspaceId, id, randomUUID(), timestamp],
        );
        const { id: paymentId } = payment.rows[0]!;
        expect((await detail(project, id)).payments?.history).toMatchObject([{ id: paymentId }]);
        expect(payment.rows).toEqual([{ id: paymentId, usesStatementTime: true }]);

        const reversal = await runtime.query<{ id: string; usesStatementTime: boolean }>(
          `INSERT INTO "InvoicePaymentReversal" (id, "workspaceId", "invoiceId", "paymentId", "recordedAt")
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, ("recordedAt" = statement_timestamp()::timestamptz(3)) AS "usesStatementTime"`,
          [randomUUID(), project.workspaceId, id, paymentId, timestamp],
        );
        const { id: reversalId } = reversal.rows[0]!;
        expect((await detail(project, id)).payments).toMatchObject({
          netPaid: "0.00",
          overdue: false,
          history: [{ id: paymentId }, { id: reversalId, paymentId }],
        });
        expect(reversal.rows).toEqual([{ id: reversalId, usesStatementTime: true }]);
        expect(await data(await reverse(project, id, paymentId), 200)).toMatchObject({
          id: reversalId,
        });
      },
    );

    it("replaces supplied record IDs and checks the request UUID", async () => {
      const { project } = await setup();
      await rate(project, 1, 0, "360.0000", "EUR");
      const id = await makeInvoice(project);
      const invalidIds = [
        "11111111-1111-1111-1111-111111111111",
        "11111111-1111-9111-8111-111111111111",
      ];
      for (const invalidId of invalidIds) {
        await expect(
          insertPayment(runtime, project, id, "0.10", { requestId: invalidId }),
        ).rejects.toMatchObject({
          code: "23514",
          constraint: "InvoicePayment_requestId_check",
        });
        const paymentId = await insertPayment(runtime, project, id, "0.10", { id: invalidId });
        const reversalId = await insertReversal(runtime, project, id, paymentId, invalidId);
        expect(paymentId).not.toBe(invalidId);
        expect(reversalId).not.toBe(invalidId);
        expect(await data(await reverse(project, id, paymentId), 200)).toMatchObject({
          id: reversalId,
        });
      }
    });

    it("accepts the API request UUID forms and returns the saved IDs on retry", async () => {
      const { project } = await setup();
      await rate(project, 1, 0, "360.0000", "EUR");
      const id = await makeInvoice(project);
      const requestIds = [
        "00000000-0000-0000-0000-000000000000",
        "ffffffff-ffff-ffff-ffff-ffffffffffff",
        "11111111-1111-8111-b111-111111111111",
      ];
      for (const requestId of requestIds) {
        const paymentId = await insertPayment(runtime, project, id, "0.10", { requestId });
        const reversalId = await insertReversal(runtime, project, id, paymentId);
        expect(
          await data(await record(project, id, { ...paymentInput("0.10"), requestId }), 201),
        ).toMatchObject({ id: paymentId });
        expect(await data(await reverse(project, id, paymentId), 200)).toMatchObject({
          id: reversalId,
        });
      }
      const payments = (await detail(project, id)).payments;
      expect(payments?.netPaid).toBe("0.00");
      expect(payments?.history).toHaveLength(6);
    });

    async function setupPaymentWorkspaces() {
      const { project, owner } = await setup();
      const other = await setupProject(await createTeamWorkspace(db, owner.userId), owner.cookie);
      await rate(project, 1, 0, "360.0000", "EUR");
      await rate(other, 1, 0, "360.0000", "EUR");
      return {
        project,
        other,
        reversalInvoiceId: await makeInvoice(project),
        paymentInvoiceId: await makeInvoice(other),
      };
    }

    async function expectReversalIdNotFound(
      project: Project,
      invoiceId: string,
      reversalId: string,
    ) {
      const response = await reverse(project, invoiceId, reversalId);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
    }

    it.each(["same invoice", "different invoices", "different workspaces"] as const)(
      "replaces IDs from the other table in both insert orders on %s",
      async (scope) => {
        const { project, other, reversalInvoiceId, paymentInvoiceId } =
          await setupPaymentWorkspaces();
        const target = scope === "different workspaces" ? other : project;
        const targetInvoiceId =
          scope === "different workspaces"
            ? paymentInvoiceId
            : scope === "different invoices"
              ? await makeInvoice(project, 3)
              : reversalInvoiceId;
        const paymentToReverse = await insertPayment(runtime, project, reversalInvoiceId, "0.10");
        const paymentId = await insertPayment(runtime, target, targetInvoiceId, "0.10");
        const reversalId = await insertReversal(
          runtime,
          project,
          reversalInvoiceId,
          paymentToReverse,
          paymentId,
        );
        const nextPaymentId = await insertPayment(runtime, target, targetInvoiceId, "0.10", {
          id: reversalId,
        });

        expect(new Set([paymentToReverse, paymentId, reversalId, nextPaymentId]).size).toBe(4);
        await expectReversalIdNotFound(project, reversalInvoiceId, reversalId);
        await expectReversalIdNotFound(target, targetInvoiceId, reversalId);
      },
    );

    it.each([
      { isolation: "READ COMMITTED", first: "payment" },
      { isolation: "READ COMMITTED", first: "reversal" },
      { isolation: "REPEATABLE READ", first: "payment" },
      { isolation: "REPEATABLE READ", first: "reversal" },
    ] as const)(
      "assigns distinct IDs to concurrent inserts in two workspaces under $isolation with $first first",
      async ({ isolation, first }) => {
        const { project, other, reversalInvoiceId, paymentInvoiceId } =
          await setupPaymentWorkspaces();
        const paymentToReverse = await insertPayment(runtime, project, reversalInvoiceId, "0.10");
        const id = randomUUID();
        const payment = (connection: Client) =>
          insertPayment(connection, other, paymentInvoiceId, "0.10", { id });
        const reversal = (connection: Client) =>
          insertReversal(connection, project, reversalInvoiceId, paymentToReverse, id);
        const [insertFirst, insertSecond] =
          first === "payment" ? [payment, reversal] : [reversal, payment];

        await runtime.query(`BEGIN ISOLATION LEVEL ${isolation}`);
        let firstId: string;
        let secondId: string;
        try {
          firstId = await insertFirst(runtime);
          await peer.query(`BEGIN ISOLATION LEVEL ${isolation}`);
          secondId = await insertSecond(peer);
          await peer.query("COMMIT");
          await runtime.query("COMMIT");
        } finally {
          await runtime.query("ROLLBACK");
          await peer.query("ROLLBACK");
        }

        expect(new Set([id, paymentToReverse, firstId, secondId]).size).toBe(4);
        const [paymentId, reversalId] =
          first === "payment" ? [firstId, secondId] : [secondId, firstId];
        const reservations = await db.invoicePaymentRecordId.findMany();
        expect(reservations.map((record) => record.id).sort()).toEqual(
          [paymentToReverse, paymentId, reversalId].sort(),
        );
        expect((await detail(other, paymentInvoiceId)).payments?.history).toMatchObject([
          { id: paymentId, kind: "payment" },
        ]);
        expect((await detail(project, reversalInvoiceId)).payments?.history).toMatchObject([
          { id: paymentToReverse, kind: "payment" },
          { id: reversalId, paymentId: paymentToReverse, kind: "reversal" },
        ]);
        await expectReversalIdNotFound(project, reversalInvoiceId, reversalId);
        await expectReversalIdNotFound(other, paymentInvoiceId, reversalId);
      },
    );

    it.each(["READ COMMITTED", "REPEATABLE READ"] as const)(
      "rejects a competing payment under %s",
      async (isolation) => {
        const { project } = await setup();
        await rate(project, 1, 0, "360.0000", "EUR");
        const id = await makeInvoice(project);
        await peer.query(`BEGIN ISOLATION LEVEL ${isolation}`);
        await peer.query('SELECT id FROM "Invoice" WHERE id = $1', [id]);
        await runtime.query("BEGIN");
        try {
          await insertPayment(runtime, project, id, "0.20");
          const attempted = insertPayment(peer, project, id, "0.20").catch(
            (error: unknown) => error,
          );
          await waitForPeer();
          await runtime.query("COMMIT");
          expect(await attempted).toMatchObject(
            isolation === "READ COMMITTED"
              ? { code: "23514", constraint: "InvoicePayment_balance_guard" }
              : { code: "40001" },
          );
        } finally {
          await runtime.query("ROLLBACK");
          await peer.query("ROLLBACK");
        }
        await insertPayment(runtime, project, id, "0.10");
        await expect(insertPayment(runtime, project, id, "0.01")).rejects.toMatchObject({
          code: "23514",
          constraint: "InvoicePayment_balance_guard",
        });
        expect((await detail(project, id)).payments).toMatchObject({
          netPaid: "0.30",
          status: "paid",
        });
      },
    );

    it("checks a competing payment after the reversal commits", async () => {
      const { project } = await setup();
      await rate(project, 1, 0, "360.0000", "EUR");
      const id = await makeInvoice(project);
      const paymentId = await insertPayment(runtime, project, id, "0.30");
      let reversalId: string;
      await runtime.query("BEGIN");
      try {
        reversalId = await insertReversal(runtime, project, id, paymentId);
        const attempted = insertPayment(peer, project, id, "0.30").catch((error: unknown) => error);
        await waitForPeer();
        await runtime.query("COMMIT");
        expect(await attempted).toEqual(expect.any(String));
      } finally {
        await runtime.query("ROLLBACK");
      }
      expect((await detail(project, id)).payments).toMatchObject({
        netPaid: "0.30",
        status: "paid",
        history: expect.arrayContaining([
          {
            id: reversalId,
            kind: "reversal",
            paymentId,
            amount: "0.30",
            recordedAt: expect.any(String),
          },
        ]),
      });
    });
  });

  it("calculates exact partial and full payments and returns the original payment on retry", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "360.0000", "EUR");
    const id = await makeInvoice(project);
    expect((await detail(project, id)).payments).toEqual({
      netPaid: "0.00",
      outstanding: "0.30",
      status: "unpaid",
      overdue: false,
      history: [],
    });

    const input = paymentInput("0.1");
    const payment = InvoicePaymentItem.parse(await data(await record(project, id, input), 201));
    expect(payment).toMatchObject({ amount: "0.10", paymentDate: "2024-02-29" });
    expect((await detail(project, id)).payments).toEqual({
      netPaid: "0.10",
      outstanding: "0.20",
      status: "partially_paid",
      overdue: false,
      history: [payment],
    });
    expect((await record(project, id, paymentInput("0.21"))).status).toBe(409);
    expect((await record(project, id, { ...input, amount: "0.11" })).status).toBe(409);
    expect((await record(project, id, { ...input, paymentDate: "2024-03-01" })).status).toBe(409);

    const full = await data(await record(project, id, paymentInput("0.20")), 201);
    expect(await detail(project, id)).toMatchObject({
      total: "0.30",
      payments: { netPaid: "0.30", outstanding: "0.00", status: "paid", history: [payment, full] },
    });
    expect(await data(await record(project, id, { ...input, amount: "0.10" }), 201)).toEqual(
      payment,
    );
    expect((await record(project, id, paymentInput("0.01"))).status).toBe(409);
  });

  it("checks calendar dates, currency precision, zero balances and draft state", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "1200.0000", "JPY");
    const id = await makeInvoice(project);
    for (const amount of ["0", "0.00", "1.0", "0.9", "1.000", "-1", "1e0", "NaN", "1.00 "]) {
      expect((await record(project, id, paymentInput(amount))).status, amount).toBe(400);
    }
    for (const date of [
      "2025-02-29",
      "2024-04-31",
      "2024-13-01",
      "2024-2-29",
      "0000-01-01",
      "2024-01-01T00:00:00Z",
    ]) {
      expect((await record(project, id, paymentInput("1", date))).status, date).toBe(400);
    }
    expect((await record(project, id, { ...paymentInput("1"), currency: "EUR" })).status).toBe(400);
    expect((await record(project, id, { ...paymentInput("1"), amount: 1 })).status).toBe(400);
    expect(await data(await record(project, id, paymentInput("1")), 201)).toMatchObject({
      amount: "1",
    });
    expect((await detail(project, id)).payments).toMatchObject({ netPaid: "1", status: "paid" });

    await rate(project, 2, 3, "0.0000", "EUR");
    const zero = await makeInvoice(project, 3);
    expect((await detail(project, zero)).payments).toEqual({
      netPaid: "0.00",
      outstanding: "0.00",
      status: "paid",
      overdue: false,
      history: [],
    });
    expect((await record(project, zero, paymentInput("0.001"))).status).toBe(400);
    expect((await record(project, zero, paymentInput("0.01"))).status).toBe(409);
    const draftId = await makeInvoice(project, 6, false);
    expect((await detail(project, draftId)).payments).toBeNull();
    expect((await record(project, draftId, paymentInput("0.01"))).status).toBe(409);
    expect((await reverse(project, draftId, randomUUID())).status).toBe(409);
  });

  it("serializes concurrent payments and reversals and accepts a replacement after reversal", async () => {
    const { project } = await setup();
    await rate(project, 1, 0, "360.0000", "EUR");
    const id = await makeInvoice(project);
    const inputs = [paymentInput("0.20"), paymentInput("0.20")];
    const attempts = await Promise.all(inputs.map((input) => record(project, id, input)));
    expect(attempts.map((res) => res.status).sort()).toEqual([201, 409]);
    const winner = attempts.findIndex((res) => res.status === 201);
    const payment = InvoicePaymentItem.parse(await data(attempts[winner]!, 201));
    const reversals = await Promise.all([
      reverse(project, id, payment.id),
      reverse(project, id, payment.id),
    ]);
    const [reversal, retry] = await Promise.all(
      reversals.map(async (res) => InvoicePaymentReversalItem.parse(await data(res, 200))),
    );
    expect(retry).toEqual(reversal);
    expect(reversal).toMatchObject({ paymentId: payment.id, amount: "0.20" });
    expect((await reverse(project, id, reversal!.id)).status).toBe(404);
    expect((await detail(project, id)).payments).toEqual({
      netPaid: "0.00",
      outstanding: "0.30",
      status: "unpaid",
      overdue: false,
      history: [payment, reversal],
    });
    expect(await data(await record(project, id, inputs[winner]!), 201)).toEqual(payment);

    const replacement = paymentInput("0.30");
    const duplicates = await Promise.all([
      record(project, id, replacement),
      record(project, id, replacement),
    ]);
    const [first, second] = await Promise.all(duplicates.map((res) => data(res, 201)));
    expect(first).toEqual(second);
    expect((await detail(project, id)).payments).toEqual({
      netPaid: "0.30",
      outstanding: "0.00",
      status: "paid",
      overdue: false,
      history: [payment, reversal, first],
    });
  });

  it("keeps payment data owner-only and scopes reversal targets to the invoice and workspace", async () => {
    const { project, member, outsider } = await setup();
    await rate(project, 1, 0, "360.0000", "EUR");
    const id = await makeInvoice(project);
    const other = await makeInvoice(project, 3);
    const payment = InvoicePaymentItem.parse(
      await data(await record(project, id, paymentInput("0.13")), 201),
    );
    const secondWorkspace = await createTeamWorkspace(db, outsider.userId, []);
    const otherProject = await setupProject(secondWorkspace, outsider.cookie);
    await rate(otherProject, 1, 0, "360.0000", "EUR");
    const crossWorkspace = await makeInvoice(otherProject);

    for (const [cookie, status] of [
      ["", 401],
      [member.cookie, 403],
      [outsider.cookie, 404],
    ] as const) {
      const responses = [
        await request(project, GET, "GET", { invoiceId: id, cookie }),
        await record(project, id, paymentInput("0.01"), cookie),
        await reverse(project, id, payment.id, cookie),
      ];
      for (const res of responses) {
        expect(res.status).toBe(status);
        expect(await res.text()).not.toMatch(/2024-02-29|0\.13|recordedAt|netPaid|outstanding/);
      }
    }
    expect((await reverse(project, other, payment.id)).status).toBe(404);
    expect((await reverse(otherProject, crossWorkspace, payment.id)).status).toBe(404);
    expect((await detail(project, id)).payments?.history).toEqual([payment]);
  });
});
