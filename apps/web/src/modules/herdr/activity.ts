import "server-only";
import {
  HerdrReading,
  type HerdrAlertCursor,
  type HerdrMonitoring,
} from "@devws/contracts/herdr-monitoring";
import { HERDR_MAX_BATCH, HerdrSlotId, herdrAgentTypes } from "@devws/contracts/herdr-values";
import { Prisma } from "@/generated/prisma/client";
import type { listAssociations } from "./associations";

type Device = HerdrMonitoring["devices"][number];
type Reading = Device["readings"][number];
type Totals = Device["activity"]["byAgentType"][number];
type Attention = Device["attention"][number];
type AlertPage = Pick<
  Device,
  "attention" | "attentionTruncated" | "olderAlertCursor" | "newerAlertCursor"
> & { restarted?: boolean };
type AlertPaging = { cursor: HerdrAlertCursor; newer: boolean; durable: boolean };

const freshnessMs = 90_000;
const receiptClockSkewMs = 5_000;
const windowMs = 3_600_000;
const receiptLimit = 256;
// The earlier changes must include sequence zero (the baseline).
// At 60 single-reading changes per hour, these limits cover about 34 hours.
// If we must also replay 30-second heartbeats, allow about 22 hours.
const changeLimit = 2048;
const readingLimit = 8 * HERDR_MAX_BATCH;
const coverageLimit = 4096;
const attentionLimit = 20;
const lastAgentId = "ffffffff-ffff-4fff-bfff-ffffffffffff";

type ActivityRow = {
  sequence?: number;
  evidence?: boolean;
  coveredThrough?: Date | null;
  startedAt?: Date | null;
  id: string;
  countsOnly?: boolean;
  streamId: string;
  kind: "baseline" | "gap" | "heartbeat" | "observations";
  sentAt: Date;
  receivedAt: Date;
  observations: unknown[];
  attentionPositions: number[];
  finishedPositions: number[];
};

export function readings(values: unknown[]) {
  return values.flatMap((value) => {
    const result = HerdrReading.safeParse(value);
    return result.success ? [result.data] : [];
  });
}

function sumByAgentType(sessions: Iterable<Totals>) {
  const groups = new Map<Totals["agentType"], Totals>();
  for (const session of sessions) {
    const group = groups.get(session.agentType);
    if (!group) {
      groups.set(session.agentType, {
        ...session,
        observedMilliseconds: { ...session.observedMilliseconds },
      });
      continue;
    }
    group.sessions += session.sessions;
    group.observations += session.observations;
    group.attentionEvents += session.attentionEvents;
    group.finishedTurns += session.finishedTurns;
    group.observedMilliseconds.idle += session.observedMilliseconds.idle;
    group.observedMilliseconds.working += session.observedMilliseconds.working;
    group.observedMilliseconds.blocked += session.observedMilliseconds.blocked;
    group.observedMilliseconds.done += session.observedMilliseconds.done;
  }
  return [...groups.values()].sort((a, b) => a.agentType.localeCompare(b.agentType));
}

// Only the internal activity reader needs the slot marker. Never expose the slot in monitoring.
const ActivityReading = HerdrReading.extend({ slotId: HerdrSlotId.optional() });
function sessionKey(streamId: string | undefined, id: string, type: string, durable: boolean) {
  return `${durable ? "durable" : streamId}:${id}:${type}`;
}

