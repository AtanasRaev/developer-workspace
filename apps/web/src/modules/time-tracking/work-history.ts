import "server-only";
import { createHash } from "node:crypto";
import { cursorFor, readCursor } from "@/lib/search";
import type {
  AllWorkHistory,
  WorkHistoryResult,
  SearchAllWorkHistoryInput,
  WorkHistory,
  SearchWorkHistoryInput,
} from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { calendarRange, localCalendar } from "@/lib/calendar-range";
import { historyGitHub } from "@/modules/github-repositories/work-history";
import { invoiceMarkers } from "@/modules/invoices/markers";
import { dailyCalendar } from "./daily-work";
import { ownedWorkView } from "./work-history-views";
import { workSnapshot } from "./work-read";
import { roundEarnings } from "@/modules/finance/summary-totals";
import type { Principal } from "@/modules/workspaces/authorization";
import { type HistoryResult, workHistorySql } from "./work-history-query";

const pageSize = 50;
function pricing(prices: HistoryResult["prices"]) {
  const amounts = (prices ?? []).flatMap(({ currency, units }) =>
    currency === null ? [] : [{ currency, amount: roundEarnings(units, currency) }],
  );
  return { amounts, hasMissingRate: prices?.some((p) => p.currency === null) ?? false };
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("base64url");
}

// A fixed prefix keeps the key within the existing cursor limit. Bind it to the
// boundary too, so a filter change and a membership change have distinct errors.
const accessLength = 24;
function accessChanged(code: "VALIDATION_ERROR" | "WORKSPACE_NOT_FOUND") {
  return new ApiError(code, { details: [{ path: ["cursor"], code: "work_access_changed" }] });
}

function search(
  principal: Principal,
  requestedId: string | undefined,
  query: SearchAllWorkHistoryInput,
  across: boolean,
) {
  return workSnapshot(principal, requestedId, async (db, scope, { memberships, now, zone }) => {
    const { workspaceId } = scope;
    const owner = memberships.some((m) => m.owner);
    const restrictedFilter =
      workspaceId && !owner && (query.view || query.billable !== undefined || query.missingRate);
    if (restrictedFilter && !across) throw new ApiError("FORBIDDEN");
    const range = calendarRange(now, zone, query);
    const { start, end, ...dates } = range;
    const { cursor, ...filters } = query;
    const binding = JSON.stringify(
      across
        ? ["sessions", principal.userId, dates, filters]
        : [workspaceId, principal.userId, owner, dates, filters],
    );
    const access = across ? digest(memberships).slice(0, accessLength) : "";
    const prefix = cursor?.slice(0, access.length) ?? "";
    const after = cursor ? readCursor(binding + prefix, cursor.slice(prefix.length)) : undefined;
    if (after && prefix !== access) throw accessChanged("VALIDATION_ERROR");
    if (restrictedFilter) throw new ApiError("FORBIDDEN");

    if (across && query.view)
      return ownedWorkView(db, scope, query, range, { after, binding, access });

    const [result] = await db.$queryRaw<HistoryResult[]>(
      workHistorySql(
        scope,
        query,
        { start, end },
        {
          dayStarts: across ? dailyCalendar(range).edges.slice(0, -1) : undefined,
          owner,
          members: memberships.some((m) => !m.owner && m.team),
        },
        after,
      ),
    );
    if (!result) throw new ApiError("UNAUTHENTICATED");
    const rows = result.items ?? [];
    const page = rows.slice(0, pageSize);
    const rights = new Map(memberships.map((m) => [m.id, m]));
    for (const row of page) {
      const membership = rights.get(row.workspaceId);
      if (!membership || membership.owner !== row.owner || (!row.owner && !membership.team))
        throw new ApiError("FORBIDDEN");
    }
    const owned = page.filter((r) => r.owner);
    const markers = await invoiceMarkers(
      db,
      [...new Set(owned.map((r) => r.workspaceId))],
      owned.filter((r) => !r.session).map((r) => r.id),
      owned.filter((r) => r.session).map((r) => r.id),
    );
    const github = across ? await historyGitHub(db, page) : [];
    const items = page.map((row, index): AllWorkHistory["items"][number] => {
      const started = new Date(row.startedAt);
      const ended = new Date(row.endedAt);
      const workspace = { id: row.workspaceId, name: row.name };
      const common = {
        kind: row.session ? ("session" as const) : ("entry" as const),
        id: row.id,
        github: github[index] ?? null,
        project: row.project,
        task: row.taskId ? { id: row.taskId, title: row.title, archived: row.taskArchived } : null,
        description: row.description,
        startedAt: started.toISOString(),
        endedAt: ended.toISOString(),
        workedSeconds: row.workedSeconds,
        pausedSeconds: (+ended - +started) / 1000 - row.workedSeconds,
        inRangeSeconds: row.inRangeSeconds,
        intervalCount: row.intervalCount,
      };
      if (!row.owner) return { ...common, workspace: { ...workspace, owner: false } };
      return {
        ...common,
        workspace: { ...workspace, owner: true },
        invoice: markers.get(row.session ? "session/" + row.id : row.id) ?? null,
        billable: row.billable,
        mixedBilling: row.mixedBilling,
        ...pricing(row.prices),
      };
    });
    const last = page.at(-1);
    const nextCursor =
      last && rows.length > pageSize
        ? access +
          cursorFor(binding + access, {
            instant: new Date(last.endedAt),
            id: last.id,
            flag: last.session,
          })
        : null;
    return { dates, items, nextCursor, result, owner };
  });
}

