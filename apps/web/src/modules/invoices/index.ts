import "server-only";
import {
  INVOICE_ENTRY_LIMIT,
  InvoiceIdParams,
  InvoiceRateBreakdown,
  ProjectIdParams,
  type CreateInvoiceInput,
  type InvoiceItem,
  type PatchInvoiceInput,
  type RecordInvoicePaymentInput,
} from "@devws/contracts";
import {
  projectCurrencyMinorUnitDigits,
  type ProjectCurrency,
} from "@devws/contracts/project-values";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { isUniqueViolation } from "@/lib/prisma-errors";
import {
  formatMinorUnits,
  parseDecimalUnits,
  roundEarningsMinorUnits,
} from "@/modules/finance/summary-totals";
import {
  lockTimeProject,
  lockWorkspaceForTimeWrite,
  timeWriteTransaction,
} from "@/modules/time-tracking/locks";
import type { Principal } from "@/modules/workspaces/authorization";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";
import { invoiceClock, isPastDueDate } from "./clock";
import { readInvoicePayments, saveInvoicePayment, saveInvoicePaymentReversal } from "./payments";

type Scope = { workspaceId: string; projectId: string };
const readTransaction = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };
const listLimit = 20;
const lineOrder = [
  { startsAt: "asc" },
  { sourceEntryId: "asc" },
] satisfies Prisma.InvoiceLineOrderByWithRelationInput[];
const withLines = { lines: { orderBy: lineOrder } };
type Invoice = Prisma.InvoiceGetPayload<{ include: typeof withLines }>;

async function authorize(
  db: Prisma.TransactionClient,
  principal: Principal,
  requested: Scope,
  write = false,
) {
  const { workspaceId } = await requireWorkspaceOwner(db, principal, requested.workspaceId, write);
  if (!ProjectIdParams.shape.projectId.safeParse(requested.projectId).success) {
    throw new ApiError("NOT_FOUND");
  }
  if (write) await lockWorkspaceForTimeWrite(db, workspaceId);
  return { workspaceId, projectId: requested.projectId };
}

async function getProject(db: Prisma.TransactionClient, scope: Scope) {
  const project = await db.project.findUnique({
    where: { workspaceId_id: { workspaceId: scope.workspaceId, id: scope.projectId } },
    select: { name: true, client: { select: { id: true, name: true } } },
  });
  if (!project) throw new ApiError("NOT_FOUND");
  return project;
}

async function findInvoice(db: Prisma.TransactionClient, scope: Scope, id: string) {
  if (!InvoiceIdParams.shape.invoiceId.safeParse(id).success) throw new ApiError("NOT_FOUND");
  const invoice = await db.invoice.findUnique({ where: { ...scope, id }, include: withLines });
  if (!invoice) throw new ApiError("NOT_FOUND");
  return invoice;
}

function interval(row: { startsAt: Date; endsAt: Date; durationSeconds: bigint }) {
  return {
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    durationSeconds: Number(row.durationSeconds),
  };
}

function toListItem(row: Omit<Invoice, "lines">) {
  return {
    id: row.id,
    projectId: row.projectId,
    projectName: row.projectName,
    clientId: row.clientId,
    clientName: row.clientName,
    currency: row.currency,
    number: row.number?.toString() ?? null,
    createdAt: row.createdAt.toISOString(),
    finalizedAt: row.finalizedAt?.toISOString() ?? null,
    dueDate: row.dueDate?.toISOString().slice(0, 10) ?? null,
    total: row.total.toFixed(projectCurrencyMinorUnitDigits(row.currency)),
  };
}

function toItem({ lines, ...row }: Invoice): InvoiceItem {
  const digits = projectCurrencyMinorUnitDigits(row.currency);
  return {
    ...toListItem(row),
    lines: lines.map((line) => ({
      ...interval(line),
      sourceEntryId: line.sourceEntryId,
      sourceRevision: line.sourceRevision,
      text: line.text,
      amount: line.amount.toFixed(digits),
      rateBreakdown: InvoiceRateBreakdown.parse(line.rateBreakdown),
    })),
  };
}

interface EligibleEntry {
  id: string;
  revision: number;
  taskTitle: string | null;
  startsAt: Date;
  endsAt: Date;
  durationSeconds: bigint;
  currency: ProjectCurrency;
  rateSegments: { hourlyRate: string; billableSeconds: number }[];
}

