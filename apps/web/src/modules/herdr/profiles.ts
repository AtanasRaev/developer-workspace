import "server-only";
import timers from "node:timers/promises";
import { z } from "zod";
import type {
  CreateHerdrProfile,
  UpdateHerdrProfile,
  HerdrProfileQuery,
  HerdrProfileSession,
  HerdrAssignmentInput,
} from "@devws/contracts/herdr-profiles";
import { HerdrId } from "@devws/contracts/herdr-values";
import { encodeCursor } from "@/lib/api/cursor";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import {
  requirePersonalWorkspaceOwner,
  type Principal,
  type WorkspaceAccess,
} from "@/modules/workspaces/authorization";
import { listAssociations } from "./associations";
import { groupDeviceRows } from "./activity";

type Db = Prisma.TransactionClient;
type Scope = Pick<WorkspaceAccess, "workspaceId" | "userId">;
type Key = { deviceId: string; agentSessionId: string };
const profileLimit = 500;
const pageSize = 20;

function conflict(code: string, path: string[] = []): never {
  throw new ApiError("CONFLICT", { details: [{ code, path }] });
}

const lockFailure = z.object({
  meta: z.object({
    driverAdapterError: z.object({ cause: z.object({ code: z.literal("55P03") }) }),
  }),
});

async function withOwner<T>(
  principal: Principal,
  requested: string,
  write: boolean,
  work: (db: Db, scope: Scope) => Promise<T>,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await getDb().$transaction(
        async (db) => {
          if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
          const { workspaceId, userId } = await requirePersonalWorkspaceOwner(
            principal,
            requested,
            db,
          ).catch((error: unknown) => {
            if (error instanceof ApiError && error.code === "FORBIDDEN")
              throw new ApiError("WORKSPACE_NOT_FOUND");
            throw error;
          });
          if (write) {
            // Serialize owner edits before reading limits or assignments. Intake uses a device lock.
            const locked = await db.$queryRaw<unknown[]>`
          SELECT m."userId" FROM "WorkspaceMember" m
          JOIN "Workspace" w ON w.id = m."workspaceId"
          WHERE w.id = ${workspaceId}::uuid AND w.type = 'PERSONAL' AND m.role = 'OWNER'
            AND m."userId" = ${userId}::uuid AND w."ownerId" = m."userId"
          FOR NO KEY UPDATE OF m FOR SHARE OF w
        `;
            if (!locked.length) throw new ApiError("WORKSPACE_NOT_FOUND");
          }
          return work(db, { workspaceId, userId });
        },
        { isolationLevel: write ? "ReadCommitted" : "RepeatableRead" },
      );
    } catch (error) {
      if (!write || !lockFailure.safeParse(error).success) throw error;
      if (attempt === 4) conflict("profile_busy_try_again");
      // The transaction has rolled back. Intake can use every device during the pause.
      await timers.setTimeout(25);
    }
  }
}

const profileFields = {
  id: true,
  name: true,
  role: true,
  revision: true,
  createdAt: true,
  archivedAt: true,
} as const;
type Profile = Prisma.HerdrAgentProfileGetPayload<{ select: typeof profileFields }>;
function serialize(row: Profile, liveSession: Key | null) {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
    liveSession,
  };
}

