import "server-only";
import { cursorFor, readCursor } from "@/lib/search";
import type { WorkHistory, SearchWorkHistoryInput } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { calendarRange } from "@/lib/calendar-range";
import { invoiceMarkers } from "@/modules/invoices/markers";
import { getDb } from "@/lib/db";
import { roundEarnings } from "@/modules/finance/summary-totals";
import { requireWorkspaceMember, type Principal } from "@/modules/workspaces/authorization";
import { type HistoryResult, workHistorySql } from "./work-history-query";

const pageSize = 50;
function pricing(prices: HistoryResult["prices"]) {
  const amounts = (prices ?? []).flatMap(({ currency, units }) =>
    currency === null ? [] : [{ currency, amount: roundEarnings(units, currency) }],
  );
  return { amounts, hasMissingRate: prices?.some((p) => p.currency === null) ?? false };
}

export async function searchWorkHistory(
  principal: Principal,
  requestedId: string,
  query: SearchWorkHistoryInput,
): Promise<WorkHistory> {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  return getDb().$transaction(
    async (db) => {
      await db.$executeRaw`SET TRANSACTION READ ONLY`;
      const { workspaceId, userId, role } = await requireWorkspaceMember(
        principal,
        requestedId,
        db,
      );
      const [context] = await db.$queryRaw<
        [{ team: boolean; owned: boolean; zone: string | null; now: Date; live: boolean }]
      >`
      SELECT w.type = 'TEAM' AS team, w."ownerId" = ${userId}::uuid AS owned,
        u.timezone AS zone, transaction_timestamp() AS now,
        EXISTS(SELECT FROM "Session" WHERE id = ${principal.sessionId}::uuid
          AND "userId" = ${userId}::uuid AND "expiresAt" > statement_timestamp()) AS live
      FROM "Workspace" w LEFT JOIN "UserPreferences" u ON u."userId" = ${userId}::uuid
      WHERE w.id = ${workspaceId}::uuid`;
      if (!context.live) throw new ApiError("UNAUTHENTICATED");
      const owner = context.owned && role === "OWNER";
      if (!context.team && !owner)
        throw new ApiError(role === "OWNER" ? "WORKSPACE_NOT_FOUND" : "FORBIDDEN");
      if (!owner && (query.billable !== undefined || query.missingRate))
        throw new ApiError("FORBIDDEN");
      const { start, end, ...dates } = calendarRange(context.now, context.zone, query);
      const { cursor, ...filters } = query;
      const scope = JSON.stringify([workspaceId, userId, owner, dates, filters]);
      const key = cursor ? readCursor(scope, cursor) : undefined;
      const after = key && { endedAt: key.instant, id: key.id, session: key.flag };
      const [result] = await db.$queryRaw<[HistoryResult]>(
        workHistorySql(workspaceId, owner ? null : userId, query, { start, end }, after),
      );
      const rows = result.items ?? [];
      const markers = owner
        ? await invoiceMarkers(
            db,
            workspaceId,
            rows.filter((r) => !r.session).map((r) => r.id),
            rows.filter((r) => r.session).map((r) => r.id),
          )
        : null;
      const items: WorkHistory["items"] = rows.slice(0, pageSize).map((row) => {
        const started = new Date(row.startedAt);
        const ended = new Date(row.endedAt);
        return {
          kind: row.session ? "session" : "entry",
          id: row.id,
          project: { id: row.projectId, name: row.name, archived: row.archived },
          task: row.taskId
            ? { id: row.taskId, title: row.title, archived: row.taskArchived }
            : null,
          description: row.description,
          startedAt: started.toISOString(),
          endedAt: ended.toISOString(),
          workedSeconds: row.workedSeconds,
          pausedSeconds: (+ended - +started) / 1000 - row.workedSeconds,
          inRangeSeconds: row.inRangeSeconds,
          intervalCount: row.intervalCount,
          ...(owner
            ? {
                invoice: markers?.get(row.session ? "session/" + row.id : row.id) ?? null,
                billable: row.billable,
                ...pricing(row.prices),
              }
            : {}),
        };
      });
      const last = rows[pageSize - 1];
      return {
        ...dates,
        items,
        nextCursor:
          last && rows.length > pageSize
            ? cursorFor(scope, { instant: new Date(last.endedAt), id: last.id, flag: last.session })
            : null,
        ...(after
          ? {}
          : {
              totals: {
                rows: result.rows,
                inRangeSeconds: result.seconds,
                ...(owner ? pricing(result.prices) : {}),
              },
            }),
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
