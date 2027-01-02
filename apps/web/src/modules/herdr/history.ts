import "server-only";
import type { HerdrHistory, HerdrHistoryQuery, HistoryLane } from "@devws/contracts/herdr-history";
import { Temporal } from "@js-temporal/polyfill";
import type { HerdrHistorySession, Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import {
  requirePersonalWorkspaceOwner,
  type Principal,
  type WorkspaceAccess,
} from "@/modules/workspaces/authorization";
import { sessionKey } from "./activity-core";
import { dayBounds } from "./history-day";
import { historyLinks } from "./history-links";
import { calculateDay, localDay, saveFinishedDays } from "./history-store";

type Db = Prisma.TransactionClient;
type Query = HerdrHistoryQuery;
type Row = Omit<HerdrHistorySession, "id" | "complete">;
type Replay = NonNullable<Awaited<ReturnType<typeof calculateDay>>>;
type Links = Pick<HistoryLane, "projects" | "profile">;
type Device = { id: string; name: string | null; revokedAt: Date | null };
type Totals = HerdrHistory["totals"];
const isoDate = (date: Date) => date.toISOString().slice(0, 10);
const iso = (ms: number) => new Date(ms).toISOString();
const keyOf = (r: Row) =>
  sessionKey(r.streamId ?? undefined, r.agentSessionId, r.agentType, r.durable);

async function calendar(db: Db, userId: string, { date, period }: Query) {
  const [clock] = await db.$queryRaw<[{ now: Date; zone: string | null }]>`
    SELECT transaction_timestamp() AS now, (SELECT timezone FROM "UserPreferences"
      WHERE "userId"=${userId}::uuid) AS zone`;
  const local = localDay(clock.now, clock.zone);
  const today = Temporal.PlainDate.from(isoDate(local.date));
  const anchor = date ? Temporal.PlainDate.from(date) : today;
  if (anchor.since(today).sign > 0 || anchor.until(today.subtract({ months: 13 })).sign > 0)
    throw new ApiError("VALIDATION_ERROR");
  const start =
    period === "month"
      ? anchor.with({ day: 1 })
      : period === "week"
        ? anchor.subtract({ days: anchor.dayOfWeek - 1 })
        : anchor;
  const length = period === "month" ? start.daysInMonth : period === "week" ? 7 : 1;
  const dates = Array.from({ length: Math.min(length, start.until(today).days + 1) }, (_, i) =>
    start.add({ days: i }).toString(),
  );
  return { dates, timeZone: local.timeZone, now: clock.now, from: dates[0]!, to: dates.at(-1)! };
}
type Calendar = Awaited<ReturnType<typeof calendar>>;

function empty(): Totals {
  return {
    workingMs: 0,
    waitingMs: 0,
    idleMs: 0,
    doneMs: 0,
    noDataMs: 0,
    sessions: 0,
    finishedTurns: 0,
    attentionEvents: 0,
  };
}

function accumulator() {
  const totals = empty();
  const sessions = new Set<string>();
  function add(row: Row, key: string) {
    sessions.add(key);
    totals.sessions = sessions.size;
    totals.workingMs += row.working;
    totals.waitingMs += row.blocked;
    totals.idleMs += row.idle;
    totals.doneMs += row.done;
    totals.noDataMs += row.noData;
    totals.finishedTurns += row.finishedTurns;
    totals.attentionEvents += row.attentionEvents;
  }
  return { totals, add };
}

function series(dates: string[]) {
  const period = accumulator();
  const daily = new Map<string, ReturnType<typeof accumulator>>();
  return {
    add(date: string, row: Row, key: string) {
      period.add(row, key);
      const day = daily.get(date) ?? accumulator();
      day.add(row, key);
      daily.set(date, day);
    },
    values() {
      return {
        totals: period.totals,
        days: dates.map((date) => ({
          date,
          observed: daily.has(date),
          ...(daily.get(date)?.totals ?? empty()),
        })),
      };
    },
  };
}

type Label = { key: string; label: string; archived?: boolean };
function labels(
  groupBy: Query["groupBy"],
  device: Device,
  row: Row,
  { profile, projects }: Links,
): Label[] {
  const named = (value: Pick<HistoryLane["projects"][number], "id" | "name" | "archived">) => ({
    key: value.id,
    label: value.name,
    archived: value.archived,
  });
  const none = [{ key: "unassigned", label: "Unassigned" }];
  switch (groupBy) {
    case "profile":
      return profile ? [named(profile)] : none;
    case "project":
      return projects.length
        ? projects.map((project) => ({
            ...named(project),
            projectColor: project.color,
            projectIcon: project.icon,
          }))
        : none;
    case "role":
      return profile ? [{ key: profile.role, label: profile.role }] : none;
    case "device":
      return [{ key: device.id, label: device.name ?? device.id }];
    case "agentType":
      return [{ key: row.agentType, label: row.agentType }];
  }
}

async function currentLinks(
  db: Db,
  { workspaceId, userId }: WorkspaceAccess,
  deviceId: string,
  rows: Row[],
  projectId?: string,
) {
  const identities = new Map(rows.map((row) => [keyOf(row), row]));
  if (!identities.size) return new Map<string, Links>();
  const input = Array.from(identities, ([key, { streamId, agentSessionId }]) => ({
    key,
    streamId,
    agentSessionId,
  }));
  const links = await db.$queryRaw<
    (Omit<Links, "profile"> & {
      key: string;
      releasedAt: Date | null;
      profile: Omit<NonNullable<Links["profile"]>, "releasedAt"> | null;
    })[]
  >`
    SELECT h.key, s."releasedAt", coalesce(linked.projects,'[]'::jsonb) AS projects,
      CASE WHEN p.id IS NOT NULL THEN jsonb_build_object('id',p.id,'name',p.name,
        'role',p.role,'archived',p."archivedAt" IS NOT NULL) END AS profile
    FROM jsonb_to_recordset(${JSON.stringify(input)}::jsonb) h(key text,"streamId" uuid,"agentSessionId" uuid)
    JOIN "HerdrDevice" d ON d.id=${deviceId}::uuid AND d."workspaceId"=${workspaceId}::uuid AND d."userId"=${userId}::uuid
    ${historyLinks("api", projectId)}
  `;
  return new Map(
    links.map(({ key, projects, profile, releasedAt }) => [
      key,
      {
        projects,
        profile: profile && { ...profile, releasedAt: releasedAt?.toISOString() ?? null },
      },
    ]),
  );
}

function matches(query: Query, row: Pick<Row, "agentType">, { profile, projects }: Links) {
  return (
    (!query.agentType || query.agentType === row.agentType) &&
    (!query.profileId || query.profileId === profile?.id) &&
    (!query.role || query.role === profile?.role) &&
    (!query.projectId || projects.some(({ id }) => id === query.projectId))
  );
}

// A saved range can lose some or all of its streams. Never show a partial
// replay as full detail. A later assignment can remove the original split.
function agrees(saved: Row[], replay: Replay) {
  const totals = new Map<string, ReturnType<typeof accumulator> & { observations: number }>();
  for (const row of saved) {
    const key = keyOf(row);
    const sum = totals.get(key) ?? { ...accumulator(), observations: 0 };
    sum.observations += row.observations;
    sum.add(row, key);
    totals.set(key, sum);
  }
  if (totals.size !== replay.sessions.size) return false;
  for (const [key, session] of replay.sessions) {
    const sum = totals.get(key);
    if (!sum || sum.observations !== session.observations) return false;
    const t = sum.totals;
    if (
      t.workingMs !== session.working ||
      t.waitingMs !== session.blocked ||
      t.idleMs !== session.idle ||
      t.doneMs !== session.done ||
      t.noDataMs !== session.noData ||
      t.finishedTurns !== session.finishedTurns ||
      t.attentionEvents !== session.attentionEvents
    )
      return false;
  }
  return true;
}

function report(query: Query, { dates, timeZone, from, to, now }: Calendar, deviceLimit: boolean) {
  const all = series(dates);
  const groups = new Map<string, { label: Label; series: ReturnType<typeof series> }>();
  const lanes = new Map<string, { lane: HistoryLane; duration: number }>();
  const incomplete = new Map<string, Set<"pending" | "tooLarge">>();
  let available = true;
  let truncated = deviceLimit;
  function missing(date: string, reason: "pending" | "tooLarge") {
    const reasons = incomplete.get(date) ?? new Set();
    reasons.add(reason);
    incomplete.set(date, reasons);
    available = false;
  }
  // Keep the first 50 keys in sort order. A discarded key cannot re-enter.
  function groupFor(label: Label) {
    const current = groups.get(label.key);
    if (current) return current;
    if (groups.size === 50) {
      truncated = true;
      const last = Array.from(groups.keys()).sort().at(-1)!;
      if (label.key > last) return;
      groups.delete(last);
    }
    const group = { label, series: series(dates) };
    groups.set(label.key, group);
    return group;
  }

  function include(
    device: Device,
    date: string,
    rows: Row[],
    links: Map<string, Links>,
    replay?: Replay | null,
  ) {
    for (const row of rows) {
      const identity = keyOf(row);
      const key = device.id + identity;
      const { projects, profile: assigned } = links.get(identity)!;
      // The first instant also handles a release before this whole day.
      const profile =
        assigned?.releasedAt && row.firstAt.toISOString() >= assigned.releasedAt ? null : assigned;
      if (!matches(query, row, { profile, projects })) continue;
      all.add(date, row, key);
      for (const label of labels(query.groupBy, device, row, { profile, projects })) {
        groupFor(label)?.series.add(date, row, key);
      }
    }
    if (query.detail !== "true" || !available) return;
    if (!replay || !agrees(rows, replay)) {
      available = false;
      return;
    }
    for (const [identity, s] of replay.sessions) {
      const key = device.id + identity;
      const { projects, profile: assigned } = links.get(identity)!;
      const release = assigned?.releasedAt ? Date.parse(assigned.releasedAt) : Infinity;
      const profile = s.firstAt < release ? assigned : null;
      if (!matches(query, s, { profile, projects })) continue;
      const limit = query.profileId || query.role ? release : Infinity;
      const item: { duration: number; lane: HistoryLane } = lanes.get(key) ?? {
        duration: 0,
        lane: {
          device: { id: device.id, name: device.name, revoked: !!device.revokedAt },
          agentSessionId: s.agentSessionId,
          streamId: s.streamId,
          agentType: s.agentType,
          projects,
          profile,
          intervals: [],
          marks: [],
        },
      };
      for (const { state, start, end } of s.intervals) {
        if (start >= limit) continue;
        item.duration += Math.min(end, limit) - start;
        item.lane.intervals.push({
          state: state === "blocked" ? "waiting" : state,
          start: iso(start),
          end: iso(Math.min(end, limit)),
        });
      }
      for (const { kind, at } of s.marks)
        if (at < limit) item.lane.marks.push({ kind, time: iso(at) });
      lanes.set(key, item);
    }
  }

  // Once all ranges of a device are in, its lanes cannot grow any more.
  function finishDevice() {
    if (!lanes.size) return;
    if (!available) return lanes.clear();
    const ordered = Array.from(lanes).sort(([, a], [, b]) => b.duration - a.duration);
    let count = 0;
    for (const [key, { lane }] of ordered) {
      if (lane.intervals.length > 3000 || count === 60) {
        truncated = true;
        lanes.delete(key);
      } else count++;
    }
  }

  function result(): HerdrHistory {
    const selected = Array.from(groups.values()).sort((a, b) =>
      a.label.key.localeCompare(b.label.key),
    );
    const details: Pick<HerdrHistory, "detailAvailable" | "lanes"> = {};
    if (query.detail === "true") {
      details.detailAvailable = available;
      if (available) {
        details.lanes = [];
        let count = 0;
        for (const { lane } of Array.from(lanes.values()).sort((a, b) => b.duration - a.duration)) {
          if (count + lane.intervals.length > 3000) {
            truncated = true;
            break;
          }
          count += lane.intervals.length;
          details.lanes.push(lane);
        }
      }
    }
    return {
      period: query.period,
      timeZone,
      from,
      to,
      asOf: now.toISOString(),
      ...all.values(),
      groups: selected.map((g) => ({ ...g.label, ...g.series.values() })),
      truncated,
      complete: !deviceLimit && !incomplete.size,
      incomplete: dates.flatMap((date) =>
        Array.from(incomplete.get(date) ?? [], (reason) => ({ date, reason })),
      ),
      ...details,
    };
  }
  return { missing, include, finishDevice, result };
}

async function readDevice(
  db: Db,
  access: WorkspaceAccess,
  device: Device,
  range: Calendar,
  { detail, projectId }: Query,
  output: ReturnType<typeof report>,
) {
  const { workspaceId } = access;
  const deviceId = device.id;
  const scope = { workspaceId, deviceId };
  const { dates, from, to, timeZone, now } = range;
  const saved = await db.herdrHistoryDay.findMany({
    where: { ...scope, date: { gte: new Date(from), lte: new Date(to) } },
    orderBy: { startAt: "asc" },
    include: { sessions: true },
  });
  const latest = await db.herdrHistoryDay.findFirst({
    where: scope,
    orderBy: { startAt: "desc" },
    select: { endAt: true },
  });
  const links = await currentLinks(
    db,
    access,
    deviceId,
    saved.flatMap((day) => day.sessions),
    projectId,
  );
  for (const day of saved) {
    const date = isoDate(day.date);
    if (!day.complete) output.missing(date, "tooLarge");
    else {
      const replay =
        detail === "true" && (await hasReceipt(db, scope, day.startAt, day.endAt))
          ? await calculateDay(db, day, now, device.revokedAt)
          : null;
      output.include(device, date, day.sessions, links, replay);
    }
  }

  // Empty dates do not use the calculation budget. Probe the receipt index
  // only after the last saved end, even if a zone change repeats a date.
  const first = dayBounds(from, timeZone).start;
  const lower = latest && latest.endAt > first ? latest.endAt : first;
  let remaining = 2;
  let previous: Date | undefined;
  for (const date of [...dates].reverse()) {
    const { start, end } = dayBounds(date, timeZone);
    const startAt = latest && latest.endAt > start ? latest.endAt : start;
    if (startAt >= end) break;
    // One backward index probe skips all adjacent empty dates.
    if (!previous || previous >= end) {
      const row = await db.herdrSubmission.findFirst({
        where: { ...scope, receivedAt: { gte: lower, lt: end } },
        orderBy: { receivedAt: "desc" },
        select: { receivedAt: true },
      });
      if (!row) break;
      previous = row.receivedAt;
    }
    if (previous < startAt) continue;
    if (remaining-- <= 0) {
      output.missing(date, "pending");
      continue;
    }
    const replay = await calculateDay(
      db,
      { ...scope, startAt, endAt: end, timeZone },
      now,
      device.revokedAt,
    );
    if (!replay) output.missing(date, "tooLarge");
    else
      output.include(
        device,
        date,
        replay.data,
        await currentLinks(db, access, deviceId, replay.data, projectId),
        replay,
      );
  }
}

function hasReceipt(
  db: Db,
  scope: { workspaceId: string; deviceId: string },
  start: Date,
  end: Date,
) {
  return db.herdrSubmission.findFirst({
    where: { ...scope, receivedAt: { gte: start, lt: end } },
    orderBy: { receivedAt: "asc" },
    select: { receivedAt: true },
  });
}

export async function readHistory(principal: Principal, id: string, query: Query) {
  const db = getDb();
  const { workspaceId, userId } = await requirePersonalWorkspaceOwner(principal, id);
  if (query.date) await calendar(db, userId, query);
  const scope = {
    workspaceId,
    userId,
    id: query.deviceId,
    associations: query.projectId
      ? { some: { workspaceId, userId, projectId: query.projectId } }
      : undefined,
  };
  const deviceQuery = {
    where: scope,
    orderBy: [{ revokedAt: { sort: "desc", nulls: "first" } }, { id: "asc" }],
    take: 21,
  } satisfies Prisma.HerdrDeviceFindManyArgs;
  const pending = await db.herdrDevice.findMany({ ...deviceQuery, select: { id: true } });
  for (const device of pending.slice(0, 20)) await saveFinishedDays(device.id, workspaceId);
  // A concurrent save may have won the lock. Read the watermark, totals,
  // links and raw evidence from one snapshot regardless of the save count.
  return db.$transaction(
    async (tx) => {
      const access = await requirePersonalWorkspaceOwner(principal, workspaceId, tx);
      const range = await calendar(tx, userId, query);
      const devices = await tx.herdrDevice.findMany({
        ...deviceQuery,
        select: { id: true, name: true, revokedAt: true },
      });
      const output = report(query, range, devices.length > 20);
      const current = devices.slice(0, 20).sort((a, b) => a.id.localeCompare(b.id));
      for (const device of current) {
        await readDevice(tx, access, device, range, query, output);
        output.finishDevice();
      }
      return output.result();
    },
    { isolationLevel: "RepeatableRead", timeout: 30000 },
  );
}