export function summarizeHerdrActivity(
  ordered: ActivityRow[],
  windowStart: Date,
  checkedAt: Date,
  revokedAt?: Date | null,
) {
  type Sample = {
    at: number;
    durable: boolean;
    status: Reading["status"];
    agentType: Reading["agentType"];
  };
  const sessions = new Map<string, Totals>();
  const latestObservedAt = new Map<string, number>();
  const previous = new Map<string, Sample>();
  const startOfWindow = windowStart.getTime();
  const checked = checkedAt.getTime();
  const cutoff = Math.min(checked, revokedAt?.getTime() ?? Infinity);
  const countedThrough = new Map<string, number>();
  let streamId: string | undefined;
  let heartbeat: number | undefined;
  let freshSince: number | undefined;
  let baselineReceipt: number | undefined;
  let periodStart: number | undefined;
  let deviceTimeHighWater = -Infinity;
  let awaitingRenewal = false;
  let priorReceipt: number | undefined;
  let omittedHighWater: number | undefined;

  function totalFor(agentSessionId: string, agentType: Reading["agentType"], durable: boolean) {
    const key = sessionKey(streamId, agentSessionId, agentType, durable);
    const total = sessions.get(key) ?? {
      agentType,
      sessions: 1,
      observations: 0,
      attentionEvents: 0,
      finishedTurns: 0,
      observedMilliseconds: { idle: 0, working: 0, blocked: 0, done: 0 },
    };
    sessions.set(key, total);
    return total;
  }

  function close(agent: string, sample: Sample, until: number) {
    if (sample.status === "unknown" || freshSince === undefined || heartbeat === undefined) return;
    const start = Math.max(sample.at, freshSince, countedThrough.get(agent) ?? startOfWindow);
    const end = Math.min(until, cutoff, heartbeat + freshnessMs);
    if (end > start) {
      countedThrough.set(agent, end);
      totalFor(agent, sample.agentType, sample.durable).observedMilliseconds[sample.status] +=
        end - start;
    }
  }

  // A delayed gap or replacement can end coverage before a change we already
  // received. Keep each change's heartbeat limit until we know the period end.
  const intervals: { agent: string; sample: Sample; end: number }[] = [];

  function closePeriod(until: number, explicitBoundary = false) {
    // A receipt rollback or a missing baseline only interrupts open states.
    const boundary = explicitBoundary ? until : cutoff;
    for (const { agent, sample, end } of intervals) close(agent, sample, Math.min(end, boundary));
    intervals.length = 0;
    for (const [agent, sample] of previous) close(agent, sample, until);
  }

  function observe(
    reading: Reading & { slotId?: string },
    row: ActivityRow,
    marks?: { attention: boolean; finished: boolean },
  ) {
    const { agentSessionId, status, agentType } = reading;
    const durable = reading.slotId !== undefined;
    const at = Date.parse(reading.observedAt);
    deviceTimeHighWater = Math.max(deviceTimeHighWater, at);
    // Earlier evidence can supply a duration, but never a count.
    if (marks !== undefined && at >= startOfWindow && at <= checked) {
      const total = totalFor(agentSessionId, agentType, durable);
      total.observations++;
      if (marks.attention) total.attentionEvents++;
      if (marks.finished) total.finishedTurns++;
    }
    if (row.countsOnly || (periodStart !== undefined && at < periodStart)) return;
    const latest = latestObservedAt.get(agentSessionId) ?? omittedHighWater;
    const prior = previous.get(agentSessionId);
    // Match mark_herdr_attention. Unknown can clear a state at the same time.
    const inOrder = latest === undefined || at > latest || (status === "unknown" && at === latest);
    if (inOrder) latestObservedAt.set(agentSessionId, at);
    if (heartbeat === undefined && row.kind !== "baseline") {
      previous.delete(agentSessionId);
    } else if (inOrder) {
      if (prior?.agentType === agentType && heartbeat !== undefined) {
        intervals.push({
          agent: agentSessionId,
          sample: prior,
          end: Math.min(at, heartbeat + freshnessMs),
        });
      }
      previous.set(agentSessionId, { at, status, agentType, durable });
    } else if (prior?.at !== at || prior.status !== status || prior.agentType !== agentType) {
      previous.delete(agentSessionId);
    }
  }

  for (const row of ordered) {
    const received = row.receivedAt.getTime();
    const sent = row.sentAt.getTime();
    deviceTimeHighWater = Math.max(
      deviceTimeHighWater,
      sent,
      row.startedAt?.getTime() ?? -Infinity,
    );
    const coverageReceipt = heartbeat ?? baselineReceipt;
    const streamChanged = row.streamId !== streamId;
    const expired = coverageReceipt !== undefined && received >= coverageReceipt + freshnessMs;
    const reset = streamChanged || row.kind === "baseline";
    if (reset) latestObservedAt.clear();
    // A missing prefix may contain a newer reading for an unseeded
    // agent. Intake allows device time up to five seconds ahead.
    if (row.countsOnly || (reset && row.sequence)) {
      omittedHighWater = received + receiptClockSkewMs;
    }
    if (
      reset ||
      row.kind === "gap" ||
      expired ||
      (priorReceipt !== undefined && received < priorReceipt)
    ) {
      closePeriod(
        reset || row.kind === "gap" ? Math.min(received, sent) : received,
        row.kind === "gap" || row.kind === "baseline",
      );
      previous.clear();
      heartbeat = undefined;
      freshSince = undefined;
      baselineReceipt = undefined;
      if (reset) periodStart = undefined;
      awaitingRenewal = !reset;
    }
    streamId = row.streamId;
    priorReceipt = received;
    if (row.kind === "baseline") {
      baselineReceipt = received;
      periodStart = deviceTimeHighWater;
    } else if (row.kind === "heartbeat") {
      // If the prefix is missing, this heartbeat might renew coverage.
      // Keep that upper bound separate so an older reading can still
      // interrupt an interval after a clock reversal.
      if (coverageReceipt === undefined && !awaitingRenewal && omittedHighWater !== undefined) {
        omittedHighWater = Math.max(omittedHighWater, deviceTimeHighWater);
        latestObservedAt.clear();
      }
      // A saved continuous period can include later heartbeats.
      heartbeat = Math.max(heartbeat ?? received, row.coveredThrough?.getTime() ?? received);
      freshSince ??= received;
      // The first retained heartbeat can be part of an earlier coverage period.
      if (awaitingRenewal) {
        periodStart = deviceTimeHighWater;
        awaitingRenewal = false;
      }
    }

    const attention = new Set(row.attentionPositions);
    const finished = new Set(row.finishedPositions);
    for (const [index, value] of row.observations.entries()) {
      const parsed = ActivityReading.safeParse(value);
      if (parsed.success)
        observe(
          parsed.data,
          row,
          !row.evidence && received >= startOfWindow && received <= checked
            ? { attention: attention.has(index + 1), finished: finished.has(index + 1) }
            : undefined,
        );
    }
  }
  closePeriod(checked);

  return { sessions };
}

