import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import type { Principal } from "@/modules/workspaces/authorization";
import { lockAccount } from "./account-lock";
import { getVerificationMailer } from "./verification-mail";

const MINUTE = 60_000;

function sessionUser(principal: Principal): string {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  return principal.userId;
}

async function databaseTime(db: Prisma.TransactionClient) {
  const [row] = await db.$queryRaw<{ now: Date }[]>`
    SELECT date_trunc('milliseconds', clock_timestamp()) AS now
  `;
  return row!.now;
}

function digest(code: string) {
  return createHash("sha256").update(code, "ascii").digest("hex");
}

export async function hasAccountEmailProof(
  db: Prisma.TransactionClient,
  userId: string,
  email: string,
) {
  const [row] = await db.$queryRaw<{ ok: boolean }[]>`
    SELECT EXISTS (
      SELECT FROM "AccountEmailVerification" v JOIN "User" u ON u.id = v."userId"
      WHERE u.id = ${userId}::uuid AND u."emailVerified" AND v."addressVersion" = u."addressVersion"
        AND v.email COLLATE "C" = ${email} COLLATE "C" AND v."verifiedAt" IS NOT NULL
    ) AS ok
  `;
  return row?.ok === true;
}

export async function readAccountEmailStatus(principal: Principal) {
  const userId = sessionUser(principal);
  const [account] = await getDb().$queryRaw<{ email: string; verified: boolean }[]>`
    SELECT u.email, (u."emailVerified" AND EXISTS (
      SELECT FROM "AccountEmailVerification" v
      WHERE v."userId" = u.id AND v.email COLLATE "C" = u.email COLLATE "C"
        AND v."addressVersion" = u."addressVersion" AND v."verifiedAt" IS NOT NULL
    )) AS verified
    FROM "User" u WHERE u.id = ${userId}::uuid AND u."emailVerified"
  `;
  if (!account) throw new ApiError("UNAUTHENTICATED");
  return account;
}

export async function requestEmailVerification(principal: Principal) {
  const userId = sessionUser(principal);
  const send = getVerificationMailer();
  const code = randomBytes(16).toString("hex");
  const email = await getDb().$transaction(async (db) => {
    const user = await lockAccount(db, userId);
    if (!user?.emailVerified) throw new ApiError("UNAUTHENTICATED");
    const previous = await db.accountEmailVerification.findUnique({ where: { userId } });
    const issuedAt = await databaseTime(db);
    if (
      (user.emailVerified && previous?.email === user.email && previous.verifiedAt) ||
      (previous && issuedAt.getTime() - previous.issuedAt.getTime() < MINUTE)
    ) {
      throw new ApiError("CONFLICT");
    }
    const challenge = {
      email: user.email,
      addressVersion: user.addressVersion,
      digest: digest(code),
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 15 * MINUTE),
      verifiedAt: null,
    };
    await db.accountEmailVerification.upsert({
      where: { userId },
      create: { userId, ...challenge },
      update: challenge,
    });
    return user.email;
  });
  // A delivery failure or uncertain response leaves the cooldown in place. A later request
  // replaces this code. An address change during delivery invalidates this code.
  await send({ to: email, code });
}

export async function confirmEmailVerification(principal: Principal, code: string) {
  const userId = sessionUser(principal);
  await getDb().$transaction(async (db) => {
    const user = await lockAccount(db, userId);
    if (!user?.emailVerified) throw new ApiError("UNAUTHENTICATED");
    const verifiedAt = await databaseTime(db);
    const proof = {
      userId,
      email: user.email,
      addressVersion: user.addressVersion,
      digest: digest(code),
    };
    const update = await db.accountEmailVerification.updateMany({
      where: {
        ...proof,
        expiresAt: { gt: verifiedAt },
        verifiedAt: null,
      },
      data: { verifiedAt },
    });
    if (update.count) return;
    // The expiry limits the first confirmation. A repeat leaves the proof unchanged.
    const verified = await db.accountEmailVerification.findFirst({
      where: { ...proof, verifiedAt: { not: null } },
      select: { verifiedAt: true },
    });
    if (!verified) throw new ApiError("CONFLICT");
  });
}
