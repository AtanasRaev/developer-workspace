import "server-only";
import { Temporal } from "@js-temporal/polyfill";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { getLogger } from "@/lib/logger";
import { freshnessMs } from "./activity-core";
import {
  dayBounds,
  evidenceStart,
  historyLookaheadMs,
  type HistoryRow,
  summarizeHerdrDay,
} from "./history-day";

const maxReceipts = 20_000;
const maxPrefix = 20_000;
const graceMs = 10 * 60_000;

type Device = { workspaceId: string; deviceId: string };
type Session = ReturnType<typeof summarizeHerdrDay> extends Map<string, infer S> ? S : never;

export function localDay(receivedAt: Date, zone: string | null) {
  const instant = Temporal.Instant.fromEpochMilliseconds(receivedAt.getTime());
  let local;
  try {
    local = instant.toZonedDateTimeISO(zone ?? "UTC");
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    local = instant.toZonedDateTimeISO("UTC");
  }
  const date = local.toPlainDate().toString();
  return { ...dayBounds(date, local.timeZoneId), date: new Date(date) };
}

function sessionParts(session: Session, release?: number) {
  const { durable, streamId, agentSessionId, agentType, firstAt, lastAt } = session;
  const identity = { durable, streamId, agentSessionId, agentType };
  if (release === undefined) {
    const { working, blocked, idle, done, noData, observations, attentionEvents, finishedTurns } =
      session;
    return [
      {
        ...identity,
        part: 0,
        firstAt: new Date(firstAt),
        lastAt: new Date(lastAt),
        working,
        blocked,
        idle,
        done,
        noData,
        observations,
        attentionEvents,
        finishedTurns,
      },
    ];
  }
  // Split the completed timeline so a gap across release stays in both parts.
  // An observation exactly at release belongs to the second part.
  const ranges = [
    [-Infinity, release],
    [release, Infinity],
  ] as const;
  return ranges.flatMap(([from, to], part) => {
    const includes = (at: number) => from <= at && at < to;
    const start = Math.max(from, firstAt);
    const end = Math.min(to, lastAt);
    const observations = session.observationTimes.filter(includes).length;
    if (start >= end && !observations) return [];
    const totals = { working: 0, blocked: 0, idle: 0, done: 0, noData: 0 };
    for (const interval of session.intervals) {
      totals[interval.state] += Math.max(
        0,
        Math.min(to, interval.end) - Math.max(from, interval.start),
      );
    }
    const marks = session.marks.filter(({ at }) => includes(at));
    return [
      {
        ...identity,
        part,
        firstAt: new Date(start),
        lastAt: new Date(end),
        ...totals,
        observations,
        finishedTurns: marks.filter(({ kind }) => kind === "finished").length,
        attentionEvents: marks.filter(({ kind }) => kind === "attention").length,
      },
    ];
  });
}

function tooLarge() {
  getLogger({ bindRequest: false }).warn(
    { event: "HERDR_HISTORY_TOO_LARGE" },
    "Herdr history exceeds the receipt limit",
  );
}