type AlertRow = Omit<Attention, "observedAt"> & {
  deviceId: string;
  observedAt: Date;
  attentionReceivedAt: Date;
  attentionSequence: number;
  attentionPosition: number;
};

function readAlerts(
  db: Prisma.TransactionClient,
  workspaceId: string,
  deviceIds: string,
  checkedAt: Date,
  newer: boolean,
  limit: number,
  cursor?: HerdrAlertCursor,
  includeBoundary = false,
) {
  const oldest = new Date(checkedAt.getTime() - freshnessMs);
  // A marker can be observed up to five seconds after receipt.
  const oldestReceipt = new Date(oldest.getTime() - receiptClockSkewMs);
  const [, , receiptTime, sequence, position, agentId] = cursor ?? [];
  const direction = newer ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const comparison = includeBoundary ? Prisma.sql`>=` : newer ? Prisma.sql`>` : Prisma.sql`<`;
  const boundary = receiptTime
    ? Prisma.sql`AND ("attentionReceivedAt", "attentionSequence", "attentionPosition", "agentSessionId")
        ${comparison} (${new Date(receiptTime)}, ${sequence}::integer, ${position}::integer, ${agentId})`
    : Prisma.empty;
  return db.$queryRaw<AlertRow[]>`
    SELECT c."deviceId", a."attentionReceiptId" AS "receiptId", a."agentSessionId", a."agentType",
        a."attentionAt" AS "observedAt", a."attentionReceivedAt", a."attentionSequence", a."attentionPosition"
    FROM "HerdrCoverage" c
    JOIN "HerdrDevice" d ON d."workspaceId" = c."workspaceId" AND d.id = c."deviceId"
    CROSS JOIN LATERAL (
      SELECT "attentionReceiptId", "agentSessionId", "agentType", "attentionAt",
          "attentionReceivedAt", "attentionSequence", "attentionPosition"
      FROM "HerdrAgentState"
      WHERE "workspaceId" = c."workspaceId" AND "deviceId" = c."deviceId"
          AND "periodSequence" = c."periodSequence"
          AND "attentionReceivedAt" > ${oldestReceipt} AND "attentionReceivedAt" <= ${checkedAt}
          AND "attentionAt" > ${oldest} AND "attentionAt" <= ${checkedAt}
          ${boundary}
      ORDER BY "attentionReceivedAt" ${direction}, "attentionSequence" ${direction},
          "attentionPosition" ${direction}, "agentSessionId" ${direction}
      LIMIT ${limit}
    ) a
    WHERE c."workspaceId" = ${workspaceId}::uuid
        AND c."deviceId" = ANY(string_to_array(${deviceIds}, ',')::uuid[])
        AND c."streamId" = d."streamId" AND c."heartbeatReceivedAt" > ${oldest}
    ORDER BY c."deviceId", a."attentionReceivedAt" ${direction}, a."attentionSequence" ${direction},
        a."attentionPosition" ${direction}, a."agentSessionId" ${direction}
  `;
}

