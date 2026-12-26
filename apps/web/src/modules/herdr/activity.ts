import "server-only";
import {
  HerdrReading,
  type HerdrAlertCursor,
  type HerdrMonitoring,
} from "@devws/contracts/herdr-monitoring";
import { HERDR_MAX_BATCH, herdrAgentTypes } from "@devws/contracts/herdr-values";
import { Prisma } from "@/generated/prisma/client";
import type { listAssociations } from "./associations";

type Device = HerdrMonitoring["devices"][number];
type Reading = Device["readings"][number];
type Totals = Device["activity"]["byAgentType"][number];
type Attention = Device["attention"][number];
type AlertPage = Pick<
  Device,
  "attention" | "attentionTruncated" | "olderAlertCursor" | "newerAlertCursor"
>;
type AlertPaging = { cursor: HerdrAlertCursor; newer: boolean };

const freshnessMs = 90_000;
const receiptClockSkewMs = 5_000;
const windowMs = 3_600_000;
const receiptLimit = 256;
const attentionLimit = 20;
const lastAgentId = "ffffffff-ffff-4fff-bfff-ffffffffffff";

type ActivityRow = {
  sequence?: number;
  id: string;
  streamId: string;
  kind: "baseline" | "gap" | "heartbeat" | "observations";
  sentAt: Date;
  receivedAt: Date;
  observations: unknown[];
  attentionPositions: number[];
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
    group.observedMilliseconds.idle += session.observedMilliseconds.idle;
    group.observedMilliseconds.working += session.observedMilliseconds.working;
    group.observedMilliseconds.blocked += session.observedMilliseconds.blocked;
    group.observedMilliseconds.done += session.observedMilliseconds.done;
  }
  return [...groups.values()].sort((a, b) => a.agentType.localeCompare(b.agentType));
}

type Coverage = {
  complete: boolean;
  streamId: string;
  startedAt: Date;
  firstHeartbeat: Date;
  lastHeartbeat: Date;
  observations: unknown[];
};

