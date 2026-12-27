import "server-only";
import { openProfileSessions } from "./profiles";
import { createHash, randomBytes } from "node:crypto";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { lockCredentialIssuer } from "@/modules/identity/account-lock";
import { requirePersonalWorkspaceOwner, type Principal } from "@/modules/workspaces/authorization";

const summary = { id: true, name: true, createdAt: true, revokedAt: true } as const;

function serialize(device: {
  id: string;
  name: string | null;
  createdAt: Date;
  revokedAt: Date | null;
}) {
  return {
    id: device.id,
    name: device.name,
    createdAt: device.createdAt.toISOString(),
    revokedAt: device.revokedAt?.toISOString() ?? null,
  };
}

export async function listHerdrDevices(
  principal: Principal,
  requestedWorkspace: string,
  includeProfiles = false,
) {
  return getDb().$transaction(
    async (db) => {
      const { workspaceId, userId } = await requirePersonalWorkspaceOwner(
        principal,
        requestedWorkspace,
        db,
      );
      const devices = await db.herdrDevice.findMany({
        where: { workspaceId, userId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: summary,
      });
      if (!includeProfiles) return devices.map(serialize);
      const groups = await openProfileSessions(
        db,
        { workspaceId, userId },
        devices.map((d) => d.id),
      );
      return devices.map((device) => ({
        ...serialize(device),
        profileSessions: groups.get(device.id),
      }));
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export async function enrollHerdrDevice(
  principal: Principal,
  requestedWorkspace: string,
  name: string | null = null,
) {
  const db = getDb();
  return db.$transaction(async (tx) => {
    await lockCredentialIssuer(tx, principal);
    const { workspaceId, userId } = await requirePersonalWorkspaceOwner(
      principal,
      requestedWorkspace,
      tx,
    );
    const secret = randomBytes(32).toString("base64url");
    const device = await tx.herdrDevice.create({
      data: {
        workspaceId,
        userId,
        name,
        credentialDigest: createHash("sha256").update(secret).digest(),
      },
      select: summary,
    });
    return { ...serialize(device), credential: `herdr1.${device.id}.${secret}` };
  });
}

export async function renameHerdrDevice(
  principal: Principal,
  requestedWorkspace: string,
  deviceId: string,
  name: string | null,
) {
  return getDb().$transaction(async (tx) => {
    const { workspaceId, userId } = await requirePersonalWorkspaceOwner(
      principal,
      requestedWorkspace,
      tx,
    );
    const [device] = await tx.herdrDevice.updateManyAndReturn({
      where: { id: deviceId, workspaceId, userId },
      data: { name },
      select: summary,
    });
    if (!device) throw new ApiError("NOT_FOUND");
    return serialize(device);
  });
}

export async function revokeHerdrDevice(
  principal: Principal,
  requestedWorkspace: string,
  deviceId: string,
) {
  const db = getDb();
  return db.$transaction(async (tx) => {
    const { workspaceId, userId } = await requirePersonalWorkspaceOwner(
      principal,
      requestedWorkspace,
      tx,
    );
    await tx.$executeRaw`
      UPDATE "HerdrDevice" SET "revokedAt" = clock_timestamp()
      WHERE id = ${deviceId}::uuid AND "workspaceId" = ${workspaceId}::uuid
        AND "userId" = ${userId}::uuid AND "revokedAt" IS NULL
    `;
    const device = await tx.herdrDevice.findFirst({
      where: { id: deviceId, workspaceId, userId },
      select: summary,
    });
    if (!device) throw new ApiError("NOT_FOUND");
    return serialize(device);
  });
}