export async function readInitialHerdrAlerts(
  db: Prisma.TransactionClient,
  workspaceId: string,
  deviceIds: string,
  checkedAt: Date,
) {
  if (!deviceIds) return new Map<string, AlertRow[]>();
  return groupDeviceRows(
    await readAlerts(db, workspaceId, deviceIds, checkedAt, false, attentionLimit + 1),
  );
}

// Only a live, carried boundary can move a cursor between durable streams.
// The origin baseline rules out an unrelated older stream on the same device.
export async function alertCursorScope(
  db: Prisma.TransactionClient,
  workspaceId: string,
  currentStream: string | null,
  checkedAt: Date,
  cursor: HerdrAlertCursor,
) {
  const [device, stream, time, sequence, position, agent] = cursor;
  const [source] = await db.$queryRaw<{ durableSessions: boolean; live: boolean }[]>`
    SELECT b."durableSessions", EXISTS (
      SELECT FROM "HerdrAgentState" a
      JOIN "HerdrCoverage" c USING ("workspaceId", "deviceId", "periodSequence")
      JOIN "HerdrSubmission" r ON r."workspaceId" = a."workspaceId"
        AND r."deviceId" = a."deviceId" AND r.id = a."attentionReceiptId"
      JOIN "HerdrSubmission" origin ON origin."workspaceId" = r."workspaceId"
        AND origin."deviceId" = r."deviceId" AND origin."streamId" = r."streamId" AND origin.sequence = 0
      WHERE a."workspaceId" = b."workspaceId" AND a."deviceId" = b."deviceId"
        AND c."streamId" = ${currentStream}::uuid AND origin."durableSessions" AND origin."sentAt" <= b."sentAt"
        AND a."agentSessionId" = ${agent} AND a."attentionReceivedAt" = ${new Date(time)}
        AND a."attentionSequence" = ${sequence} AND a."attentionPosition" = ${position}
        AND a."attentionAt" > ${new Date(checkedAt.getTime() - freshnessMs)} AND a."attentionAt" <= ${checkedAt}
    ) AS live
    FROM "HerdrSubmission" b WHERE b."workspaceId" = ${workspaceId}::uuid
      AND b."deviceId" = ${device}::uuid AND b."streamId" = ${stream}::uuid AND b.sequence = 0
  `;
  if (source?.durableSessions) return source.live ? "durable" : "restart";
  return stream === currentStream ? "legacy" : "restart";
}

async function listHerdrAttention(
  db: Prisma.TransactionClient,
  workspaceId: string,
  deviceId: string,
  streamId: string,
  checkedAt: Date,
  initial: AlertRow[],
  paging?: AlertPaging,
): Promise<AlertPage> {
  const oldestReceipt = new Date(checkedAt.getTime() - freshnessMs - receiptClockSkewMs);
  const readPage = (newer: boolean, limit: number, cursor: HerdrAlertCursor, inclusive = false) =>
    readAlerts(db, workspaceId, deviceId, checkedAt, newer, limit, cursor, inclusive);
  let rows = paging ? await readPage(paging.newer, attentionLimit + 1, paging.cursor) : initial;
  let restarted = false;
  let newer = paging?.newer;
  if (paging?.newer && (rows.length === 0 || (!paging.durable && rows.length < attentionLimit))) {
    restarted = paging.durable;
    rows = initial;
    paging = undefined;
    newer = false;
  } else if (paging?.durable && !newer && rows.length === 0) {
    // All older rows cleared. Read back through the validated boundary itself.
    newer = true;
    rows = await readPage(true, attentionLimit + 1, paging.cursor, true);
  }
  const page = rows.slice(0, attentionLimit);
  if (newer) page.reverse();
  const hasMore = rows.length > attentionLimit;
  const cursorFor = (row: (typeof rows)[number]): HerdrAlertCursor => [
    deviceId,
    streamId,
    row.attentionReceivedAt.toISOString(),
    row.attentionSequence,
    row.attentionPosition,
    row.agentSessionId,
  ];
  const last = page.at(-1);
  const olderCursor = last && cursorFor(last);
  const hasOlder = newer
    ? olderCursor !== undefined && (await readPage(false, 1, olderCursor)).length > 0
    : hasMore;
  const olderAlertCursor = hasOlder && olderCursor ? olderCursor.join("~") : null;
  let newerAlertCursor = null;
  if (paging && (!newer || hasMore)) {
    if (page[0]) {
      const newerCursor = cursorFor(page[0]);
      if (newer || (await readPage(true, 1, newerCursor)).length > 0) {
        newerAlertCursor = newerCursor.join("~");
      }
    } else if (!paging.durable) {
      const [, , time, sequence, position] = paging.cursor;
      // Start after the preceding position so the return page includes a live boundary alert.
      // Each position in a receipt can identify at most one alert.
      const returnKey: HerdrAlertCursor =
        position > 1
          ? [deviceId, streamId, time, sequence, position - 1, lastAgentId]
          : sequence > 1
            ? [deviceId, streamId, time, sequence - 1, HERDR_MAX_BATCH, lastAgentId]
            : [
                deviceId,
                streamId,
                new Date(Math.max(Date.parse(time) - 1, oldestReceipt.getTime())).toISOString(),
                2_147_483_647,
                HERDR_MAX_BATCH,
                lastAgentId,
              ];
      if ((await readPage(true, 1, returnKey)).length > 0) {
        newerAlertCursor = returnKey.join("~");
      }
    }
  }
  return {
    restarted,
    attention: page.map(({ receiptId, agentSessionId, agentType, observedAt }) => ({
      receiptId,
      agentSessionId,
      agentType,
      observedAt: observedAt.toISOString(),
    })),
    attentionTruncated: olderAlertCursor !== null,
    olderAlertCursor,
    newerAlertCursor,
  };
}