export function summarizeHerdrActivity(
  ordered: ActivityRow[],
  windowStart: Date,
  checkedAt: Date,
  initial?: Coverage,
  revokedAt?: Date | null,
) {
  type Sample = {
    at: number;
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
  let streamId = initial?.streamId;
  let heartbeat = initial?.lastHeartbeat.getTime();
  let freshSince = initial?.firstHeartbeat.getTime();
  let baselineReceipt: number | undefined;
  let periodStart = initial?.startedAt.getTime();
  let deviceTimeHighWater = -Infinity;
  let awaitingRenewal = false;
  let priorReceipt: number | undefined;
  let omittedHighWater: number | undefined;

  function totalFor(agentSessionId: string, agentType: Reading["agentType"]) {
    const key = `${streamId}:${agentSessionId}:${agentType}`;
    const total = sessions.get(key) ?? {
      agentType,
      sessions: 1,
      observations: 0,
      attentionEvents: 0,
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
      totalFor(agent, sample.agentType).observedMilliseconds[sample.status] += end - start;
    }
  }

  function closePeriod(until: number) {
    for (const [agent, sample] of previous) close(agent, sample, until);
  }

  function observe(reading: Reading, baseline: boolean, marked?: boolean) {
    const { agentSessionId, status, agentType } = reading;
    const at = Date.parse(reading.observedAt);
    deviceTimeHighWater = Math.max(deviceTimeHighWater, at);
    // Earlier evidence can supply a duration, but never a count.
    if (marked !== undefined && at >= startOfWindow && at <= checked) {
      const total = totalFor(agentSessionId, agentType);
      total.observations++;
      if (marked) total.attentionEvents++;
    }
    if (periodStart !== undefined && at < periodStart) return;
    const latest = latestObservedAt.get(agentSessionId) ?? omittedHighWater;
    const prior = previous.get(agentSessionId);
    // Match mark_herdr_attention. Unknown can clear a state at the same time.
    const inOrder = latest === undefined || at > latest || (status === "unknown" && at === latest);
    if (inOrder) latestObservedAt.set(agentSessionId, at);
    if (heartbeat === undefined && !baseline) {
      previous.delete(agentSessionId);
    } else if (inOrder) {
      if (prior && prior.agentType === agentType) close(agentSessionId, prior, at);
      previous.set(agentSessionId, { at, status, agentType });
    } else if (prior?.at !== at || prior.status !== status || prior.agentType !== agentType) {
      previous.delete(agentSessionId);
    }
  }

  if (initial) {
    for (const reading of readings(initial.observations)) observe(reading, false);
  }

  for (const row of ordered) {
    const received = row.receivedAt.getTime();
    const sent = row.sentAt.getTime();
    deviceTimeHighWater = Math.max(deviceTimeHighWater, sent);
    const coverageReceipt = heartbeat ?? baselineReceipt;
    const streamChanged = row.streamId !== streamId;
    const expired = coverageReceipt !== undefined && received >= coverageReceipt + freshnessMs;
    const reset = streamChanged || row.kind === "baseline";
    if (reset) {
      latestObservedAt.clear();
      omittedHighWater = undefined;
    }
    // A missing prefix may contain a newer reading for an unseeded
    // agent. Intake allows device time up to five seconds ahead.
    if (row === ordered[0] && row.sequence && !initial?.complete) {
      omittedHighWater = received + receiptClockSkewMs;
    }
    if (
      reset ||
      row.kind === "gap" ||
      expired ||
      (priorReceipt !== undefined && received < priorReceipt)
    ) {
      closePeriod(reset || row.kind === "gap" ? Math.min(received, sent) : received);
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
      // A saved continuous period can include later heartbeats.
      heartbeat = Math.max(heartbeat ?? received, received);
      freshSince ??= received;
      // The first retained heartbeat can be part of an earlier coverage period.
      if (awaitingRenewal) {
        periodStart = deviceTimeHighWater;
        awaitingRenewal = false;
      }
    }

    const markedPositions = new Set(row.attentionPositions);
    for (const [index, value] of row.observations.entries()) {
      const parsed = HerdrReading.safeParse(value);
      if (parsed.success)
        observe(
          parsed.data,
          row.kind === "baseline",
          received >= startOfWindow ? markedPositions.has(index + 1) : undefined,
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
) {
  const oldest = new Date(checkedAt.getTime() - freshnessMs);
  // A marker can be observed up to five seconds after receipt.
  const oldestReceipt = new Date(oldest.getTime() - receiptClockSkewMs);
  const [, , receiptTime, sequence, position, agentId] = cursor ?? [];
  const direction = newer ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const comparison = newer ? Prisma.sql`>` : Prisma.sql`<`;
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
  const readPage = (newer: boolean, limit: number, cursor: HerdrAlertCursor) =>
    readAlerts(db, workspaceId, deviceId, checkedAt, newer, limit, cursor);
  const rows = paging ? await readPage(paging.newer, attentionLimit + 1, paging.cursor) : initial;
  if (paging?.newer && rows.length < attentionLimit) {
    return listHerdrAttention(db, workspaceId, deviceId, streamId, checkedAt, initial);
  }
  const page = rows.slice(0, attentionLimit);
  if (paging?.newer) page.reverse();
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
  const hasOlder = paging?.newer
    ? olderCursor !== undefined && (await readPage(false, 1, olderCursor)).length > 0
    : hasMore;
  const olderAlertCursor = hasOlder && olderCursor ? olderCursor.join("~") : null;
  let newerAlertCursor = null;
  if (paging && (!paging.newer || hasMore)) {
    if (page[0]) {
      const newerCursor = cursorFor(page[0]);
      if (paging.newer || (await readPage(true, 1, newerCursor)).length > 0) {
        newerAlertCursor = newerCursor.join("~");
      }
    } else {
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
  baselineAt: Date | null;
  limited: boolean;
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
    SELECT device.id AS "deviceId", activity.*
    FROM "HerdrDevice" device
    CROSS JOIN LATERAL (
      WITH recent AS MATERIALIZED (
        SELECT id, "streamId", sequence, kind, "sentAt", "receivedAt", observations, "attentionPositions"
        FROM "HerdrSubmission"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = device.id
            AND "receivedAt" >= ${windowStart} AND "receivedAt" <= ${checkedAt}
        ORDER BY "receivedAt" DESC, "streamId", sequence DESC
        LIMIT ${receiptLimit + 1}
      ), bounded AS (
        SELECT * FROM recent ORDER BY "receivedAt" DESC, "streamId", sequence DESC LIMIT ${receiptLimit}
      ), boundary AS (
        -- A gap or a replacement stream can remove the saved state. Read
        -- the preceding pair by index only when it borders the retained rows.
        SELECT id, "streamId", sequence, kind, "sentAt", "receivedAt", observations, "attentionPositions"
        FROM "HerdrSubmission"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = device.id
            AND "receivedAt" < ${windowStart} AND "receivedAt" > ${new Date(windowStart.getTime() - 2 * freshnessMs)}
            AND (SELECT count(*) FROM recent) <= ${receiptLimit}
        ORDER BY "receivedAt" DESC, "streamId", sequence DESC
        LIMIT 2
      )
      SELECT r.*, b."sentAt" AS "baselineAt", (SELECT count(*) FROM recent) > ${receiptLimit} AS limited
      FROM (SELECT * FROM bounded UNION ALL SELECT * FROM boundary) r
      LEFT JOIN "HerdrSubmission" b ON b."workspaceId" = ${workspaceId}::uuid
          AND b."deviceId" = device.id AND b."streamId" = r."streamId"
          AND b.sequence = 0 AND b.kind = 'baseline'
    ) activity
    WHERE device."workspaceId" = ${workspaceId}::uuid
        AND device.id = ANY(string_to_array(${deviceIds}, ',')::uuid[])
    ORDER BY device.id, activity."baselineAt", activity.sequence
  `;
  return groupDeviceRows(rows);
}

export type CurrentAgent = {
  deviceId: string;
  streamId: string;
  value: unknown;
  sequence: number;
  seed: unknown;
  periodSequence: number | null;
  period: number;
  startedAt: Date;
  firstHeartbeat: Date | null;
  lastHeartbeat: Date | null;
  revokedAt: Date | null;
};

type History = Pick<RecentRow, "streamId" | "sequence" | "observations">;

// Reuse the monitor's bounded state and history reads. The trigger changes
// the period on a gap or expiry. Confirm its first heartbeat by sequence.
function initialCoverage(
  current: CurrentAgent[],
  history: History[],
  first?: RecentRow,
): Coverage | undefined {
  const saved = current[0];
  if (!saved?.firstHeartbeat || !saved.lastHeartbeat) return;
  const { streamId, startedAt, firstHeartbeat, lastHeartbeat, period } = saved;
  const before = first?.sequence ?? Infinity;
  if (
    first &&
    (first.sequence === 0 ||
      first.streamId !== streamId ||
      first.baselineAt === null ||
      before < period)
  )
    return;

  // If history reaches the baseline, replay all earlier changes in order.
  // Otherwise only carry agents whose last receipt is their ordered state.
  const earlier = history.filter((row) => row.streamId === streamId && row.sequence < before);
  const complete = period === 0 && earlier.at(-1)?.sequence === 0;
  const observations = complete
    ? earlier.reverse().flatMap((row) => row.observations)
    : current.filter((a) => a.periodSequence === period && a.sequence < before).map((a) => a.seed);
  return { streamId, startedAt, firstHeartbeat, lastHeartbeat, observations, complete };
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
  current: CurrentAgent[],
  history: History[],
  paging?: AlertPaging,
): Promise<Pick<Device, "activity"> & AlertPage> {
  const windowStart = new Date(checkedAt.getTime() - windowMs);
  const recent = rows.filter((row) => row.receivedAt >= windowStart);
  const initial = initialCoverage(current, history, recent[0]);
  const { sessions } = summarizeHerdrActivity(
    (initial ? recent : rows).filter(({ baselineAt }) => baselineAt !== null),
    windowStart,
    checkedAt,
    initial,
    current[0]?.revokedAt,
  );

  const projectSessions = new Map<string, { label: string; sessions: Set<Totals> }>();
  for (const { agent, target, projectLabel } of associations) {
    if (agent.deviceId !== deviceId) continue;
    for (const type of herdrAgentTypes) {
      const total = sessions.get(`${agent.streamId}:${agent.agentSessionId}:${type}`);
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
      limited: rows[0]?.limited ?? false,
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
