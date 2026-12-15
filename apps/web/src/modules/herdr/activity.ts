import "server-only";
import { HerdrReading, type HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import { herdrAgentTypes } from "@devws/contracts/herdr-values";
import type { Prisma } from "@/generated/prisma/client";
import type { listAssociations } from "./associations";

type Device = HerdrMonitoring["devices"][number];
type Reading = Device["readings"][number];
type Totals = Device["activity"]["byAgentType"][number];
type Attention = Device["attention"][number];

const freshnessMs = 90_000;
const receiptClockSkewMs = 5_000;
const windowMs = 3_600_000;
const receiptLimit = 256;
const attentionLimit = 20;

type ActivityRow = {
  id: string;
  streamId: string;
  kind: "baseline" | "gap" | "heartbeat" | "observations";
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

export function summarizeHerdrActivity(
  ordered: ActivityRow[],
  windowStart: Date | null,
  checkedAt: Date,
  liveStreamId: string | null,
) {
  type Sample = {
    at: number;
    status: Reading["status"];
    agentType: Reading["agentType"];
  };
  const sessions = new Map<string, Totals>();
  const latestObservedAt = new Map<string, number>();
  const previous = new Map<string, Sample>();
  const attention = new Map<string, Attention>();
  const startOfWindow = windowStart?.getTime();
  const checked = checkedAt.getTime();
  let streamId: string | undefined;
  let heartbeat: number | undefined;
  let freshSince: number | undefined;
  let priorReceipt: number | undefined;

  for (const row of ordered) {
    const received = row.receivedAt.getTime();
    if (row.streamId !== streamId) latestObservedAt.clear();
    if (
      row.streamId !== streamId ||
      row.kind === "gap" ||
      (heartbeat !== undefined && received >= heartbeat + freshnessMs) ||
      (priorReceipt !== undefined && received < priorReceipt)
    ) {
      previous.clear();
      attention.clear();
      heartbeat = undefined;
      freshSince = undefined;
    }
    streamId = row.streamId;
    priorReceipt = received;
    if (row.kind === "heartbeat") {
      heartbeat = received;
      freshSince ??= received;
    }

    const markedPositions = new Set(row.attentionPositions);
    for (const [index, value] of row.observations.entries()) {
      const parsed = HerdrReading.safeParse(value);
      if (!parsed.success) continue;
      const reading = parsed.data;
      const { agentSessionId, status, agentType } = reading;
      const at = Date.parse(reading.observedAt);
      const marked = markedPositions.has(index + 1);
      const latest = latestObservedAt.get(agentSessionId);
      // Match mark_herdr_attention. A known state must advance the time
      // for this agent. Unknown can also clear the state at the same time.
      const inOrder =
        latest === undefined || at > latest || (status === "unknown" && at === latest);
      if (inOrder) latestObservedAt.set(agentSessionId, at);
      if (startOfWindow !== undefined) {
        const prior = previous.get(agentSessionId);
        if (at >= startOfWindow && at <= checked) {
          const key = `${row.streamId}:${agentSessionId}:${agentType}`;
          const total = sessions.get(key) ?? {
            agentType,
            sessions: 1,
            observations: 0,
            attentionEvents: 0,
            observedMilliseconds: { idle: 0, working: 0, blocked: 0, done: 0 },
          };
          total.observations += 1;
          if (marked) total.attentionEvents += 1;
          if (
            inOrder &&
            prior &&
            prior.status !== "unknown" &&
            prior.agentType === agentType &&
            freshSince !== undefined &&
            heartbeat !== undefined
          ) {
            const start = Math.max(prior.at, freshSince, startOfWindow);
            const end = Math.min(at, prior.at + freshnessMs, heartbeat + freshnessMs);
            total.observedMilliseconds[prior.status] += Math.max(0, end - start);
          }
          sessions.set(key, total);
        }
        // A known repeat at the same time leaves a covered reading open.
        const covered = heartbeat !== undefined || row.kind === "baseline";
        const repeat =
          !inOrder &&
          at === latest &&
          prior?.at === at &&
          prior.status === status &&
          prior.agentType === agentType;
        if (covered && inOrder) {
          previous.set(agentSessionId, { at, status, agentType });
        } else if (!covered || !repeat) {
          previous.delete(agentSessionId);
        }
      }

      if (!inOrder || row.streamId !== liveStreamId) continue;
      if (status !== "blocked" || attention.get(agentSessionId)?.agentType !== agentType) {
        attention.delete(agentSessionId);
      }
      if (marked && status === "blocked") {
        attention.set(agentSessionId, {
          receiptId: row.id,
          agentSessionId,
          agentType,
          observedAt: reading.observedAt,
        });
      }
    }
  }

  return {
    sessions,
    attention:
      streamId === liveStreamId && heartbeat !== undefined && checked < heartbeat + freshnessMs
        ? [...attention.values()]
            .filter(({ observedAt }) => {
              const at = Date.parse(observedAt);
              return at <= checked && at > checked - freshnessMs;
            })
            .reverse()
            .slice(0, attentionLimit)
        : [],
  };
}

async function listHerdrAttention(
  db: Prisma.TransactionClient,
  workspaceId: string,
  deviceId: string,
  streamId: string,
  checkedAt: Date,
) {
  // A marked reading may be up to five seconds ahead of its receipt. Its
  // preceding heartbeat can be up to 90 seconds before that receipt.
  const coverageStart = new Date(checkedAt.getTime() - 2 * freshnessMs - receiptClockSkewMs);
  const rows = await db.$queryRaw<ActivityRow[]>`
    SELECT s.id, s."streamId", s.kind, s."receivedAt", s.observations, s."attentionPositions"
    FROM "HerdrSubmission" s
    WHERE s."workspaceId" = ${workspaceId}::uuid AND s."deviceId" = ${deviceId}::uuid
        AND s."streamId" = ${streamId}::uuid
        AND s."receivedAt" >= ${coverageStart} AND s."receivedAt" <= ${checkedAt}
        AND EXISTS (
          SELECT FROM "HerdrSubmission" b
          WHERE b."workspaceId" = ${workspaceId}::uuid AND b."deviceId" = ${deviceId}::uuid
              AND b."streamId" = ${streamId}::uuid AND b.sequence = 0 AND b.kind = 'baseline'
        )
    ORDER BY s.sequence
  `;
  return summarizeHerdrActivity(rows, null, checkedAt, streamId).attention;
}

export async function listRecentHerdrActivity(
  db: Prisma.TransactionClient,
  workspaceId: string,
  deviceId: string,
  liveStreamId: string | null,
  checkedAt: Date,
  associations: Awaited<ReturnType<typeof listAssociations>>,
): Promise<Pick<Device, "activity" | "attention">> {
  const windowStart = new Date(checkedAt.getTime() - windowMs);
  // Apply the bound before joining baselines or expanding observations. Baselines
  // outside the window prove stream identity but do not contribute samples.
  const rows = await db.$queryRaw<(ActivityRow & { baselineAt: Date | null; limited: boolean })[]>`
    WITH recent AS MATERIALIZED (
      SELECT id, "streamId", sequence, kind, "receivedAt", observations, "attentionPositions"
      FROM "HerdrSubmission"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = ${deviceId}::uuid
          AND "receivedAt" >= ${windowStart} AND "receivedAt" <= ${checkedAt}
      ORDER BY "receivedAt" DESC, "streamId", sequence DESC
      LIMIT ${receiptLimit + 1}
    ), bounded AS (
      SELECT * FROM recent ORDER BY "receivedAt" DESC, "streamId", sequence DESC LIMIT ${receiptLimit}
    )
    SELECT r.*, b."sentAt" AS "baselineAt", (SELECT count(*) FROM recent) > ${receiptLimit} AS limited
    FROM bounded r
    LEFT JOIN "HerdrSubmission" b ON b."workspaceId" = ${workspaceId}::uuid
        AND b."deviceId" = ${deviceId}::uuid AND b."streamId" = r."streamId"
        AND b.sequence = 0 AND b.kind = 'baseline'
    ORDER BY b."sentAt", r.sequence
  `;
  const { sessions } = summarizeHerdrActivity(
    rows.filter(({ baselineAt }) => baselineAt !== null),
    windowStart,
    checkedAt,
    null,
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
    attention: liveStreamId
      ? await listHerdrAttention(db, workspaceId, deviceId, liveStreamId, checkedAt)
      : [],
  };
}