type RecentRow = ActivityRow & {
  sequence: number;
  deviceId: string;
  baselineAt?: Date | null;
  baselineReceipt?: Date;
  revokedAt?: Date | null;
  limited?: boolean;
};

export function groupDeviceRows<T extends { deviceId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.deviceId);
    if (group) group.push(row);
    else groups.set(row.deviceId, [row]);
  }
  return groups;
}

export async function readRecentHerdrRows(
  db: Prisma.TransactionClient,
  workspaceId: string,
  deviceIds: string,
  checkedAt: Date,
) {
  const windowStart = new Date(checkedAt.getTime() - windowMs);
  // Limit each device's receipts before the baseline join. Older baselines prove stream identity.
  const rows = await db.$queryRaw<RecentRow[]>`
    SELECT device.id AS "deviceId", device."revokedAt", activity.*
    FROM "HerdrDevice" device
    CROSS JOIN LATERAL (
      -- Keep the start of coverage even if the hour has no receipts.
      -- One extra receipt can precede the hour. The next detects a tie
      -- between streams at the cutoff, where UUID order is not time order.
      WITH recent AS MATERIALIZED (
        SELECT id, "streamId", sequence, kind, "sentAt", "receivedAt", observations, "attentionPositions" || "baselineAttention" AS "attentionPositions", "finishedPositions",
          row_number() OVER (ORDER BY "receivedAt" DESC, "streamId", sequence DESC) AS n
        FROM "HerdrSubmission"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = device.id
            AND "receivedAt" > ${new Date(windowStart.getTime() - freshnessMs)} AND "receivedAt" <= ${checkedAt}
        ORDER BY "receivedAt" DESC, "streamId", sequence DESC
        LIMIT ${receiptLimit + 2}
      ), omitted AS (
        SELECT * FROM recent WHERE n > ${receiptLimit} AND ("receivedAt" >= ${windowStart} OR n > ${receiptLimit + 1})
        ORDER BY n LIMIT 1
      ), retained AS (
        SELECT r.*, c."startedAt", c."heartbeatReceivedAt" AS "coveredThrough",
          max(r.n) FILTER (WHERE r.kind = 'heartbeat' AND c."heartbeatReceivedAt" IS NOT NULL)
            OVER () AS first_heartbeat,
          coalesce(o."receivedAt" >= ${windowStart}, false) AS limited,
          coalesce(o."receivedAt" = r."receivedAt" AND (
            o."streamId" <> r."streamId" OR o."receivedAt" = (SELECT "receivedAt" FROM recent WHERE n = ${receiptLimit + 2})
          ), false) AS "countsOnly"
        FROM recent r LEFT JOIN omitted o ON true
        LEFT JOIN "HerdrCoverage" c ON c."workspaceId" = ${workspaceId}::uuid
          AND c."deviceId" = device.id AND c."streamId" = r."streamId" AND c."periodSequence" = 0
          -- A fast reading can close an interval beyond the previous
          -- heartbeat's expiry. Keep receipt order for that check.
          AND NOT EXISTS (
            SELECT FROM recent WHERE kind = 'observations' AND "sentAt" > "receivedAt"
          )
        WHERE o.n IS NULL OR r.n < o.n
      )
      -- Only the current, uninterrupted period can prove all later heartbeats.
      -- Apply this reduction after the receipt limit so counts stay unchanged.
      SELECT r.*, b."sentAt" AS "baselineAt", b."receivedAt" AS "baselineReceipt"
      FROM retained r
      LEFT JOIN "HerdrSubmission" b ON b."workspaceId" = ${workspaceId}::uuid
          AND b."deviceId" = device.id AND b."streamId" = r."streamId"
          AND b.sequence = 0 AND b.kind = 'baseline'
      WHERE r.kind <> 'heartbeat' OR r."coveredThrough" IS NULL OR r.n = r.first_heartbeat
    ) activity
    WHERE device."workspaceId" = ${workspaceId}::uuid
        AND device.id = ANY(string_to_array(${deviceIds}, ',')::uuid[])
    ORDER BY device.id, activity."baselineAt", activity.sequence
  `;
  const groups = groupDeviceRows(rows);
  const starts = [...groups.values()].flatMap((group) => {
    const first = group[0]!;
    if (first.baselineAt === null) {
      first.limited = true;
      return [];
    }
    if (group.some((row) => row.countsOnly)) {
      first.limited = true;
      for (const row of group) {
        if (row.receivedAt.getTime() === first.receivedAt.getTime()) row.countsOnly = true;
      }
      return [];
    }
    return first.sequence || !first.startedAt ? [first] : [];
  });
  if (!starts.length) return groups;

  // Read the prefix once per device. The partial history index skips all
  // heartbeats. Period zero proves continuity from the baseline if receipt
  // one was a heartbeat. Otherwise replay the heartbeat receipts too.
  // Evidence supplies durations only. No marks contribute counts.
  const cutoffs = starts.map(
    (row) => Prisma.sql`(
    ${row.deviceId}::uuid, ${row.streamId}::uuid, ${row.sequence}::int,
    ${row.baselineAt}::timestamptz, ${row.baselineReceipt}::timestamptz,
    ${row.startedAt}::timestamptz, ${row.coveredThrough}::timestamptz
  )`,
  );
  const earlier = await db.$queryRaw<RecentRow[]>`
    SELECT f."deviceId", f."streamId", p.*, true AS evidence, ARRAY[]::integer[] AS "finishedPositions",
      CASE WHEN p.sequence = 0 THEN coalesce(f.start_time, prior.high) END AS "startedAt",
      prior.truncated AS limited
    FROM (VALUES ${Prisma.join(cutoffs)})
      AS f("deviceId", "streamId", cutoff, sent, received, start_time, last_heartbeat)
    LEFT JOIN "HerdrSubmission" h ON f.last_heartbeat IS NOT NULL
      AND h."workspaceId" = ${workspaceId}::uuid AND h."deviceId" = f."deviceId"
      AND h."streamId" = f."streamId" AND h.sequence = 1 AND h.kind = 'heartbeat'
    -- An earlier stream can raise the baseline time. Read only receipts
    -- whose send time could exceed it (intake allows five seconds ahead).
    LEFT JOIN LATERAL (
      SELECT max(prev."sentAt") FILTER (WHERE b."sentAt" < f.sent) AS high,
        count(*) > ${receiptLimit} AS truncated
      FROM (
        SELECT "streamId", "sentAt" FROM "HerdrSubmission"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = f."deviceId"
          AND "receivedAt" > f.sent - interval '5 seconds' AND "receivedAt" <= f.received
          AND f.start_time IS NULL
        ORDER BY "receivedAt" DESC, "streamId", sequence DESC LIMIT ${receiptLimit + 1}
      ) prev
      JOIN "HerdrSubmission" b ON b."workspaceId" = ${workspaceId}::uuid
        AND b."deviceId" = f."deviceId" AND b."streamId" = prev."streamId" AND b.sequence = 0
    ) prior ON true
    CROSS JOIN LATERAL (
      WITH changes AS MATERIALIZED (
       SELECT id, sequence, kind, "sentAt", "receivedAt", observations, "attentionPositions"
       FROM "HerdrSubmission"
       WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = f."deviceId"
         AND "streamId" = f."streamId" AND sequence < greatest(1, f.cutoff) AND kind <> 'heartbeat'
       ORDER BY sequence DESC LIMIT ${changeLimit}
      ), continuous AS (
        -- Earlier changes can end intervals inside the hour. As in the recent
        -- read, replay heartbeats if a fast reading could cross expiry.
        SELECT f.last_heartbeat WHERE h.id IS NOT NULL AND NOT EXISTS (
          SELECT FROM changes WHERE kind = 'observations' AND "sentAt" > "receivedAt"
            AND "sentAt" > ${windowStart}
        )
      )
      SELECT *, NULL::timestamptz AS "coveredThrough" FROM changes
      WHERE (SELECT sum(jsonb_array_length(observations)) FROM changes) <= ${readingLimit}
      UNION ALL
      SELECT h.id, h.sequence, h.kind, h."sentAt", h."receivedAt", h.observations,
        h."attentionPositions", last_heartbeat FROM continuous WHERE f.cutoff > 1
      UNION ALL
      SELECT id, sequence, kind, "sentAt", "receivedAt", observations, "attentionPositions", NULL::timestamptz
      FROM "HerdrSubmission"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = f."deviceId"
        AND "streamId" = f."streamId" AND kind = 'heartbeat'
        AND NOT EXISTS (SELECT FROM continuous)
        AND f.cutoff <= ${coverageLimit} AND sequence < f.cutoff
    ) p
    ORDER BY f."deviceId", p.sequence
  `;
  const prefixes = groupDeviceRows(earlier);
  for (const first of starts) {
    const prefix = prefixes.get(first.deviceId) ?? [];
    if (
      prefix[0]?.sequence !== 0 ||
      prefix[0].limited ||
      (first.sequence && !prefix[1]?.coveredThrough && prefix.length !== first.sequence)
    ) {
      first.limited = true;
      if (!first.sequence) first.countsOnly = true;
      continue;
    }
    if (!first.sequence) {
      first.startedAt = prefix[0].startedAt;
      continue;
    }
    const group = groups.get(first.deviceId)!;
    groups.set(first.deviceId, [...prefix, ...group]);
  }
  return groups;
}