// Timer entries inherit their task from the completed session. Keep both joins
// inside the authorized project, including archived tasks and former members' work.
const taskJoins = Prisma.sql`
  LEFT JOIN "CompletedTimerSession" session
    ON session."workspaceId" = e."workspaceId" AND session."projectId" = e."projectId"
    AND session.id = e."completedSessionId"
  LEFT JOIN "Task" task
    ON task."workspaceId" = e."workspaceId" AND task."projectId" = e."projectId"
    AND task.id = coalesce(session."taskId", e."taskId")
`;

function defaultLineText(title: string | null | undefined, projectName: string) {
  const text = title?.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();
  return text && /[^\s\p{Cf}]/u.test(text)
    ? text
    : projectName.replace(/[\u2028\u2029]+/gu, " ").trim();
}

function eligibleEntries(
  db: Prisma.TransactionClient,
  scope: Scope,
  selection: { ids: string[] } | { after: string | undefined },
) {
  const filter =
    "ids" in selection
      ? Prisma.sql`AND e.id IN (${Prisma.join(selection.ids.map((id) => Prisma.sql`${id}::uuid`))})`
      : selection.after
        ? Prisma.sql`AND e.id < ${selection.after}::uuid`
        : Prisma.empty;
  const order =
    "ids" in selection
      ? Prisma.sql`ORDER BY e."startsAt", e.id`
      : Prisma.sql`ORDER BY e.id DESC LIMIT ${INVOICE_ENTRY_LIMIT + 1}`;
  return db.$queryRaw<EligibleEntry[]>`
    SELECT e.id, e.revision, e."startsAt", e."endsAt", price."durationSeconds",
           price.currency, price."rateSegments",
           ${"ids" in selection ? Prisma.sql`task.title` : Prisma.sql`NULL`} AS "taskTitle"
    FROM "TimeEntry" e
    ${"ids" in selection ? taskJoins : Prisma.empty}
    JOIN LATERAL (
      SELECT min(s.currency::text) AS currency,
             sum(extract(epoch FROM s."endsAt" - s."startsAt"))::bigint AS "durationSeconds",
             jsonb_agg(jsonb_build_object(
               'hourlyRate', s."rateAmount"::text,
               'billableSeconds', extract(epoch FROM s."endsAt" - s."startsAt")::bigint
             ) ORDER BY s."startsAt") AS "rateSegments"
      FROM "TimeEntryPriceSegment" s
      WHERE s."workspaceId" = e."workspaceId" AND s."entryId" = e.id
      HAVING count(*) = count(s."rateAmount")
         AND min(s.currency::text) = max(s.currency::text)
         AND range_agg(tstzrange(s."startsAt", s."endsAt", '[)')) = tstzmultirange(tstzrange(e."startsAt", e."endsAt", '[)'))
         AND sum(s."endsAt" - s."startsAt") = e."endsAt" - e."startsAt"
    ) price ON true
    WHERE e."workspaceId" = ${scope.workspaceId}::uuid AND e."projectId" = ${scope.projectId}::uuid
      AND e.billable IS TRUE
      AND NOT EXISTS (
        SELECT 1 FROM "InvoiceLine" l WHERE l."workspaceId" = e."workspaceId" AND l."sourceEntryId" = e.id
      )
      ${filter}
    ${order}
  `;
}

function invalidPageBoundary() {
  return new ApiError("VALIDATION_ERROR", {
    details: [{ path: ["after"], code: "invalid_cursor" }],
  });
}

export function listInvoices(principal: Principal, requested: Scope, after?: string) {
  return getDb().$transaction(async (db) => {
    const scope = await authorize(db, principal, requested);
    await getProject(db, scope);
    if (
      after &&
      !(await db.invoice.findUnique({ where: { ...scope, id: after }, select: { id: true } }))
    ) {
      throw invalidPageBoundary();
    }
    const rows = await db.invoice.findMany({
      where: { ...scope, ...(after ? { id: { lt: after } } : {}) },
      orderBy: { id: "desc" },
      take: listLimit + 1,
    });
    const items = rows.slice(0, listLimit).map(toListItem);
    return {
      items,
      pagination: { nextCursor: rows.length > listLimit ? (items.at(-1)?.id ?? null) : null },
    };
  }, readTransaction);
}

