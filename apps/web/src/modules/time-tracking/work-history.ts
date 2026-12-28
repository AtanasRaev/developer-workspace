import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { WorkHistory, SearchWorkHistoryInput } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { calendarRange } from "@/lib/calendar-range";
import { getDb } from "@/lib/db";
import { roundEarnings } from "@/modules/finance/summary-totals";
import { requireWorkspaceMember, type Principal } from "@/modules/workspaces/authorization";
import { type Boundary, type HistoryResult, workHistorySql } from "./work-history-query";

const pageSize = 50;
const cursorKey = z.tuple([z.iso.datetime(), z.uuid(), z.boolean(), z.string()]);

// The digest binds the key to the filters. Every page checks access independently.
function cursorFor(scope: string, key: Boundary) {
  const values = [key.endedAt.toISOString(), key.id, key.session];
  const digest = createHash("sha256")
    .update(scope)
    .update(JSON.stringify(values))
    .digest("base64url");
  return Buffer.from(JSON.stringify([...values, digest])).toString("base64url");
}

function readCursor(scope: string, cursor: string): Boundary {
  const error = new ApiError("VALIDATION_ERROR", {
    details: [{ path: ["cursor"], code: "invalid_cursor" }],
  });
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, "base64url").toString());
  } catch {
    throw error;
  }
  const key = cursorKey.safeParse(decoded);
  if (!key.success) throw error;
  const [instant, id, session] = key.data;
  const boundary = { endedAt: new Date(instant), id, session };
  if (cursorFor(scope, boundary) !== cursor) throw error;
  return boundary;
}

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
      const after = cursor ? readCursor(scope, cursor) : undefined;
      const [result] = await db.$queryRaw<[HistoryResult]>(
        workHistorySql(workspaceId, owner ? null : userId, query, { start, end }, after),
      );
      const rows = result.items ?? [];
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
          ...(owner ? { billable: row.billable, ...pricing(row.prices) } : {}),
        };
      });
      const last = rows[pageSize - 1];
      return {
        ...dates,
        items,
        nextCursor:
          last && rows.length > pageSize
            ? cursorFor(scope, { ...last, endedAt: new Date(last.endedAt) })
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
