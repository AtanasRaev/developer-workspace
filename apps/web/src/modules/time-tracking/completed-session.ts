import "server-only";
import type { CompletedTimerSessionDetail, ProjectCurrency } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { parseDecimalUnits, roundEarnings } from "@/modules/finance/summary-totals";
import { readContext } from "@/modules/github-repositories/read-context";
import type { Principal } from "@/modules/workspaces/authorization";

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

export function getCompletedTimerSession(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  sessionId: string,
): Promise<CompletedTimerSessionDetail> {
  return getDb().$transaction(
    async (db) => {
      const context = await readContext(principal, workspaceId, projectId, {
        db,
        request: { parent: { sessionId }, change: false },
      });
      const scope = { workspaceId: context.workspaceId, projectId };
      const session = await db.completedTimerSession.findUniqueOrThrow({
        where: { ...scope, id: sessionId },
        select: { id: true, stoppedAt: true, project: { select: { id: true, name: true } } },
      });
      const entries = await db.timeEntry.findMany({
        where: { ...scope, completedSessionId: session.id },
        orderBy: { startsAt: "asc" },
        select: {
          startsAt: true,
          endsAt: true,
          billable: context.owner,
          priceSegments: context.owner && { select: prices },
        },
      });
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
          ...(context.owner ? billing(entry.billable, entry.priceSegments) : {}),
        };
      });
      const first = entries[0],
        last = entries.at(-1);
      return {
        ...session,
        stoppedAt: session.stoppedAt.toISOString(),
        ...(first && last ? sessionTime(first.startsAt, last.endsAt, workedSeconds) : unlinkedTime),
        linked: entries.length > 0,
        intervals,
        pauses,
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