export function getInvoicePicker(principal: Principal, requested: Scope, after?: string) {
  return getDb().$transaction(async (db) => {
    const scope = await authorize(db, principal, requested);
    const { name, client } = await getProject(db, scope);
    if (
      after &&
      !(await db.timeEntry.findUnique({ where: { ...scope, id: after }, select: { id: true } }))
    ) {
      throw invalidPageBoundary();
    }
    const rows = client ? await eligibleEntries(db, scope, { after }) : [];
    const entries = rows.slice(0, INVOICE_ENTRY_LIMIT).map((row) => ({
      id: row.id,
      currency: row.currency,
      ...interval(row),
    }));
    return {
      projectName: name,
      client,
      entries,
      nextAfter: rows.length > INVOICE_ENTRY_LIMIT ? (entries.at(-1)?.id ?? null) : null,
    };
  }, readTransaction);
}

export function getInvoice(principal: Principal, requested: Scope, id: string) {
  return getDb().$transaction(async (db) => {
    const scope = await authorize(db, principal, requested);
    return toItem(await findInvoice(db, scope, id));
  }, readTransaction);
}

export function getInvoiceDetail(principal: Principal, requested: Scope, id: string) {
  return getDb().$transaction(async (db) => {
    const scope = await authorize(db, principal, requested);
    const invoice = await findInvoice(db, scope, id);
    return {
      ...toItem(invoice),
      payments: await readInvoicePayments(db, invoice, principal.userId),
    };
  }, readTransaction);
}

function writePayment<Result>(
  principal: Principal,
  requested: Scope,
  id: string,
  save: (db: Prisma.TransactionClient, invoice: Invoice) => Promise<Result>,
) {
  return getDb().$transaction(async (db) => {
    const scope = await authorize(db, principal, requested, true);
    const invoice = await findInvoice(db, scope, id);
    if (!invoice.finalizedAt) throw new ApiError("CONFLICT");
    // Take the same row lock as the payment guards before reading the payment records.
    await db.$queryRaw`
      SELECT id FROM "Invoice"
      WHERE "workspaceId" = ${scope.workspaceId}::uuid AND id = ${id}::uuid
      FOR NO KEY UPDATE
    `;
    return save(db, invoice);
  }, timeWriteTransaction);
}

export function recordInvoicePayment(
  principal: Principal,
  requested: Scope,
  id: string,
  input: RecordInvoicePaymentInput,
) {
  return writePayment(principal, requested, id, (db, invoice) =>
    saveInvoicePayment(db, invoice, input),
  );
}

export function reverseInvoicePayment(
  principal: Principal,
  requested: Scope,
  id: string,
  paymentId: string,
) {
  return writePayment(principal, requested, id, (db, invoice) =>
    saveInvoicePaymentReversal(db, invoice, paymentId),
  );
}

export async function createInvoice(
  principal: Principal,
  requested: Scope,
  input: CreateInvoiceInput,
) {
  try {
    return await getDb().$transaction(async (db) => {
      const scope = await authorize(db, principal, requested, true);
      await lockTimeProject(db, scope.workspaceId, scope.projectId);
      const project = await getProject(db, scope);
      if (!project.client || project.client.id !== input.clientId) throw new ApiError("CONFLICT");

      const entries = await eligibleEntries(db, scope, { ids: input.entryIds });
      const currency = entries[0]?.currency;
      if (
        !currency ||
        entries.length !== input.entryIds.length ||
        entries.some((entry) => entry.currency !== currency)
      ) {
        throw new ApiError("CONFLICT");
      }

      // Use the rounded running total for each segment. The segment and line amounts add up.
      let numerator = 0n;
      let rounded = 0n;
      const lines = entries.map((entry) => {
        const beforeLine = rounded;
        const rateBreakdown = entry.rateSegments.map((segment) => {
          const rateUnits = parseDecimalUnits(segment.hourlyRate, 4);
          numerator += rateUnits * BigInt(segment.billableSeconds);
          const next = roundEarningsMinorUnits(numerator, currency);
          const amount = formatMinorUnits(next - rounded, currency);
          rounded = next;
          return { ...segment, amount };
        });
        return {
          sourceEntryId: entry.id,
          sourceRevision: entry.revision,
          text: defaultLineText(entry.taskTitle, project.name),
          startsAt: entry.startsAt,
          endsAt: entry.endsAt,
          durationSeconds: entry.durationSeconds,
          amount: formatMinorUnits(rounded - beforeLine, currency),
          rateBreakdown,
        };
      });
      const invoice = await db.invoice.create({
        data: {
          ...scope,
          clientId: project.client.id,
          dueDate: input.dueDate ? new Date(input.dueDate) : null,
          projectName: project.name,
          clientName: project.client.name,
          currency,
          total: formatMinorUnits(rounded, currency),
          lines: { createMany: { data: lines } },
        },
        include: withLines,
      });
      return toItem(invoice);
    }, timeWriteTransaction);
  } catch (error) {
    if (isUniqueViolation(error, "InvoiceLine_pkey")) throw new ApiError("CONFLICT");
    throw error;
  }
}

