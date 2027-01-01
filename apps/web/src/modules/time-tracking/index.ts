import "server-only";
import {
  DEFAULT_PAGE_LIMIT,
  TimeEntryIdParams,
  type CreateTimeEntryInput,
  type ListTimeEntriesQuery,
  type TimeEntryItem,
  type TimeEntryDetail,
  type CorrectedTimeEntry,
  type UpdateTimeEntryInput,
} from "@devws/contracts";
import { MAX_TIME_ENTRY_REVISION } from "@devws/contracts/time-entry-values";
import type { Prisma } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { invoiceMarkers } from "@/modules/invoices/markers";
import { ownerRead } from "@/modules/finance/owner-read";
import { getDb } from "@/lib/db";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { correctEntryPrices, saveBillableEntryPrices } from "@/modules/finance/pricing";
import type { Principal } from "@/modules/workspaces/authorization";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";
import { lockTimeProject, lockWorkspaceForTimeWrite, timeWriteTransaction } from "./locks";
import { workDetails } from "./work-details";

type ProjectScope = { workspaceId: string; projectId: string };
type EntryKey = ProjectScope & { id: string };
type Interval = { startsAt: Date; endsAt: Date };

const entryFields = {
  taskId: true,
  description: true,
  id: true,
  startsAt: true,
  endsAt: true,
  billable: true,
  revision: true,
  createdAt: true,
  updatedAt: true,
} as const;
type EntryRow = Prisma.TimeEntryGetPayload<{ select: typeof entryFields }>;
const entryReadFields = {
  ...entryFields,
  completedSessionId: true,
  timerUserId: true,
  _count: { select: { priceSegments: { where: { rateAmount: null } } } },
} as const;

async function requireEntryScope(
  db: Prisma.TransactionClient,
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  lockTeam = false,
): Promise<ProjectScope> {
  const { workspaceId } = await requireWorkspaceOwner(
    db,
    principal,
    requestedWorkspaceId,
    lockTeam,
  );
  return entryScope(workspaceId, projectId);
}

function entryScope(workspaceId: string, projectId: string): ProjectScope {
  if (!TimeEntryIdParams.shape.projectId.safeParse(projectId).success) {
    throw new ApiError("NOT_FOUND");
  }
  return { workspaceId, projectId };
}

function entryKey(scope: ProjectScope, id: string): EntryKey {
  if (!TimeEntryIdParams.shape.entryId.safeParse(id).success) throw new ApiError("NOT_FOUND");
  return { ...scope, id };
}

function toEntryItem(row: EntryRow, hasMissingRate: boolean): TimeEntryItem {
  return {
    id: row.id,
    taskId: row.taskId,
    description: row.description,
    startsAt: row.startsAt.toISOString().replace(".000Z", "Z"),
    endsAt: row.endsAt.toISOString().replace(".000Z", "Z"),
    durationSeconds: (row.endsAt.getTime() - row.startsAt.getTime()) / 1000,
    billable: row.billable,
    hasMissingRate: row.billable === true && hasMissingRate,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function intervalFrom({ startsAt, endsAt }: Pick<CreateTimeEntryInput, "startsAt" | "endsAt">) {
  return { startsAt: new Date(startsAt), endsAt: new Date(endsAt) };
}

async function lockTimeEntryScope(
  transaction: Prisma.TransactionClient,
  { workspaceId, projectId }: ProjectScope,
) {
  await lockWorkspaceForTimeWrite(transaction, workspaceId);
  return lockTimeProject(transaction, workspaceId, projectId);
}

async function checkInterval(
  transaction: Prisma.TransactionClient,
  workspaceId: string,
  { startsAt, endsAt }: Interval,
  timerUserId: string | null,
  excludeId?: string,
) {
  const [clock] = await transaction.$queryRaw<{ passed: boolean }[]>`
    SELECT ${endsAt.toISOString()}::timestamptz <= clock_timestamp() AS "passed"
  `;
  if (!clock?.passed) {
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["endsAt"], code: "future_timestamp" }],
    });
  }
  // Use half-open intervals. Archived projects are included.
  const overlap = await transaction.timeEntry.findFirst({
    where: {
      workspaceId,
      timerUserId,
      startsAt: { lt: endsAt },
      endsAt: { gt: startsAt },
      ...(excludeId === undefined ? {} : { id: { not: excludeId } }),
    },
    select: { id: true },
  });
  if (overlap) throw new ApiError("CONFLICT", { details: [{ path: [], code: "overlap" }] });

  const starts = startsAt.toISOString();
  const ends = endsAt.toISOString();
  const [timer] =
    timerUserId === null
      ? await transaction.$queryRaw<{ overlap: boolean }[]>`
        SELECT "time_entry_overlaps_project_timer"(
          ${workspaceId}::uuid, ${starts}::timestamptz, ${ends}::timestamptz
        ) AS "overlap"
      `
      : await transaction.$queryRaw<{ overlap: boolean }[]>`
        SELECT "time_entry_overlaps_team_project_timer"(
          ${workspaceId}::uuid, ${timerUserId}::uuid, ${starts}::timestamptz, ${ends}::timestamptz
        ) AS "overlap"
      `;
  if (timer?.overlap) {
    throw new ApiError("CONFLICT", { details: [{ path: [], code: "timer_overlap" }] });
  }
}

async function findEntry(db: Pick<Prisma.TransactionClient, "timeEntry">, key: EntryKey) {
  const row = await db.timeEntry.findUnique({ where: key, select: entryReadFields });
  if (!row) throw new ApiError("NOT_FOUND");
  return row;
}