async function readEvidence(
  tx: Prisma.TransactionClient,
  { workspaceId, deviceId }: Device,
  startAt: Date,
  end: Date,
) {
  const baseline = await tx.herdrSubmission.findFirst({
    where: {
      workspaceId,
      deviceId,
      kind: "baseline",
      receivedAt: { lt: evidenceStart(startAt, []) },
    },
    orderBy: { sentAt: "desc" },
    select: { sentAt: true, receivedAt: true, streamId: true },
  });
  const from = evidenceStart(startAt, baseline ? [baseline] : []);
  const until = new Date(end.getTime() + historyLookaheadMs);
  const collapseBefore = new Date(startAt.getTime() - historyLookaheadMs);
  const stream = baseline?.streamId ?? null;

  // Keep the baseline, gaps, preceding stream clock evidence and the full
  // midnight window. Older marks and closed intervals cannot reach the day.
  // The last heartbeat period supplies coverage. Its predecessor preserves
  // the expiry at renewal, which clears all earlier open states.
  //
  // Within a stream the first maximum observedAt replaces the session state.
  // Keep it and every later batch for ties, unknown, type changes and clock
  // reversals. A maximum below the period start cannot affect that period.
  // Intake uses fixed-width UTC timestamps. The state key excludes the type.
  //
  // Keep the maximum send before the last period and before the uncompressed
  // tail for renewal. Each send covers its observations. At renewal, omitted
  // beats are too old to raise the clock (90 s > 60 s delay + 5 s skew).
  return tx.$queryRaw<HistoryRow[]>`
    WITH beats AS (
      SELECT sequence, "receivedAt", lag("receivedAt") OVER (ORDER BY sequence) AS prior
      FROM "HerdrSubmission"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = ${deviceId}::uuid
        AND "streamId" = ${stream}::uuid AND kind = 'heartbeat'
        AND "receivedAt" >= ${from} AND "receivedAt" < ${collapseBefore}
    ), numbered AS (
      SELECT sequence, "receivedAt", count(*) FILTER (
        WHERE "receivedAt" - prior >= ${freshnessMs}::int * interval '1 millisecond'
      ) OVER (ORDER BY sequence) AS period
      FROM beats
    ), periods AS (
      SELECT min(sequence) AS sequence, max("receivedAt") AS "coveredThrough"
      FROM numbered GROUP BY period ORDER BY period DESC LIMIT 2
    ), batches AS MATERIALIZED (
      SELECT sequence, "sentAt", observations FROM "HerdrSubmission"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = ${deviceId}::uuid
        AND "streamId" = ${stream}::uuid AND kind = 'observations'
        AND "receivedAt" >= ${from} AND "receivedAt" < ${collapseBefore}
    ), readings AS MATERIALIZED (
      SELECT sequence, reading->>'agentSessionId' AS agent,
        (reading->>'observedAt') COLLATE "C" AS observed
      FROM batches CROSS JOIN LATERAL jsonb_array_elements(observations) reading
    ), peaks AS (
      SELECT DISTINCT ON (agent) agent, sequence AS first_maximum
      FROM readings ORDER BY agent, observed DESC, sequence
    ), retained AS (
      SELECT readings.sequence FROM readings JOIN peaks USING (agent) WHERE sequence >= first_maximum
      UNION ALL
      (SELECT sequence FROM batches ORDER BY "sentAt" DESC LIMIT 1)
      UNION ALL
      (SELECT sequence FROM batches WHERE sequence < (SELECT max(sequence) FROM periods)
       ORDER BY "sentAt" DESC LIMIT 1)
    ), prefix AS MATERIALIZED (
      SELECT s.id, s."streamId", s.sequence, s.kind, s."sentAt", s."receivedAt", s.observations,
        s."durableSessions", s."attentionPositions", s."baselineAttention", s."finishedPositions",
        p."coveredThrough"
      FROM "HerdrSubmission" s
      LEFT JOIN periods p ON s."streamId" = ${stream}::uuid AND s.sequence = p.sequence
      LEFT JOIN (SELECT DISTINCT sequence FROM retained) r ON s.sequence = r.sequence
      WHERE s."workspaceId" = ${workspaceId}::uuid AND s."deviceId" = ${deviceId}::uuid
        AND s."receivedAt" >= ${from} AND s."receivedAt" < ${startAt}
        AND (s.kind IN ('baseline', 'gap') OR s."streamId" IS DISTINCT FROM ${stream}::uuid
          OR s."receivedAt" >= ${collapseBefore} OR p.sequence IS NOT NULL
          OR r.sequence IS NOT NULL)
      LIMIT ${maxPrefix + 1}
    ), evidence AS (
      SELECT * FROM prefix
      UNION ALL
      SELECT id, "streamId", sequence, kind, "sentAt", "receivedAt", observations,
        "durableSessions", "attentionPositions", "baselineAttention", "finishedPositions",
        NULL::timestamptz
      FROM "HerdrSubmission"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = ${deviceId}::uuid
        AND "receivedAt" BETWEEN ${startAt} AND ${until}
    )
    SELECT * FROM evidence
    -- The day has at least one receipt. Return no payload on prefix overflow.
    WHERE (SELECT count(*) FROM prefix) <= ${maxPrefix}
  `;
}

async function tryWriter(tx: Prisma.TransactionClient, deviceId: string) {
  const [writer] = await tx.$queryRaw<[{ locked: boolean }]>`
    SELECT pg_try_advisory_xact_lock(hashtextextended('herdr-history:' || (${deviceId}::uuid)::text, 0)) AS locked
  `;
  return writer.locked;
}