export function patchInvoice(
  principal: Principal,
  requested: Scope,
  id: string,
  input: PatchInvoiceInput,
) {
  return getDb().$transaction(async (db) => {
    const scope = await authorize(db, principal, requested, true);
    const invoice = await findInvoice(db, scope, id);
    if (input.action === "update") {
      if (invoice.number !== null) throw new ApiError("CONFLICT");
      if (input.dueDate !== undefined) {
        const dueDate = input.dueDate ? new Date(input.dueDate) : null;
        await db.invoice.update({
          where: { ...scope, id },
          data: { dueDate },
          select: { id: true },
        });
        invoice.dueDate = dueDate;
      }
      if (input.lines) {
        const resets = input.lines.filter((line) => line.text === null);
        const sources = resets.length
          ? await db.$queryRaw<{ id: string; title: string | null }[]>`
          SELECT e.id, task.title FROM "TimeEntry" e ${taskJoins}
          WHERE e."workspaceId" = ${scope.workspaceId}::uuid AND e."projectId" = ${scope.projectId}::uuid
            AND e.id IN (${Prisma.join(resets.map((line) => Prisma.sql`${line.sourceEntryId}::uuid`))})
        `
          : [];
        const titles = new Map(sources.map((row) => [row.id, row.title]));
        const edits = input.lines.map(({ sourceEntryId, text }) => {
          const value = text ?? defaultLineText(titles.get(sourceEntryId), invoice.projectName);
          return Prisma.sql`(${sourceEntryId}::uuid, ${value}::text)`;
        });
        const changed = await db.$queryRaw<{ sourceEntryId: string; text: string }[]>`
          UPDATE "InvoiceLine" line
          SET "text" = edit.value
          FROM (VALUES ${Prisma.join(edits)}) AS edit(id, value)
          WHERE line."workspaceId" = ${scope.workspaceId}::uuid AND line."invoiceId" = ${id}::uuid
            AND line."sourceEntryId" = edit.id
          RETURNING line."sourceEntryId", line."text"
        `;
        if (changed.length !== edits.length) throw new ApiError("CONFLICT");
        const texts = new Map(changed.map((row) => [row.sourceEntryId, row.text]));
        for (const line of invoice.lines) line.text = texts.get(line.sourceEntryId) ?? line.text;
      }
      return toItem(invoice);
    }
    if (invoice.number !== null) return toItem(invoice);

    const clock = await invoiceClock(db, principal.userId, "finalize");
    if (invoice.dueDate && isPastDueDate(invoice.dueDate, clock)) {
      throw new ApiError("CONFLICT", { details: [{ path: ["dueDate"], code: "due_date_past" }] });
    }

    // Every finalization holds the workspace row lock before reading this unique index.
    const [allocation] = await db.$queryRaw<{ number: bigint }[]>`
      SELECT coalesce(max("number"), 0) + 1 AS "number"
      FROM "Invoice" WHERE "workspaceId" = ${scope.workspaceId}::uuid
    `;
    if (!allocation) throw new Error("Missing invoice number allocation.");
    return toItem(
      await db.invoice.update({
        where: { ...scope, id },
        data: { number: allocation.number, finalizedAt: clock.now },
        include: withLines,
      }),
    );
  }, timeWriteTransaction);
}

export function discardInvoice(principal: Principal, requested: Scope, id: string) {
  return getDb().$transaction(async (db) => {
    const scope = await authorize(db, principal, requested, true);
    const invoice = await findInvoice(db, scope, id);
    if (invoice.number !== null) throw new ApiError("CONFLICT");
    await db.invoice.delete({ where: { ...scope, id } });
    return { id };
  }, timeWriteTransaction);
}
