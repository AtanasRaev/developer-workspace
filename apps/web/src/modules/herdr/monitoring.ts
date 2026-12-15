import "server-only";
import type { HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import {
  requirePersonalWorkspaceOwner,
  type Principal,
  type WorkspaceAccess,
} from "@/modules/workspaces/authorization";
import { listRecentHerdrActivity, readings } from "./activity";
import { listAssociations } from "./associations";

type Device = HerdrMonitoring["devices"][number];
const historyLimit = 50;

async function listDevices(
  db: Prisma.TransactionClient,
  { workspaceId, userId }: WorkspaceAccess,
  checkedAt: Date,
  associations: Awaited<ReturnType<typeof listAssociations>>,
): Promise<Device[]> {
  const devices = await db.$queryRaw<
    {
      id: string;
      streamId: string | null;
      sequence: number | null;
      lastHeartbeatAt: Date | null;
      freshness: Device["freshness"];
      coverage: Device["coverage"];
    }[]
  >`
    SELECT d.id, d."streamId", d.sequence, d."freshAt" AS "lastHeartbeatAt",
      CASE
        WHEN d."revokedAt" IS NOT NULL THEN 'revoked'
        WHEN d."freshAt" > ${checkedAt}::timestamptz - interval '90 seconds' THEN 'online'
        ELSE 'offline'
      END AS freshness,
      CASE
        WHEN NOT EXISTS (
          SELECT FROM "HerdrSubmission" b
          WHERE b."workspaceId" = d."workspaceId" AND b."deviceId" = d.id
              AND b."streamId" = d."streamId" AND b.sequence = 0 AND b.kind = 'baseline'
        ) THEN 'awaitingBaseline'
        WHEN d."revokedAt" IS NOT NULL OR d."needsBaseline"
            OR d."freshAt" IS NULL OR d."freshAt" <= ${checkedAt}::timestamptz - interval '90 seconds'
            THEN 'stale'
        ELSE 'current'
      END AS coverage
    FROM "HerdrDevice" d
    WHERE d."workspaceId" = ${workspaceId}::uuid AND d."userId" = ${userId}::uuid
    ORDER BY d."createdAt" DESC, d.id
  `;

  return Promise.all(
    devices.map(async ({ sequence, ...device }) => {
      // Only the active baseline and newer records can supply current state. Within a stream
      // use sequence and batch position because provider timestamps can arrive out of order.
      const current = device.streamId
        ? await db.$queryRaw<{ value: unknown }[]>`
      SELECT DISTINCT ON (o.value->>'agentSessionId') o.value
      FROM "HerdrSubmission" s
      JOIN "HerdrSubmission" b ON b."workspaceId" = s."workspaceId" AND b."deviceId" = s."deviceId"
          AND b."streamId" = s."streamId" AND b.sequence = 0 AND b.kind = 'baseline'
      CROSS JOIN LATERAL jsonb_array_elements(s.observations) WITH ORDINALITY o(value, position)
      WHERE s."workspaceId" = ${workspaceId}::uuid AND s."deviceId" = ${device.id}::uuid
          AND s."streamId" = ${device.streamId}::uuid AND s.sequence <= ${sequence} AND s.kind IN ('baseline', 'observations')
      ORDER BY o.value->>'agentSessionId', s.sequence DESC, o.position DESC
      LIMIT 256
    `
        : [];
      // A baseline's accepted send time orders streams. The server receipt clock supplies
      // freshness, and can move independently of the accepted activity order.
      const historyRows = await db.$queryRaw<
        {
          kind: string;
          streamId: string;
          receivedAt: Date;
          observations: unknown[];
          gapBeforeBaseline: boolean;
        }[]
      >`
      WITH streams AS (
        SELECT b."streamId", b."sentAt"
        FROM "HerdrSubmission" b
        WHERE b."workspaceId" = ${workspaceId}::uuid AND b."deviceId" = ${device.id}::uuid
            AND b.kind = 'baseline'
        ORDER BY b."sentAt" DESC
        LIMIT ${historyLimit}
      ), activity AS (
        SELECT s.kind, s."streamId", s.sequence, s."receivedAt", s.observations,
            s."gapBeforeBaseline", b."sentAt" AS "baselineAt"
        FROM streams b
        CROSS JOIN LATERAL (
          SELECT s.kind, s."streamId", s.sequence, s."receivedAt", s.observations, s."gapBeforeBaseline"
          FROM "HerdrSubmission" s
          WHERE s."workspaceId" = ${workspaceId}::uuid AND s."deviceId" = ${device.id}::uuid
              AND s."streamId" = b."streamId" AND s.kind <> 'heartbeat'
          ORDER BY s.sequence DESC
          LIMIT ${historyLimit}
        ) s
        ORDER BY b."sentAt" DESC, s.sequence DESC
        LIMIT ${historyLimit}
      )
      SELECT a.kind, a."streamId", a."receivedAt", a.observations,
        a."gapBeforeBaseline" OR (a.kind = 'baseline' AND EXISTS (
          SELECT FROM "HerdrSubmission" previous
          WHERE previous."workspaceId" = ${workspaceId}::uuid AND previous."deviceId" = ${device.id}::uuid
              AND previous.kind = 'baseline' AND previous."sentAt" < a."baselineAt"
        )) AS "gapBeforeBaseline"
      FROM activity a
      ORDER BY a."baselineAt" DESC, a.sequence DESC
    `;
      const history: Device["history"] = [];
      for (const row of historyRows) {
        const marker = { streamId: row.streamId, receivedAt: row.receivedAt.toISOString() };
        if (row.kind === "baseline") history.push({ kind: "baseline", ...marker });
        for (const observation of readings(row.observations).reverse()) {
          history.push({ kind: "observation", streamId: row.streamId, ...observation });
        }
        if (row.kind === "gap" || row.gapBeforeBaseline) history.push({ kind: "gap", ...marker });
        if (history.length >= historyLimit) break;
      }
      const recent = await listRecentHerdrActivity(
        db,
        workspaceId,
        device.id,
        device.coverage === "current" ? device.streamId : null,
        checkedAt,
        associations,
      );
      return {
        ...device,
        ...recent,
        lastHeartbeatAt: device.lastHeartbeatAt?.toISOString() ?? null,
        readings: readings(current.map(({ value }) => value)),
        history: history.slice(0, historyLimit),
      };
    }),
  );
}

export async function getHerdrMonitoring(principal: Principal, requestedWorkspaceId: string) {
  return getDb().$transaction(
    async (db): Promise<HerdrMonitoring> => {
      const access = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId, db);
      const [clock] = await db.$queryRaw<
        { checkedAt: Date }[]
      >`SELECT statement_timestamp() AS "checkedAt"`;
      const checkedAt = clock!.checkedAt;
      const associations = await listAssociations(db, access);
      const devices = await listDevices(db, access, checkedAt, associations);
      return {
        checkedAt: checkedAt.toISOString(),
        devices,
        associations: associations.map(({ id, agent, target, label, archived }) => ({
          id,
          agent,
          target,
          label,
          archived,
        })),
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