async function saveNext(tx: Prisma.TransactionClient, device: Device, checkedAt: Date) {
  const { workspaceId, deviceId } = device;
  if (!(await tryWriter(tx, deviceId))) return false;
  const previous = await tx.herdrHistoryDay.findFirst({
    where: device,
    orderBy: { startAt: "desc" },
    select: { endAt: true },
  });
  const next = await tx.herdrSubmission.findFirst({
    where: { ...device, receivedAt: { gte: previous?.endAt } },
    orderBy: { receivedAt: "asc" },
    select: { receivedAt: true },
  });
  if (!next) return false;
  const [owner] = await tx.$queryRaw<{ timezone: string | null; revokedAt: Date | null }[]>`
    SELECT p.timezone, d."revokedAt" FROM "HerdrDevice" d
    LEFT JOIN "UserPreferences" p ON p."userId" = d."userId"
    WHERE d."workspaceId" = ${workspaceId}::uuid AND d.id = ${deviceId}::uuid
  `;
  if (!owner) return false;
  const { start, end, date, timeZone } = localDay(next.receivedAt, owner.timezone);
  if (end.getTime() + graceMs > checkedAt.getTime()) return false;
  const startAt = previous && previous.endAt > start ? previous.endAt : start;
  const day = { ...device, startAt, endAt: end };

  const result = await calculateDay(tx, { ...day, timeZone }, checkedAt, owner.revokedAt);
  if (!result) {
    await tx.herdrHistoryDay.create({ data: { ...day, date, timeZone, complete: false } });
    return "incomplete";
  }
  const { data } = result;
  await tx.herdrHistoryDay.create({ data: { ...day, date, timeZone } });
  if (data.length) await tx.herdrHistorySession.createMany({ data });
  return "complete";
}

export async function calculateDay(
  tx: Prisma.TransactionClient,
  bounds: Device & { startAt: Date; endAt: Date; timeZone: string },
  checkedAt: Date,
  revokedAt: Date | null,
) {
  const { timeZone, workspaceId, deviceId, startAt, endAt: end } = bounds;
  const device = { workspaceId, deviceId };
  const day = { ...device, startAt, endAt: end };
  // Check the day before transferring any payload. A continuous stream can
  // have a longer prefix even when every individual day fits.
  // On a device with only a few days, PostgreSQL can prefer a table scan
  // even for the midnight prefix. Keep index access for these range reads.
  await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
  const overflow = await tx.herdrSubmission.findFirst({
    where: { ...device, receivedAt: { gte: startAt, lt: end } },
    orderBy: { receivedAt: "asc" },
    skip: maxReceipts,
    select: { receivedAt: true },
  });
  const rows = overflow ? [] : await readEvidence(tx, device, startAt, end);
  await tx.$executeRaw`SET LOCAL enable_seqscan = DEFAULT`;
  if (!rows.length) return null;
  const releases = await tx.herdrAgentSession.findMany({
    where: { ...device, releasedAt: { gte: startAt, lt: end } },
    select: { agentSessionId: true, releasedAt: true },
  });
  const cuts = new Map(releases.map((r) => [r.agentSessionId, r.releasedAt!.getTime()]));
  const sessions = summarizeHerdrDay(rows, { start: startAt, end, timeZone }, checkedAt, revokedAt);
  const data = Array.from(sessions.values()).flatMap((session) =>
    sessionParts(session, session.durable ? cuts.get(session.agentSessionId) : undefined).map(
      (part) => ({ ...day, ...part }),
    ),
  );
  return { data, sessions };
}

// Call with the authorized workspace and device before reading history.
export async function saveFinishedDays(deviceId: string, workspaceId: string, limit = 2) {
  const db = getDb();
  // Wait for pending intake and profile releases. The device lock ends here.
  // Intake assigns database time under this lock and rejects decreases per
  // device. Unless the clock steps back, new receipts are beyond end + 125 s.
  const clock = await db.$transaction(async (tx) => {
    if (!(await tryWriter(tx, deviceId))) return null;
    const [row] = await tx.$queryRaw<{ checkedAt: Date }[]>`
    SELECT statement_timestamp() AS "checkedAt" FROM "HerdrDevice"
    WHERE "workspaceId" = ${workspaceId}::uuid AND id = ${deviceId}::uuid FOR NO KEY UPDATE
  `;
    return row;
  });
  if (!clock) return 0;
  let saved = 0;
  while (saved < limit) {
    const added = await db.$transaction((tx) =>
      saveNext(tx, { workspaceId, deviceId }, clock.checkedAt),
    );
    if (!added) break;
    if (added === "incomplete") tooLarge();
    saved++;
  }
  return saved;
}
