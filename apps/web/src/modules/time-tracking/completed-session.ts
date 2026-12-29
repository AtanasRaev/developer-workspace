import "server-only";
import { projectDisplay, projectDisplaySelect } from "@/modules/projects/display";
import type {
  CompletedTimerSessionDetail,
  ProjectCurrency,
  UpdateCompletedTimerSessionInput,
} from "@devws/contracts";
import { MAX_TIME_ENTRY_REVISION } from "@devws/contracts/time-entry-values";
import { Prisma } from "@/generated/prisma/client";
import { invoiceMarkers } from "@/modules/invoices/markers";
import { getDb } from "@/lib/db";
import { parseDecimalUnits, roundEarnings } from "@/modules/finance/summary-totals";
import { readContext, type Context } from "@/modules/github-repositories/read-context";
import { ApiError } from "@/lib/api/errors";
import { lockWorkspaceForTimeWrite, lockTimeProject, timeWriteTransaction } from "./locks";
import { sessionFields, sessionDetails, workDetails } from "./work-details";
import { requireWorkspaceMember, type Principal } from "@/modules/workspaces/authorization";

const unlinkedTime = { startedAt: null, workedSeconds: null, pausedSeconds: null };

function sessionTime(startsAt: Date, endsAt: Date, workedSeconds: number) {
  return {
    startedAt: startsAt.toISOString(),
    workedSeconds,
    pausedSeconds: (+endsAt - +startsAt) / 1000 - workedSeconds,
  };
}

export async function sessionTimes(
  db: Prisma.TransactionClient,
  scope: { workspaceId: string; projectId: string },
  ids: string[],
) {
  const times = new Map<string, ReturnType<typeof sessionTime>>();
  if (!ids.length) return times;
  const rows = await db.$queryRaw<{ id: string; first: Date; last: Date; seconds: number }[]>`
    SELECT "completedSessionId" AS id, MIN("startsAt") AS first, MAX("endsAt") AS last,
           SUM(EXTRACT(EPOCH FROM ("endsAt" - "startsAt")))::double precision AS seconds
    FROM "TimeEntry"
    WHERE "workspaceId" = ${scope.workspaceId}::uuid AND "projectId" = ${scope.projectId}::uuid
      AND "completedSessionId" IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
    GROUP BY "completedSessionId"
  `;
  for (const row of rows) times.set(row.id, sessionTime(row.first, row.last, row.seconds));
  return times;
}

function span(startsAt: Date, endsAt: Date) {
  return {
    startsAt: startsAt.toISOString().replace(".000Z", "Z"),
    endsAt: endsAt.toISOString().replace(".000Z", "Z"),
    durationSeconds: (+endsAt - +startsAt) / 1000,
  };
}

const prices = { startsAt: true, endsAt: true, currency: true, rateAmount: true } as const;

function billing(
  billable: boolean | null,
  segments: Prisma.TimeEntryPriceSegmentGetPayload<{ select: typeof prices }>[],
) {
  if (!billable) return { billable, hasMissingRate: false, amounts: [] };
  const totals = new Map<ProjectCurrency, bigint>();
  let hasMissingRate = false;
  for (const { currency, rateAmount, startsAt, endsAt } of segments) {
    if (currency === null || rateAmount === null) {
      hasMissingRate = true;
      continue;
    }
    const units = parseDecimalUnits(rateAmount.toFixed(4), 4);
    totals.set(
      currency,
      (totals.get(currency) ?? 0n) + units * BigInt((+endsAt - +startsAt) / 1000),
    );
  }
  const amounts = [...totals.keys()].sort().map((currency) => ({
    currency,
    amount: roundEarnings(totals.get(currency)!.toString(), currency),
  }));
  return { billable, hasMissingRate, amounts };
}

function editRestriction(context: Context, timerUserId: string | null, archivedAt: Date | null) {
  if (context.team && timerUserId !== context.principal.userId) return "FORBIDDEN";
  return archivedAt ? "CONFLICT" : null;
}

