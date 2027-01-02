import "server-only";
import type { FlatProjectDisplay } from "@devws/contracts";
import { projectColumns } from "@/modules/projects/display";
import { type HerdrLinkInput, type HerdrTargetQuery } from "@devws/contracts/herdr-monitoring";
import { herdrTargetIdSeparator } from "@devws/contracts/herdr-target-values";
import { herdrAgentTypes } from "@devws/contracts/herdr-values";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { getProjectDetail } from "@/modules/projects";
import {
  requirePersonalWorkspaceOwner,
  type Principal,
  type WorkspaceAccess,
} from "@/modules/workspaces/authorization";

// Some PostgreSQL locales omit Unicode whitespace from the POSIX space class.
const whitespace =
  "[[:space:]\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+";

function normalizeWhitespace(value: string | Prisma.Sql): Prisma.Sql {
  return Prisma.sql`btrim(regexp_replace(${value}, ${whitespace}, ' ', 'g'))`;
}

type Target = HerdrLinkInput["target"];
type TargetFields = { projectId: string; taskId: string | null; workSessionId: string | null };
type TargetRow = TargetFields &
  FlatProjectDisplay & {
    projectName: string;
    taskTitle: string | null;
    stoppedAt: Date | null;
  };

function targetDetails(row: TargetRow) {
  return { ...targetLabel(row), projectColor: row.projectColor, projectIcon: row.projectIcon };
}

function targetLabel(row: TargetRow): { target: Target; label: string } {
  const { projectName, projectId, taskId, taskTitle, workSessionId, stoppedAt } = row;
  if (taskId && taskTitle !== null) {
    return { target: { type: "task", projectId, taskId }, label: `${projectName} / ${taskTitle}` };
  }
  if (workSessionId && stoppedAt) {
    return {
      target: { type: "workSession", projectId, workSessionId },
      label: `${projectName} / ${stoppedAt.toISOString()}`,
    };
  }
  return { target: { type: "project", projectId }, label: projectName };
}

export async function listAssociations(
  db: Prisma.TransactionClient,
  { workspaceId, userId }: Pick<WorkspaceAccess, "workspaceId" | "userId">,
  {
    deviceIds,
    projectId,
    limit,
    details,
    sessions,
  }: {
    deviceIds?: readonly string[];
    projectId?: string;
    limit?: number;
    details: boolean;
    sessions?: { deviceId: string; agentSessionId: string; firstStreamId: string }[];
  },
) {
  if (deviceIds?.length === 0 || sessions?.length === 0) return [];
  const rows = await db.$queryRaw<
    (TargetRow & {
      id: string;
      deviceId: string;
      streamId: string;
      agentSessionId: string;
      agentType: string | null;
      archived: boolean;
      durable: boolean;
      firstStreamId: string | null;
      origin: "automatic" | "manual";
    })[]
  >`
    WITH links AS MATERIALIZED (
      SELECT * FROM "HerdrAssociation"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "userId" = ${userId}::uuid
          ${projectId ? Prisma.sql`AND "projectId" = ${projectId}::uuid` : Prisma.empty}
          ${deviceIds ? Prisma.sql`AND "deviceId" IN (${Prisma.join(deviceIds.map((id) => Prisma.sql`${id}::uuid`))})` : Prisma.empty}
          ${
            sessions
              ? Prisma.sql`AND ("deviceId", "agentSessionId", "streamId") IN (
            SELECT "deviceId", "agentSessionId", "firstStreamId"
            FROM jsonb_to_recordset(${JSON.stringify(sessions)}::jsonb)
              AS keys("deviceId" uuid, "agentSessionId" uuid, "firstStreamId" uuid)
          )`
              : Prisma.empty
          }
      ORDER BY "deviceId", "streamId", "agentSessionId", "projectId", "taskId", "workSessionId"
      LIMIT ${limit ?? null}::int
    )
    SELECT a.id, a."deviceId", run."firstStreamId",
        CASE WHEN ${details ? Prisma.sql`a.automatic` : Prisma.sql`false`} THEN 'automatic' ELSE 'manual' END AS origin,
        CASE WHEN run."agentSessionId" IS NOT NULL AND state."latestReading" ? 'slotId'
             THEN c."streamId" ELSE a."streamId" END AS "streamId",
        run."agentSessionId" IS NOT NULL AS durable, a."agentSessionId", a."projectId", a."taskId", a."workSessionId",
        coalesce(state."latestReading"->>'agentType', a."agentType") AS "agentType",
        ${projectColumns(Prisma.sql`p`)}, t.title AS "taskTitle", s."stoppedAt",
        (p."archivedAt" IS NOT NULL OR t."archivedAt" IS NOT NULL) AS archived
    FROM links a
    LEFT JOIN "HerdrAgentSession" run ON run."workspaceId" = a."workspaceId" AND run."deviceId" = a."deviceId"
        AND run."agentSessionId" = a."agentSessionId" AND run."firstStreamId" = a."streamId"
    LEFT JOIN "HerdrCoverage" c ON c."workspaceId" = a."workspaceId" AND c."deviceId" = a."deviceId"
        AND (c."streamId" = a."streamId" OR run."agentSessionId" IS NOT NULL)
    LEFT JOIN "HerdrAgentState" state ON state."workspaceId" = c."workspaceId" AND state."deviceId" = c."deviceId"
        AND state."agentSessionId" = a."agentSessionId"::text
        AND (run."agentSessionId" IS NULL OR state."latestReading" ? 'slotId')
    JOIN "Project" p ON p."workspaceId" = a."workspaceId" AND p.id = a."projectId"
    LEFT JOIN "Task" t ON t."workspaceId" = a."workspaceId" AND t."projectId" = p.id AND t.id = a."taskId"
    LEFT JOIN "CompletedTimerSession" s ON s."workspaceId" = a."workspaceId" AND s."projectId" = p.id
        AND s.id = a."workSessionId"
    WHERE (a."taskId" IS NULL OR t.id IS NOT NULL) AND (a."workSessionId" IS NULL OR s.id IS NOT NULL)
    ORDER BY a.id
  `;
  return rows.map(
    ({
      id,
      deviceId,
      streamId,
      agentSessionId,
      agentType,
      archived,
      durable,
      firstStreamId,
      origin,
      ...target
    }) => ({
      id,
      agent: { deviceId, streamId, agentSessionId },
      agentType: herdrAgentTypes.find((type) => type === agentType),
      archived,
      durable,
      origin,
      firstStreamId,
      projectLabel: target.projectName,
      ...targetDetails(target),
    }),
  );
}