export function listProfiles(
  principal: Principal,
  id: string,
  { archived, role }: HerdrProfileQuery,
) {
  return withOwner(principal, id, false, async (db, { workspaceId, userId }) => {
    const rows = await db.$queryRaw<(Profile & { liveSession: Key | null })[]>`
      SELECT p.id, p.name, p.role, p.revision, p."createdAt", p."archivedAt",
        CASE WHEN s."deviceId" IS NOT NULL THEN
          jsonb_build_object('deviceId', s."deviceId", 'agentSessionId', s."agentSessionId")
        END AS "liveSession"
      FROM "HerdrAgentProfile" p
      LEFT JOIN "HerdrAgentSession" s ON s."workspaceId" = p."workspaceId"
        AND s."profileId" = p.id AND NOT s.ended AND s."releasedAt" IS NULL
      WHERE p."workspaceId" = ${workspaceId}::uuid AND p."userId" = ${userId}::uuid
        ${role ? Prisma.sql`AND p.role = ${role}` : Prisma.empty}
        ${archived === "all" ? Prisma.empty : Prisma.sql`AND (p."archivedAt" IS NOT NULL) = ${archived === "true"}`}
      ORDER BY lower(normalize(p.name, NFKC) COLLATE "und-x-icu"), p.id
      LIMIT ${profileLimit}
    `;
    return {
      data: rows.map((row) => serialize(row, row.liveSession)),
      pagination: { nextCursor: null },
    };
  });
}

async function checkActive(db: Db, { workspaceId }: Scope, name: string, existing?: string) {
  const [state] = await db.$queryRaw<{ taken: boolean | null; active: number; total: number }[]>`
    SELECT count(*)::int AS total, count(*) FILTER (WHERE "archivedAt" IS NULL)::int AS active,
      bool_or("archivedAt" IS NULL AND
        lower(normalize(name, NFKC) COLLATE "und-x-icu") = lower(normalize(${name}::text, NFKC) COLLATE "und-x-icu")) AS taken
    FROM "HerdrAgentProfile"
    WHERE "workspaceId" = ${workspaceId}::uuid AND id IS DISTINCT FROM ${existing ?? null}::uuid
  `;
  if (state!.taken) conflict("profile_name_taken", ["name"]);
  if (state!.active >= 100) conflict("active_profile_limit");
  if (!existing && state!.total >= profileLimit) conflict("profile_limit");
}

export function createProfile(principal: Principal, id: string, input: CreateHerdrProfile) {
  return withOwner(principal, id, true, async (db, scope) => {
    await checkActive(db, scope, input.name);
    const row = await db.herdrAgentProfile.create({
      data: { ...scope, ...input },
      select: profileFields,
    });
    return serialize(row, null);
  });
}

async function findProfile(db: Db, scope: Scope, id: string, revision?: number) {
  const row = await db.herdrAgentProfile.findFirst({
    where: { ...scope, id },
    select: profileFields,
  });
  if (!row) throw new ApiError("NOT_FOUND");
  if (revision !== undefined && revision !== row.revision) conflict("stale_profile", ["revision"]);
  return row;
}

async function liveSession(db: Db, workspaceId: string, profileId: string) {
  return db.herdrAgentSession.findFirst({
    where: { workspaceId, profileId, ended: false, releasedAt: null },
    select: { deviceId: true, agentSessionId: true },
  });
}