export function getCompletedTimerSession(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  sessionId: string,
): Promise<CompletedTimerSessionDetail> {
  return getDb().$transaction(
    async (db) => {
      await db.$executeRaw`SET TRANSACTION READ ONLY`;
      const context = await readContext(principal, workspaceId, projectId, {
        db,
        request: { parent: { sessionId }, change: false },
      });
      return sessionDetail(db, context, projectId, sessionId, true);
    },
    { isolationLevel: "RepeatableRead" },
  );
}

async function sessionDetail(
  db: Prisma.TransactionClient,
  context: Context,
  projectId: string,
  sessionId: string,
  includeInvoice = false,
): Promise<CompletedTimerSessionDetail> {
  const { workspaceId, owner } = context;
  const scope = { workspaceId, projectId };
  const session = await db.completedTimerSession.findUniqueOrThrow({
    where: { ...scope, id: sessionId },
    select: {
      ...sessionFields,
      id: true,
      stoppedAt: true,
      startRequest: { select: { timerUserId: true } },
      project: { select: { id: true, ...projectDisplaySelect } },
    },
  });
  const entries = await db.timeEntry.findMany({
    where: { ...scope, completedSessionId: session.id },
    orderBy: { startsAt: "asc" },
    select: {
      startsAt: true,
      endsAt: true,
      id: true,
      billable: owner,
      priceSegments: owner && { select: prices },
    },
  });
  const markers =
    owner && includeInvoice
      ? await invoiceMarkers(
          db,
          workspaceId,
          entries.map((e) => e.id),
        )
      : null;
  const pauses: CompletedTimerSessionDetail["pauses"] = [];
  let workedSeconds = 0;
  const intervals = entries.map((entry, index) => {
    const previous = entries[index - 1];
    if (previous && previous.endsAt < entry.startsAt)
      pauses.push(span(previous.endsAt, entry.startsAt));
    const interval = span(entry.startsAt, entry.endsAt);
    workedSeconds += interval.durationSeconds;
    return {
      ...interval,
      ...(owner ? { entryId: entry.id, ...billing(entry.billable, entry.priceSegments) } : {}),
      ...(markers ? { invoice: markers.get(entry.id) ?? null } : {}),
    };
  });
  const first = entries[0],
    last = entries.at(-1);
  return {
    id: session.id,
    canEditDetails: !editRestriction(
      context,
      session.startRequest.timerUserId,
      context.project.archivedAt,
    ),
    project: { id: session.project.id, ...projectDisplay(session.project) },
    ...sessionDetails(session),
    stoppedAt: session.stoppedAt.toISOString(),
    ...(first && last ? sessionTime(first.startsAt, last.endsAt, workedSeconds) : unlinkedTime),
    linked: entries.length > 0,
    intervals,
    pauses,
  };
}

export async function updateCompletedTimerSession(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  sessionId: string,
  input: UpdateCompletedTimerSessionInput,
) {
  const { workspaceId } = await requireWorkspaceMember(principal, requestedWorkspaceId);
  return getDb().$transaction(async (db) => {
    await lockWorkspaceForTimeWrite(db, workspaceId);
    const context = await readContext(principal, workspaceId, projectId, {
      db,
      request: { parent: { sessionId }, change: false },
    });
    const project = await lockTimeProject(db, workspaceId, projectId);
    const scope = { workspaceId, projectId };
    const where = { ...scope, id: sessionId };
    const row = await db.completedTimerSession.findUniqueOrThrow({
      where,
      select: {
        revision: true,
        taskId: true,
        description: true,
        startRequest: { select: { timerUserId: true } },
      },
    });
    const restriction = editRestriction(context, row.startRequest.timerUserId, project.archivedAt);
    if (restriction) throw new ApiError(restriction);
    if (row.revision !== input.revision) throw new ApiError("CONFLICT");
    const details = await workDetails(db, scope, input, row);
    if (row.taskId !== details.taskId || row.description !== details.description) {
      if (row.revision === MAX_TIME_ENTRY_REVISION) throw new ApiError("CONFLICT");
      await db.completedTimerSession.update({
        where,
        data: { ...details, revision: { increment: 1 } },
        select: { id: true },
      });
    }
    return sessionDetail(db, context, projectId, sessionId);
  }, timeWriteTransaction);
}