export async function searchWorkHistory(
  principal: Principal,
  requestedId: string,
  query: SearchWorkHistoryInput,
): Promise<WorkHistory> {
  const found = await search(principal, requestedId, query, false);
  if ("view" in found) throw new ApiError("VALIDATION_ERROR");
  const { dates, items, nextCursor, result, owner } = found;
  return {
    ...dates,
    items: items.map(({ workspace: _workspace, github: _github, ...row }) => {
      void _workspace;
      void _github;
      if (!("mixedBilling" in row)) return row;
      const { mixedBilling: _mixed, ...legacy } = row;
      void _mixed;
      return legacy;
    }),
    nextCursor,
    ...(query.cursor
      ? {}
      : {
          totals: {
            rows: result.rows,
            inRangeSeconds: result.seconds,
            ...(owner ? pricing(result.prices) : {}),
          },
        }),
  };
}

export async function searchAllWorkHistory(
  principal: Principal,
  query: SearchAllWorkHistoryInput,
): Promise<WorkHistoryResult> {
  const found = await search(principal, query.workspaceId, query, true).catch((error: unknown) => {
    if (query.cursor && error instanceof ApiError && error.code === "WORKSPACE_NOT_FOUND")
      throw accessChanged(error.code);
    throw error;
  });
  if ("view" in found) return found;
  const { dates, items, nextCursor, result, owner } = found;
  // The query returns groups in descending order. Several ends beyond the
  // range can belong to the same account date.
  const groups = new Map<string, AllWorkHistory["days"][number]>();
  for (const { instant, rows, inRangeSeconds } of result.days ?? []) {
    const date = localCalendar(new Date(instant), dates.timeZone).local.toPlainDate().toString();
    const group = groups.get(date);
    if (group) {
      group.rows += rows;
      group.inRangeSeconds += inRangeSeconds;
    } else groups.set(date, { date, rows, inRangeSeconds });
  }
  const days = [...groups.values()];
  const totals = {
    rows: result.rows,
    inRangeSeconds: result.seconds,
    ...(owner
      ? {
          owned: {
            billableSeconds: result.billableSeconds,
            nonBillableSeconds: result.nonBillableSeconds,
            undecidedSeconds: result.undecidedSeconds,
            noRateSeconds: result.prices?.find((p) => p.currency === null)?.seconds ?? 0,
            ...pricing(result.prices),
          },
        }
      : {}),
  };
  return { ...dates, items, nextCursor, totals, days, totalsKey: digest([totals, days]) };
}