async function lockDevices(db: Db, { workspaceId, userId }: Scope, devices: Set<string>) {
  const locked = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM "HerdrDevice"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "userId" = ${userId}::uuid
        AND id = ANY(${[...devices]}::uuid[])
      ORDER BY id FOR SHARE NOWAIT
    `;
  if (locked.length !== devices.size) throw new ApiError("NOT_FOUND");
  await db.$executeRaw`SET LOCAL lock_timeout = '30ms'`;
}

// The owner lock excludes competing assignments. A concurrent exit can only
// remove the reservation. Never change a previous release time.
async function releaseLive(db: Db, workspaceId: string, profileId: string) {
  await db.$executeRaw`
   UPDATE "HerdrAgentSession" SET "releasedAt"=clock_timestamp(), "assignmentRevision"="assignmentRevision"+1
   WHERE "workspaceId"=${workspaceId}::uuid AND "profileId"=${profileId}::uuid
     AND NOT ended AND "releasedAt" IS NULL
 `;
}

export function updateProfile(
  principal: Principal,
  id: string,
  profileId: string,
  input: UpdateHerdrProfile,
) {
  return withOwner(principal, id, true, async (db, scope) => {
    const { workspaceId } = scope;
    const saved = await findProfile(db, scope, profileId, input.revision);
    const archived = input.archived ?? !!saved.archivedAt;
    if (!archived) await checkActive(db, scope, input.name ?? saved.name, profileId);
    if (archived) {
      const live = await liveSession(db, workspaceId, profileId);
      if (live) {
        await lockDevices(db, scope, new Set([live.deviceId]));
        await releaseLive(db, workspaceId, profileId);
      }
    }
    const row = await db.herdrAgentProfile.update({
      where: { workspaceId_id: { workspaceId, id: profileId } },
      data: {
        name: input.name,
        role: input.role,
        archivedAt: archived ? (saved.archivedAt ?? new Date()) : null,
        revision: { increment: 1 },
      },
      select: profileFields,
    });
    return serialize(row, await liveSession(db, workspaceId, profileId));
  });
}

export function deleteProfile(
  principal: Principal,
  id: string,
  profileId: string,
  revision: number,
) {
  return withOwner(principal, id, true, async (db, scope) => {
    await findProfile(db, scope, profileId, revision);
    const { workspaceId } = scope;
    if (
      await db.herdrAgentSession.findFirst({
        where: { workspaceId, profileId },
        select: { deviceId: true },
      })
    )
      conflict("profile_has_sessions");
    await db.herdrAgentProfile.delete({
      where: { workspaceId_id: { workspaceId, id: profileId } },
    });
    return { id: profileId };
  });
}

const suggestionValue = Prisma.sql`
      CASE WHEN candidate.id IS NOT NULL AND NOT EXISTS (
        SELECT FROM "HerdrAgentSession" busy
        WHERE busy."workspaceId" = s."workspaceId" AND busy."profileId" = candidate.id AND NOT busy.ended AND busy."releasedAt" IS NULL
      ) THEN jsonb_build_object(
        'profile', jsonb_build_object('id', candidate.id, 'name', candidate.name, 'role', candidate.role),
        'profileRevision', candidate.revision, 'previousSessionId', prev."agentSessionId",
        'previousAgentType', prev."agentType", 'agentType', s."agentType"
      ) END
`;

// Use the first accepted baseline. Receipt time can tie, but stream start time
// increases strictly on each device. Never skip an unassigned predecessor.
const suggestionJoins = Prisma.sql`
    LEFT JOIN LATERAL (
      SELECT old."agentSessionId", old."profileId", old."agentType", old.provider
      FROM "HerdrAgentSession" old
      WHERE NOT s.ended AND s."profileId" IS NULL AND NOT s."suggestionDismissed"
        AND old."workspaceId" = s."workspaceId" AND old."deviceId" = s."deviceId"
        AND old."slotId" = s."slotId" AND old.ended
      ORDER BY old."firstAcceptedAt" DESC, old."firstBaselineAt" DESC LIMIT 1
    ) prev ON true
    LEFT JOIN "HerdrAgentProfile" candidate ON candidate."workspaceId" = s."workspaceId"
      AND candidate.id = prev."profileId" AND candidate."userId" = d."userId"
      AND candidate."archivedAt" IS NULL AND prev.provider = s.provider
`;

async function sessions(
  db: Db,
  { workspaceId, userId }: Scope,
  filter: Prisma.Sql,
  history = false,
) {
  const rows = await db.$queryRaw<
    (Omit<HerdrProfileSession, "startedAt" | "firstAcceptedAt" | "releasedAt"> & {
      releasedAt: Date | null;
      startedAt: Date;
      firstAcceptedAt: Date;
    })[]
  >`
    SELECT s."deviceId", s."agentSessionId", s."firstStreamId", s."assignmentRevision",
      s.ended, s."releasedAt", s.provider, s."agentType", s."firstBaselineAt" AS "startedAt", s."firstAcceptedAt",
      CASE WHEN p.id IS NOT NULL THEN
        jsonb_build_object('id', p.id, 'name', p.name, 'role', p.role)
      END AS profile,
      ${history ? Prisma.sql`NULL::jsonb` : suggestionValue} AS suggestion
    FROM "HerdrAgentSession" s
    JOIN "HerdrDevice" d ON d."workspaceId" = s."workspaceId"
      AND d.id = s."deviceId" AND d."userId" = ${userId}::uuid
    LEFT JOIN "HerdrAgentProfile" p ON p."workspaceId" = s."workspaceId"
      AND p.id = s."profileId" AND p."userId" = d."userId"
    ${history ? Prisma.empty : suggestionJoins}
    WHERE s."workspaceId" = ${workspaceId}::uuid AND ${filter}
    ORDER BY s."firstAcceptedAt" DESC, s."deviceId" DESC, s."agentSessionId" DESC
    ${history ? Prisma.sql`LIMIT ${pageSize + 1}` : Prisma.empty}
  `;
  return rows.map((row) => ({
    ...row,
    releasedAt: row.releasedAt?.toISOString() ?? null,
    startedAt: row.startedAt.toISOString(),
    firstAcceptedAt: row.firstAcceptedAt.toISOString(),
  }));
}

// PostgreSQL rejects year zero.
const historyKey = z.tuple([
  z.iso.datetime({ precision: 3 }).refine((value) => !value.startsWith("0000")),
  HerdrId,
  HerdrId,
]);

function historyBoundary(cursor?: string) {
  if (cursor === undefined) return Prisma.empty;
  const raw = Buffer.from(cursor, "base64url").toString("utf8");
  const key = historyKey.safeParse(raw.split("|"));
  if (!key.success || encodeCursor(raw) !== cursor) {
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["cursor"], code: "invalid_cursor" }],
    });
  }
  const [accepted, device, session] = key.data;
  return Prisma.sql`AND (s."firstAcceptedAt",s."deviceId",s."agentSessionId") <
    (${accepted}::timestamptz,${device}::uuid,${session}::uuid)`;
}

async function addSessionLinks(db: Db, scope: Scope, rows: HerdrProfileSession[]) {
  const sessions = rows.map(({ deviceId, agentSessionId, firstStreamId }) => ({
    deviceId,
    agentSessionId,
    firstStreamId,
  }));
  const links = await listAssociations(db, scope, { sessions, details: true });
  const byRun = new Map(rows.map((row) => [row.deviceId + row.agentSessionId, row]));
  for (const { agent, id, label, projectColor, projectIcon, origin, target, archived } of links) {
    const row = byRun.get(agent.deviceId + agent.agentSessionId);
    if (row)
      (row.links ??= []).push({ id, label, projectColor, projectIcon, origin, target, archived });
  }
}

export function listProfileSessions(
  principal: Principal,
  id: string,
  profileId: string,
  cursor?: string,
) {
  return withOwner(principal, id, false, async (db, scope) => {
    await findProfile(db, scope, profileId);
    const rows = await sessions(
      db,
      scope,
      Prisma.sql`s."profileId"=${profileId}::uuid ${historyBoundary(cursor)}`,
      true,
    );
    const last = rows[pageSize - 1];
    const data = rows.slice(0, pageSize);
    await addSessionLinks(db, scope, data);
    return {
      data,
      pagination: {
        nextCursor:
          rows.length > pageSize && last
            ? encodeCursor(`${last.firstAcceptedAt}|${last.deviceId}|${last.agentSessionId}`)
            : null,
      },
    };
  });
}

export async function monitorProfiles(db: Db, scope: Scope, keys: Key[]) {
  if (!keys.length) return new Map<string, HerdrProfileSession>();
  const rows = await sessions(
    db,
    scope,
    Prisma.sql`(s."deviceId",s."agentSessionId") IN (
      SELECT "deviceId", "agentSessionId"
      FROM jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) AS k("deviceId" uuid, "agentSessionId" uuid)
    )`,
  );
  return new Map(rows.map((row) => [row.deviceId + row.agentSessionId, row]));
}

export async function openProfileSessions(db: Db, scope: Scope, deviceIds: string[]) {
  if (!deviceIds.length) return new Map<string, HerdrProfileSession[]>();
  const rows = await sessions(
    db,
    scope,
    Prisma.sql`NOT s.ended AND s."deviceId"=ANY(${deviceIds}::uuid[])`,
  );
  await addSessionLinks(db, scope, rows);
  return groupDeviceRows(rows);
}

function sameRun(a: Key, b: Key) {
  return a.deviceId === b.deviceId && a.agentSessionId === b.agentSessionId;
}

export function changeAssignments(principal: Principal, id: string, input: HerdrAssignmentInput) {
  return withOwner(principal, id, true, async (db, scope) => {
    const { workspaceId } = scope;
    const requests = input.action === "confirm" ? input.items : [input];
    const devices = new Set(requests.map((item) => item.deviceId));
    const source = input.action === "assign" ? input.moveFrom : undefined;
    if (source) devices.add(source.deviceId);
    await lockDevices(db, scope, devices);
    const items = [];
    for (const item of requests) {
      const { deviceId, agentSessionId, firstStreamId, assignmentRevision } = item;
      const key = { workspaceId, deviceId, agentSessionId };
      const run =
        input.action === "confirm" || input.action === "dismiss"
          ? (
              await sessions(
                db,
                scope,
                Prisma.sql`s."deviceId"=${deviceId}::uuid AND s."agentSessionId"=${agentSessionId}::uuid`,
              )
            )[0]
          : await db.herdrAgentSession.findUnique({
              where: { workspaceId_deviceId_agentSessionId: key },
              select: {
                firstStreamId: true,
                assignmentRevision: true,
                ended: true,
                releasedAt: true,
              },
            });
      if (!run || firstStreamId !== run.firstStreamId) conflict("durable_session_required");
      if (run.assignmentRevision !== assignmentRevision) conflict("stale_assignment");
      const suggestion = "suggestion" in run ? run.suggestion : null;
      if ("previousSessionId" in item) {
        if (
          !suggestion ||
          suggestion.profile.id !== item.profileId ||
          suggestion.profileRevision !== item.profileRevision ||
          suggestion.previousSessionId !== item.previousSessionId
        )
          conflict("stale_suggestion");
      } else if (item.action === "dismiss") {
        if (!suggestion) conflict("stale_suggestion");
      } else if (item.action === "assign") {
        const profile = await findProfile(db, scope, item.profileId);
        // The owner lock also covers updateProfile until this transaction commits.
        if (item.profileRevision !== undefined && profile.revision !== item.profileRevision)
          conflict("stale_profile", ["profileRevision"]);
        if (profile.archivedAt) conflict("profile_archived");
        if (run.releasedAt && !item.replaceHistory)
          conflict("confirm_replace_history", ["replaceHistory"]);
        const live = run.ended ? null : await liveSession(db, workspaceId, item.profileId);
        if (live && !sameRun(live, item)) {
          if (!source || !sameRun(live, source))
            conflict("profile_in_use", ["moveFrom", live.deviceId, live.agentSessionId]);
          await releaseLive(db, workspaceId, item.profileId);
        } else if (source) conflict("stale_move");
      }
      const profileId = input.action !== "dismiss" && "profileId" in item ? item.profileId : null;
      await db.herdrAgentSession.update({
        where: { workspaceId_deviceId_agentSessionId: key },
        data: {
          profileId,
          releasedAt: null,
          assignmentRevision: { increment: 1 },
          ...(input.action === "dismiss" ? { suggestionDismissed: true } : {}),
        },
      });
      items.push({
        deviceId,
        agentSessionId,
        firstStreamId,
        assignmentRevision: assignmentRevision + 1,
        profileId,
      });
    }
    return { items };
  });
}
