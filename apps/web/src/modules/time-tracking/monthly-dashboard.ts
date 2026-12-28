import "server-only";
import type { FlatProjectDisplay } from "@devws/contracts";
import { flatProjectDisplay, projectDisplaySelect } from "@/modules/projects/display";
import type { EarningsTotal } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { readCurrencyEarnings } from "@/modules/finance/summary-totals";
import { type Principal, requirePersonalWorkspaceOwner } from "@/modules/workspaces/authorization";
import { resolveCalendarMonth } from "./calendar-dates";
import { monthlyDashboardSql, type MonthlyDashboardQueryRow } from "./summary-query";

type UnfinishedTimer = FlatProjectDisplay & {
  projectId: string;
  projectName: string;
  state: "RUNNING" | "PAUSED";
};

interface MonthlyDashboard {
  workspaceId: string;
  workspaceName: string;
  month: string;
  timeZone: string;
  timeZoneFallback: boolean;
  sampledAt: Date;
  durationSeconds: number;
  earnings: EarningsTotal;
  timer: UnfinishedTimer | null;
}

interface CalendarInput {
  timeZone: string;
  databaseNow: Date;
}

async function readCalendarInput(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  userId: string,
): Promise<CalendarInput> {
  const [input] = await db.$queryRaw<CalendarInput[]>`
    SELECT "timezone" AS "timeZone", statement_timestamp() AS "databaseNow"
    FROM "UserPreferences" WHERE "userId" = ${userId}::uuid
  `;
  if (!input) throw new Error("User preferences are missing.");
  return input;
}

async function readUnfinishedTimer(
  transaction: Prisma.TransactionClient,
  workspaceId: string,
): Promise<UnfinishedTimer | null> {
  const timer = await transaction.projectTimer.findUnique({
    where: { workspaceId },
    select: {
      projectId: true,
      runningSince: true,
      project: { select: projectDisplaySelect },
    },
  });
  if (!timer?.projectId) return null;
  if (!timer.project) throw new Error("Missing timer project.");
  return {
    projectId: timer.projectId,
    ...flatProjectDisplay(timer.project),
    state: timer.runningSince === null ? "PAUSED" : "RUNNING",
  };
}

export async function getMonthlyDashboard(principal: Principal): Promise<MonthlyDashboard> {
  const db = getDb();
  let input = await readCalendarInput(db, principal.userId);

  // Calculate the calendar ranges without holding a database connection. Confirm the
  // time zone and month at the start of the snapshot that reads the totals and timer.
  for (let attempt = 0; attempt < 2; attempt++) {
    const month = await resolveCalendarMonth(input.databaseNow, input.timeZone);
    const result = await db.$transaction(
      async (transaction) => {
        await transaction.$executeRaw`SET TRANSACTION READ ONLY`;
        const current = await readCalendarInput(transaction, principal.userId);
        const inMonth = month.ranges.some(
          ({ start, end }) => start <= current.databaseNow && current.databaseNow < end,
        );
        if (input.timeZone !== current.timeZone || !inMonth) return { retry: current } as const;

        const workspace = await transaction.workspace.findFirstOrThrow({
          where: { type: "PERSONAL", ownerId: principal.userId },
          select: { id: true, name: true },
        });
        const { workspaceId } = await requirePersonalWorkspaceOwner(
          principal,
          workspace.id,
          transaction,
        );
        const [totals] = await transaction.$queryRaw<MonthlyDashboardQueryRow[]>(
          monthlyDashboardSql(workspaceId, month.ranges),
        );
        if (!totals) throw new Error("Missing monthly dashboard totals.");

        const dashboard: MonthlyDashboard = {
          workspaceId,
          workspaceName: workspace.name,
          month: month.startDate.slice(0, -3),
          timeZone: month.timeZone,
          timeZoneFallback: month.timeZoneFallback,
          sampledAt: current.databaseNow,
          durationSeconds: totals.durationSeconds,
          earnings: readCurrencyEarnings(totals.earnings),
          timer: await readUnfinishedTimer(transaction, workspaceId),
        };
        return { dashboard } as const;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    if (result.dashboard) return result.dashboard;
    input = result.retry;
  }
  throw new Error("The time zone or month changed during the dashboard read.");
}