export async function listTimeEntries(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  query: ListTimeEntriesQuery,
) {
  return ownerRead(principal, requestedWorkspaceId, async (db, workspaceId) => {
    const scope = entryScope(workspaceId, projectId);
    const project = await db.project.findUnique({
      where: { workspaceId_id: { workspaceId: scope.workspaceId, id: scope.projectId } },
      select: { id: true },
    });
    if (!project) throw new ApiError("NOT_FOUND");

    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
    let boundary: Prisma.TimeEntryWhereInput = {};
    if (after !== undefined) {
      const cursor = await db.timeEntry.findUnique({
        where: { ...scope, id: after },
        select: { startsAt: true },
      });
      if (!cursor) {
        throw new ApiError("VALIDATION_ERROR", {
          details: [{ path: ["cursor"], code: "invalid_cursor" }],
        });
      }
      boundary = {
        OR: [
          { startsAt: { lt: cursor.startsAt } },
          { startsAt: cursor.startsAt, id: { lt: after } },
        ],
      };
    }

    const rows = await db.timeEntry.findMany({
      where: { ...scope, ...boundary },
      orderBy: [{ startsAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      select: entryReadFields,
    });
    const markers = await invoiceMarkers(
      db,
      workspaceId,
      rows.map((r) => r.id),
    );
    const items = rows.slice(0, limit).map((row) => ({
      ...toEntryItem(row, row._count.priceSegments > 0),
      invoice: markers.get(row.id) ?? null,
    }));
    const last = items.at(-1);
    return {
      items,
      pagination: { nextCursor: last && rows.length > limit ? encodeCursor(last.id) : null },
    };
  });
}

export async function getTimeEntry(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  id: string,
): Promise<TimeEntryDetail> {
  return ownerRead(principal, requestedWorkspaceId, async (db, workspaceId) => {
    const scope = entryScope(workspaceId, projectId);
    const row = await findEntry(db, entryKey(scope, id));
    const markers = await invoiceMarkers(db, workspaceId, [row.id]);
    return {
      ...toEntryItem(row, row._count.priceSegments > 0),
      invoice: markers.get(row.id) ?? null,
      sessionId: row.completedSessionId,
    };
  });
}

export async function createTimeEntry(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  input: CreateTimeEntryInput,
): Promise<TimeEntryItem> {
  const interval = intervalFrom(input);
  try {
    return await getDb().$transaction(async (transaction) => {
      const scope = await requireEntryScope(
        transaction,
        principal,
        requestedWorkspaceId,
        projectId,
        true,
      );
      const project = await lockTimeEntryScope(transaction, scope);
      if (project.archivedAt !== null)
        throw new ApiError("CONFLICT", { details: [{ path: [], code: "project_archived" }] });
      const creationKey = input.creationKey;
      const existing = await transaction.timeEntry.findUnique({
        where: { workspaceId_projectId_creationKey: { ...scope, creationKey } },
        select: { id: true },
      });
      if (existing) throw new ApiError("CONFLICT");
      await checkInterval(transaction, scope.workspaceId, interval, null);
      const billable = input.billable ?? false;
      const row = await transaction.timeEntry.create({
        data: {
          ...scope,
          ...interval,
          creationKey,
          billable,
          ...(await workDetails(transaction, scope, input)),
        },
        select: entryFields,
      });
      const hasMissingRate = billable && (await saveBillableEntryPrices(transaction, scope, [row]));
      return toEntryItem(row, hasMissingRate);
    }, timeWriteTransaction);
  } catch (error) {
    if (isUniqueViolation(error, "TimeEntry_workspaceId_projectId_creationKey_key")) {
      throw new ApiError("CONFLICT");
    }
    throw error;
  }
}

export async function updateTimeEntry(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  id: string,
  input: UpdateTimeEntryInput,
): Promise<CorrectedTimeEntry> {
  const interval = intervalFrom(input);
  return getDb().$transaction(async (transaction) => {
    const scope = await requireEntryScope(
      transaction,
      principal,
      requestedWorkspaceId,
      projectId,
      true,
    );
    const key = entryKey(scope, id);
    const project = await lockTimeEntryScope(transaction, scope);
    const row = await findEntry(transaction, key);
    if (project.archivedAt !== null || row.revision !== input.revision) {
      throw new ApiError("CONFLICT");
    }
    if (row.completedSessionId && (input.taskId !== undefined || input.description !== undefined)) {
      throw new ApiError("CONFLICT", { details: [{ path: [], code: "session_entry_details" }] });
    }
    const details = await workDetails(transaction, scope, input, row);
    await checkInterval(transaction, scope.workspaceId, interval, row.timerUserId, id);
    const billable = input.billable ?? row.billable;
    if (
      row.startsAt.getTime() === interval.startsAt.getTime() &&
      row.endsAt.getTime() === interval.endsAt.getTime() &&
      row.taskId === details.taskId &&
      row.description === details.description &&
      row.billable === billable
    ) {
      return {
        ...toEntryItem(row, row._count.priceSegments > 0),
        sessionId: row.completedSessionId,
      };
    }
    if (row.revision === MAX_TIME_ENTRY_REVISION) throw new ApiError("CONFLICT");
    const [updated] = await transaction.timeEntry.updateManyAndReturn({
      where: { ...key, revision: input.revision },
      data: { ...interval, ...details, billable, revision: { increment: 1 } },
      select: entryFields,
    });
    if (!updated) throw new ApiError("CONFLICT");
    const hasMissingRate = await correctEntryPrices(transaction, scope, updated, row);
    return { ...toEntryItem(updated, hasMissingRate), sessionId: row.completedSessionId };
  }, timeWriteTransaction);
}