export async function summarizeRecentHerdrActivity(
  db: Prisma.TransactionClient,
  workspaceId: string,
  deviceId: string,
  liveStreamId: string | null,
  checkedAt: Date,
  associations: Awaited<ReturnType<typeof listAssociations>>,
  rows: RecentRow[],
  initialAlerts: AlertRow[],
  paging?: AlertPaging,
): Promise<Pick<Device, "activity"> & AlertPage> {
  const windowStart = new Date(checkedAt.getTime() - windowMs);
  const first = rows.find((row) => !row.evidence);
  const { sessions } = summarizeHerdrActivity(
    rows.filter(({ baselineAt }) => baselineAt !== null),
    windowStart,
    checkedAt,
    first?.revokedAt,
  );

  const projectSessions = new Map<string, { label: string; sessions: Set<Totals> }>();
  for (const { agent, target, projectLabel, durable } of associations) {
    if (agent.deviceId !== deviceId) continue;
    for (const type of herdrAgentTypes) {
      const total = sessions.get(sessionKey(agent.streamId, agent.agentSessionId, type, durable));
      if (!total) continue;
      const project = projectSessions.get(target.projectId) ?? {
        label: projectLabel,
        sessions: new Set<Totals>(),
      };
      project.sessions.add(total);
      projectSessions.set(target.projectId, project);
    }
  }

  return {
    activity: {
      windowStart: windowStart.toISOString(),
      limited: first?.limited ?? false,
      byAgentType: sumByAgentType(sessions.values()),
      byProject: [...projectSessions].map(([projectId, project]) => ({
        projectId,
        label: project.label,
        byAgentType: sumByAgentType(project.sessions),
      })),
    },
    ...(liveStreamId
      ? await listHerdrAttention(
          db,
          workspaceId,
          deviceId,
          liveStreamId,
          checkedAt,
          initialAlerts,
          paging,
        )
      : {
          attention: [],
          attentionTruncated: false,
          olderAlertCursor: null,
          newerAlertCursor: null,
        }),
  };
}