export async function listHerdrTargets(
  principal: Principal,
  requestedWorkspaceId: string,
  query: HerdrTargetQuery,
) {
  return getDb().$transaction(
    async (db) => {
      const { workspaceId, userId } = await requirePersonalWorkspaceOwner(
        principal,
        requestedWorkspaceId,
        db,
      );
      const task = query.type === "task";
      const session = query.type === "workSession";
      const limit = 20;
      const label = task
        ? Prisma.sql`p.name || ' / ' || t.title`
        : session
          ? Prisma.sql`p.name || ' / ' || to_char(s."stoppedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
          : Prisma.sql`p.name`;
      const id = task ? Prisma.sql`t.id` : Prisma.sql`p.id`;
      const reference = session
        ? label
        : Prisma.sql`${label} || ${herdrTargetIdSeparator} || ${id}::text`;
      // The en-GB formatter displays September as "Sept".
      const displayedStop = Prisma.sql`replace(to_char(s."stoppedAt" AT TIME ZONE 'UTC', 'FMDD Mon YYYY, HH24:MI "UTC"'), ' Sep ', ' Sept ')`;
      const sessionReference = Prisma.sql`p.name || ' / ' || ${displayedStop} || ${herdrTargetIdSeparator} || right(s.id::text, 8)`;
      const exactId = !session && z.guid().safeParse(query.search).success;
      const normalizedMatch = exactId
        ? Prisma.empty
        : Prisma.sql`OR strpos(lower(${normalizeWhitespace(session ? sessionReference : reference)}), lower(${normalizeWhitespace(query.search)})) > 0`;
      const match = exactId
        ? Prisma.sql`${id} = ${query.search}::uuid`
        : Prisma.sql`strpos(lower(${reference}), lower(${query.search})) > 0 ${normalizedMatch}`;
      const rows = await db.$queryRaw<TargetRow[]>`
      SELECT p.id AS "projectId", ${projectColumns(Prisma.sql`p`)},
        ${task ? Prisma.sql`t.id` : Prisma.sql`NULL::uuid`} AS "taskId",
        ${task ? Prisma.sql`t.title` : Prisma.sql`NULL::text`} AS "taskTitle",
        ${session ? Prisma.sql`s.id` : Prisma.sql`NULL::uuid`} AS "workSessionId",
        ${session ? Prisma.sql`s."stoppedAt"` : Prisma.sql`NULL::timestamptz`} AS "stoppedAt"
      FROM "Project" p
      JOIN "Workspace" w ON w.id = p."workspaceId" AND w."ownerId" = ${userId}::uuid
      ${task ? Prisma.sql`JOIN "Task" t ON t."workspaceId" = p."workspaceId" AND t."projectId" = p.id AND t."archivedAt" IS NULL` : Prisma.empty}
      ${session ? Prisma.sql`JOIN "CompletedTimerSession" s ON s."workspaceId" = p."workspaceId" AND s."projectId" = p.id` : Prisma.empty}
      WHERE p."workspaceId" = ${workspaceId}::uuid AND p."archivedAt" IS NULL
          AND (${match})
      ORDER BY ${label}, p.id ${task ? Prisma.sql`, t.id` : Prisma.empty}
          ${session ? Prisma.sql`, s.id` : Prisma.empty}
      LIMIT ${limit + 1} OFFSET ${(query.page - 1) * limit}
    `;
      return { items: rows.slice(0, limit).map(targetDetails), hasMore: rows.length > limit };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export async function createHerdrAssociation(
  principal: Principal,
  requestedWorkspaceId: string,
  { agent, target }: HerdrLinkInput,
) {
  return getDb().$transaction(async (db) => {
    const { workspaceId, userId } = await requirePersonalWorkspaceOwner(
      principal,
      requestedWorkspaceId,
      db,
    );
    const { project } = await getProjectDetail(principal, workspaceId, target.projectId, db);
    if (project.archivedAt) throw new ApiError("CONFLICT");

    const scope = { workspaceId, projectId: project.id };
    const taskId = target.type === "task" ? target.taskId : null;
    const workSessionId = target.type === "workSession" ? target.workSessionId : null;
    if (taskId) {
      const task = await db.task.findUnique({
        where: { ...scope, id: taskId },
        select: { archivedAt: true },
      });
      if (!task) throw new ApiError("NOT_FOUND");
      if (task.archivedAt) throw new ApiError("CONFLICT");
    }
    if (
      workSessionId &&
      !(await db.completedTimerSession.findUnique({
        where: { ...scope, id: workSessionId },
        select: { id: true },
      }))
    )
      throw new ApiError("NOT_FOUND");

    // Keep intake and stream changes out of the interval between reading the type and saving it.
    const [device] = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM "HerdrDevice"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "userId" = ${userId}::uuid
        AND id = ${agent.deviceId}::uuid AND "revokedAt" IS NULL
      FOR UPDATE
    `;
    if (!device) throw new ApiError("CONFLICT");

    const [reading] = await db.$queryRaw<{ agentType: string | null }[]>`
      SELECT a."latestReading"->>'agentType' AS "agentType"
      FROM "HerdrAgentState" a
      JOIN "HerdrCoverage" c ON c."workspaceId" = a."workspaceId" AND c."deviceId" = a."deviceId"
      WHERE a."workspaceId" = ${workspaceId}::uuid AND a."deviceId" = ${device.id}::uuid
        AND c."streamId" = ${agent.streamId}::uuid AND a."agentSessionId" = ${agent.agentSessionId}
    `;
    const agentType = herdrAgentTypes.find((type) => type === reading?.agentType) ?? null;

    const [saved] = await db.$queryRaw<{ id: string }[]>`
      INSERT INTO "HerdrAssociation" ("workspaceId", "userId", "deviceId", "streamId",
          "agentSessionId", "agentType", "projectId", "taskId", "workSessionId")
      VALUES (${workspaceId}::uuid, ${userId}::uuid, ${agent.deviceId}::uuid, ${agent.streamId}::uuid,
          ${agent.agentSessionId}::uuid, ${agentType}, ${project.id}::uuid, ${taskId}::uuid, ${workSessionId}::uuid)
      ON CONFLICT DO NOTHING
      RETURNING id
    `;
    if (!saved) throw new ApiError("CONFLICT");
    return saved;
  });
}

