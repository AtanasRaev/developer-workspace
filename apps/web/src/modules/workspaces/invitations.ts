import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { hasAccountEmailProof } from "@/modules/identity/email-verification";
import { type Principal, requireWorkspaceRole } from "@/modules/workspaces/authorization";

const ACTIVE_LIMIT = 50;
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

function requireSession(principal: Principal) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
}

async function requireTeamOwner(
  db: Prisma.TransactionClient,
  principal: Principal,
  requestedId: string,
  lock: boolean,
) {
  const { workspaceId, userId } = await requireWorkspaceRole(principal, requestedId, ["OWNER"], db);
  if (!lock) {
    const team = await db.workspace.findFirst({
      where: { id: workspaceId, type: "TEAM", ownerId: userId },
      select: { id: true },
    });
    if (!team) throw new ApiError("WORKSPACE_NOT_FOUND");
    return workspaceId;
  }
  // Serialize invitation changes on the Team first, then lock the membership and account.
  const team = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Workspace"
    WHERE id = ${workspaceId}::uuid AND "ownerId" = ${userId}::uuid AND type = 'TEAM'
    FOR NO KEY UPDATE
  `;
  if (!team.length) throw new ApiError("WORKSPACE_NOT_FOUND");
  const owner = await db.$queryRaw<{ userId: string }[]>`
    SELECT "userId" FROM "WorkspaceMember"
    WHERE "workspaceId" = ${workspaceId}::uuid AND "userId" = ${userId}::uuid AND role = 'OWNER'
    FOR SHARE
  `;
  if (!owner.length) throw new ApiError("FORBIDDEN");
  return workspaceId;
}

async function databaseTime(db: Prisma.TransactionClient): Promise<Date> {
  const [row] = await db.$queryRaw<{ now: Date }[]>`
    SELECT date_trunc('milliseconds', clock_timestamp()) AS now
  `;
  return row!.now;
}

function pendingAt(now: Date) {
  return { acceptedAt: null, revokedAt: null, expiresAt: { gt: now } };
}

export async function listOutgoingTeamInvitations(principal: Principal, requestedId: string) {
  requireSession(principal);
  return getDb().$transaction(
    async (db) => {
      const workspaceId = await requireTeamOwner(db, principal, requestedId, false);
      const invitations = await db.teamInvitation.findMany({
        where: { workspaceId, ...pendingAt(await databaseTime(db)) },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
        take: ACTIVE_LIMIT,
        select: { id: true, email: true, expiresAt: true },
      });
      return invitations.map((item) => ({ ...item, expiresAt: item.expiresAt.toISOString() }));
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

export async function issueTeamInvitation(
  principal: Principal,
  requestedId: string,
  email: string,
) {
  requireSession(principal);
  return getDb().$transaction(async (db) => {
    const workspaceId = await requireTeamOwner(db, principal, requestedId, true);
    // Equality is literal (including '_' in an address). The write lock also serializes the
    // invitee's inbox limit across Teams and prevents changes to this identity during issuance.
    const accounts = await db.$queryRaw<{ id: string; email: string; emailVerified: boolean }[]>`
      SELECT id, email, "emailVerified" FROM "User"
      WHERE lower(email COLLATE "C") = ${email}
      ORDER BY id LIMIT 2 FOR NO KEY UPDATE
    `;
    const invitee = accounts[0];
    if (
      accounts.length !== 1 ||
      !invitee?.emailVerified ||
      !(await hasAccountEmailProof(db, invitee.id, invitee.email))
    ) {
      throw new ApiError("CONFLICT");
    }

    const member = await db.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: invitee.id } },
      select: { userId: true },
    });
    if (member) throw new ApiError("CONFLICT");

    const now = await databaseTime(db);
    const pending = pendingAt(now);
    const existing = await db.teamInvitation.findFirst({
      where: { workspaceId, inviteeId: invitee.id, ...pending },
      select: { id: true },
    });
    if (existing) throw new ApiError("CONFLICT");

    const outgoing = await db.teamInvitation.count({ where: { workspaceId, ...pending } });
    const incoming = await db.teamInvitation.count({
      where: { inviteeId: invitee.id, ...pending },
    });
    if (outgoing >= ACTIVE_LIMIT || incoming >= ACTIVE_LIMIT) throw new ApiError("CONFLICT");

    return db.teamInvitation.create({
      data: {
        workspaceId,
        inviteeId: invitee.id,
        issuedById: principal.userId,
        email,
        createdAt: now,
        expiresAt: new Date(now.getTime() + SEVEN_DAYS),
      },
      select: { id: true },
    });
  });
}

export async function revokeTeamInvitation(principal: Principal, requestedId: string, id: string) {
  requireSession(principal);
  return getDb().$transaction(async (db) => {
    const workspaceId = await requireTeamOwner(db, principal, requestedId, true);
    const now = await databaseTime(db);
    const result = await db.teamInvitation.updateMany({
      where: { id, workspaceId, ...pendingAt(now) },
      data: { revokedAt: now },
    });
    if (!result.count) throw new ApiError("NOT_FOUND");
    return { id };
  });
}

export async function listIncomingTeamInvitations(principal: Principal) {
  requireSession(principal);
  const items = await getDb().$queryRaw<{ id: string; workspaceName: string; expiresAt: Date }[]>`
    SELECT i.id, w.name AS "workspaceName", i."expiresAt"
    FROM "TeamInvitation" i
    JOIN "User" u ON u.id = i."inviteeId"
    JOIN "AccountEmailVerification" v ON v."userId" = u.id
      AND v.email COLLATE "C" = u.email COLLATE "C" AND v."verifiedAt" IS NOT NULL
    JOIN "Workspace" w ON w.id = i."workspaceId" AND w.type = 'TEAM'
    WHERE u.id = ${principal.userId}::uuid AND u."emailVerified"
      AND lower(u.email COLLATE "C") = i.email
      AND i."acceptedAt" IS NULL AND i."revokedAt" IS NULL AND i."expiresAt" > clock_timestamp()
    ORDER BY i."expiresAt", i.id LIMIT ${ACTIVE_LIMIT}
  `;
  return items.map((item) => ({ ...item, expiresAt: item.expiresAt.toISOString() }));
}

export async function acceptTeamInvitation(principal: Principal, id: string) {
  requireSession(principal);
  return getDb().$transaction(async (db) => {
    const invitation = await db.teamInvitation.findFirst({
      where: { id, inviteeId: principal.userId },
      select: { workspaceId: true, email: true },
    });
    if (!invitation) throw new ApiError("NOT_FOUND");

    // The verified invitation supplies workspace scope before the recipient is a member.
    const team = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Workspace" WHERE id = ${invitation.workspaceId}::uuid AND type = 'TEAM'
      FOR NO KEY UPDATE
    `;
    if (!team.length) throw new ApiError("NOT_FOUND");
    const [account] = await db.$queryRaw<{ email: string }[]>`
      SELECT email FROM "User"
      WHERE id = ${principal.userId}::uuid AND "emailVerified"
        AND lower(email COLLATE "C") = ${invitation.email}
      FOR SHARE
    `;
    if (!account || !(await hasAccountEmailProof(db, principal.userId, account.email))) {
      throw new ApiError("NOT_FOUND");
    }

    const now = await databaseTime(db);
    const result = await db.teamInvitation.updateMany({
      where: {
        id,
        inviteeId: principal.userId,
        workspaceId: invitation.workspaceId,
        ...pendingAt(now),
      },
      data: { acceptedAt: now },
    });
    if (!result.count) throw new ApiError("NOT_FOUND");
    const membership = await db.workspaceMember.createMany({
      data: { workspaceId: invitation.workspaceId, userId: principal.userId, role: "MEMBER" },
      skipDuplicates: true,
    });
    if (!membership.count) throw new ApiError("CONFLICT");
    return { id };
  });
}
