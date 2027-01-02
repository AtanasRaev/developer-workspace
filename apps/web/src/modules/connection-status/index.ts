import "server-only";
import { createHash } from "node:crypto";
import { projectDisplay } from "@/modules/projects/display";
import { CONNECTION_STATUS_LIMIT as limit, type ConnectionStatus } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { repositoryState } from "@/modules/github-repositories";
import { configuredApp } from "@/modules/github-repositories/app";
import { checkAge } from "@/modules/github-repositories/flow";
import { savedColumns, savedJoins, type Saved } from "@/modules/github-repositories/read-context";
import { requireWorkspaceMember, type Principal } from "@/modules/workspaces/authorization";

type Connection = ConnectionStatus["github"]["connections"][number];
type Device = ConnectionStatus["herdr"]["devices"][number];
type Row = Saved & {
  projectName: string;
  color: string | null;
  icon: string | null;
  team: boolean;
  owner: boolean;
  connectorOwner: boolean;
  started: Date;
};

// One snapshot for membership, devices and connections. Keep the two lists independent.
export async function readConnectionStatus(
  principal: Principal,
  requested?: string,
): Promise<ConnectionStatus> {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const { userId, sessionId } = principal;
  const scope = requested ? (await requireWorkspaceMember(principal, requested)).workspaceId : null;
  const sent = performance.now();
  const rows = await getDb().$queryRaw<
    (Row & { live: boolean; allowed: boolean; devices: Device[]; total: number; online: number })[]
  >`
    WITH memberships AS (
      SELECT m."userId", m."workspaceId", m.role, w.type
      FROM "WorkspaceMember" m JOIN "Workspace" w ON w.id=m."workspaceId"
      WHERE m."userId"=${userId}::uuid AND (${scope}::uuid IS NULL OR w.id=${scope}::uuid)
        AND (w.type='TEAM' OR (w."ownerId"=m."userId" AND m.role='OWNER'))
    ), devices AS (
      SELECT d.id, d.name, d."freshAt" AS "lastHeartbeatAt",
        d."freshAt" IS NOT NULL
          AND d."freshAt">statement_timestamp()-interval '90 seconds' AS online,
        row_number() OVER (ORDER BY d."createdAt" DESC,d.id) AS position
      FROM memberships m JOIN "HerdrDevice" d
        ON d."workspaceId"=m."workspaceId" AND d."userId"=m."userId"
      WHERE m.type='PERSONAL' AND d."revokedAt" IS NULL
    ), summary AS (
      SELECT count(*)::int AS total, count(*) FILTER (WHERE online)::int AS online,
        coalesce(jsonb_agg(to_jsonb(d)-'position' ORDER BY position)
          FILTER (WHERE position<=${limit}), '[]') AS devices
      FROM devices d
    ), connections AS (
      SELECT ${savedColumns}, p.name AS "projectName", p.color, p.icon, w.type='TEAM' AS team,
        w."ownerId"=m."userId" AND m.role='OWNER' AS owner,
        connector."userId" IS NOT NULL AS "connectorOwner",
        row_number() OVER (ORDER BY p."updatedAt" DESC,p.id) AS position
      FROM memberships m JOIN "Workspace" w ON w.id=m."workspaceId"
      JOIN "Project" p ON p."workspaceId"=w.id AND p."archivedAt" IS NULL
      ${savedJoins}
      WHERE slot.binding IS NOT NULL
    )
    SELECT c.*, statement_timestamp() AS started,
      EXISTS (SELECT FROM "Session" WHERE id=${sessionId}::uuid
        AND "userId"=${userId}::uuid AND "expiresAt">statement_timestamp()) AS live,
      EXISTS (SELECT FROM memberships) AS allowed, s.total, s.online,
      CASE WHEN c.position=1 OR c.position IS NULL THEN s.devices END AS devices
    FROM summary s LEFT JOIN connections c ON true ORDER BY c.position`;
  const first = rows[0]!;
  if (!first.live) throw new ApiError("UNAUTHENTICATED");
  if (scope && !first.allowed) throw new ApiError("WORKSPACE_NOT_FOUND");
  const github: ConnectionStatus["github"] = {
    total: 0,
    problems: 0,
    unknown: 0,
    checkableUnknown: 0,
    oldestCheckAt: null,
    connections: [],
  };
  const appId = configuredApp()?.appId ?? null;
  for (const row of rows) {
    if (!row.projectId) continue;
    const context = { ...row, project: { archivedAt: null }, slot: row, sent };
    const saved = repositoryState(userId, context, appId);
    const canCheck = saved.canVerify || saved.capabilities?.canCheck === true;
    const age = checkAge(row, row.started);
    const current = age !== null && age <= 24 * 60 * 60 * 1000;
    const missing =
      saved.capabilities?.commits === "permission_missing" ||
      saved.capabilities?.pullRequests === "permission_missing";
    const reason =
      saved.status === "binding_changed"
        ? "binding_changed"
        : saved.status === "access_lost"
          ? (saved.lossReason ?? "access_lost")
          : current && missing
            ? "permission_missing"
            : null;
    const state: Connection["state"] = reason
      ? "problem"
      : current &&
          saved.capabilities?.commits === "available" &&
          saved.capabilities.pullRequests === "available"
        ? "works"
        : "unknown";
    github.total++;
    if (state === "problem") github.problems++;
    if (state === "unknown") {
      github.unknown++;
      if (canCheck) github.checkableUnknown++;
    }
    if (
      state === "works" &&
      saved.verifiedAt &&
      (!github.oldestCheckAt || saved.verifiedAt < github.oldestCheckAt)
    )
      github.oldestCheckAt = saved.verifiedAt;
    if (github.connections.length < limit)
      github.connections.push({
        workspaceId: row.workspaceId,
        projectId: row.projectId,
        ...projectDisplay({ name: row.projectName, color: row.color, icon: row.icon }),
        // Only a workspace page can have an open project.
        repositoryKey:
          scope && saved.status === "verified"
            ? createHash("sha256")
                .update(row.projectId + ":" + row.repositoryId)
                .digest("base64url")
            : undefined,
        state,
        canCheck,
        reason,
        verifiedAt: saved.verifiedAt,
      });
  }
  const devices = first.devices.map((d) => ({
    ...d,
    lastHeartbeatAt: d.lastHeartbeatAt && new Date(d.lastHeartbeatAt).toISOString(),
  }));
  return { github, herdr: { devices, total: first.total, online: first.online } };
}