export async function removeHerdrAssociation(
  principal: Principal,
  requestedWorkspaceId: string,
  associationId: string,
) {
  return getDb().$transaction(async (db) => {
    const { workspaceId, userId } = await requirePersonalWorkspaceOwner(
      principal,
      requestedWorkspaceId,
      db,
    );
    const scope = { workspaceId, userId, id: associationId };
    const link = await db.herdrAssociation.findFirst({
      where: scope,
      select: { projectId: true, taskId: true, deviceId: true },
    });
    if (!link) throw new ApiError("NOT_FOUND");
    // A replacement gets a new ID. Recheck the selected ID on deletion.
    await db.$queryRaw`
      SELECT id FROM "HerdrDevice"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "userId" = ${userId}::uuid
          AND id = ${link.deviceId}::uuid FOR UPDATE
    `;
    const [project] = await db.$queryRaw<{ archivedAt: Date | null }[]>`
      SELECT p."archivedAt"
      FROM "Project" p JOIN "Workspace" w ON w.id = p."workspaceId"
      JOIN "WorkspaceMember" m ON m."workspaceId" = w.id AND m."userId" = w."ownerId"
      WHERE p."workspaceId" = ${workspaceId}::uuid AND p.id = ${link.projectId}::uuid
          AND w.type = 'PERSONAL' AND w."ownerId" = ${userId}::uuid AND m.role = 'OWNER'
      FOR SHARE OF w, m, p
    `;
    if (!project) throw new ApiError("NOT_FOUND");
    if (project.archivedAt) throw new ApiError("CONFLICT");
    if (link.taskId) {
      const [task] = await db.$queryRaw<{ archivedAt: Date | null }[]>`
        SELECT "archivedAt" FROM "Task"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "projectId" = ${link.projectId}::uuid
            AND id = ${link.taskId}::uuid
        FOR SHARE
      `;
      if (!task) throw new ApiError("NOT_FOUND");
      if (task.archivedAt) throw new ApiError("CONFLICT");
    }

    const { count } = await db.herdrAssociation.deleteMany({ where: scope });
    if (!count) throw new ApiError("NOT_FOUND");
    return { id: associationId };
  });
}
