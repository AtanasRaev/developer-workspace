import "server-only";
import { randomBytes } from "node:crypto";
import { isIPv4, SocketAddress } from "node:net";
import { parseCookies } from "better-auth/cookies";
import { hashPassword, makeSignature, verifyPassword } from "better-auth/crypto";
import type { ChangePasswordInput } from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { countAddressRequest, trustedClientAddress } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { sessionCookieName } from "@/lib/security/session-cookie";
import type { Principal, SessionPrincipal } from "@/modules/workspaces/authorization";
import { lockAccount } from "./account-lock";
import { revokeCredentials } from "./auth-email";

// Match the authentication limits for IPv4-mapped addresses and IPv6 /64 networks.
function addressKey(ip: string) {
  if (isIPv4(ip)) return ip;
  const { address } = new SocketAddress({ family: "ipv6", address: ip });
  if (address.startsWith("::ffff:") && address.includes(".")) return address.slice(7);
  const [left, right] = address.split("::");
  const prefix = left ? left.split(":") : [];
  const suffix = right ? right.split(":") : [];
  const zeros = Array<string>(8 - prefix.length - suffix.length).fill("0");
  return [...prefix, ...zeros, ...suffix].slice(0, 4).join(":");
}

async function checkLimits(
  principal: Principal,
  headers: Headers,
  action: "password" | "revoke-others",
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const env = getAuthEnv();
  const ip = trustedClientAddress(headers, env.AUTH_TRUSTED_PROXY, env.TRUSTED_PROXY_HOPS);
  if (ip === null) throw new ApiError("VALIDATION_ERROR");
  const limit = action === "password" ? 5 : 30;
  const db = getDb();
  for (const [scope, key, max] of [
    ["ip", ip ? addressKey(ip) : "private", ip ? limit : 30],
    ["user", principal.userId, limit],
  ] as const) {
    const counter = await countAddressRequest(
      db,
      env.BETTER_AUTH_SECRET,
      `account/${action}/${scope}`,
      key,
      max,
    );
    if (!counter || counter.count > max) throw new ApiError("RATE_LIMITED");
  }
  return principal;
}

// requireAuth checked the signature. Match the same token again under the account
// and session locks. A password change can replace the token without changing the ID.
async function lockSession(
  tx: Prisma.TransactionClient,
  principal: SessionPrincipal,
  headers: Headers,
) {
  const { userId, sessionId } = principal;
  const user = await lockAccount(tx, userId);
  if (!user?.emailVerified) throw new ApiError("UNAUTHENTICATED");
  const cookies = parseCookies(headers.get("cookie") ?? "");
  const name = sessionCookieName(getAuthEnv().BETTER_AUTH_URL);
  const token = cookies.get(name)?.split(".", 1)[0];
  if (!token) throw new ApiError("UNAUTHENTICATED");
  const [session] = await tx.$queryRaw<{ expiresAt: Date }[]>`
    SELECT "expiresAt" FROM "Session"
    WHERE id = ${sessionId}::uuid AND "userId" = ${userId}::uuid AND token = ${token}
    FOR UPDATE
  `;
  if (!session || session.expiresAt <= new Date()) throw new ApiError("UNAUTHENTICATED");
  return {
    addressVersion: user.addressVersion,
    expiresAt: session.expiresAt,
    name,
    persistent: !cookies.has("better-auth.dont_remember"),
  };
}

export async function changePassword(
  principal: Principal,
  headers: Headers,
  input: ChangePasswordInput,
) {
  const caller = await checkLimits(principal, headers, "password");
  const { userId, sessionId } = caller;
  const db = getDb();
  const credential = { userId, providerId: "credential", accountId: userId };
  const account = await db.account.findFirst({
    where: credential,
    select: { id: true, password: true, user: { select: { addressVersion: true } } },
  });
  const { currentPassword, newPassword, revokeDevices } = input;
  if (
    !account?.password ||
    !(await verifyPassword({ hash: account.password, password: currentPassword }))
  ) {
    return "WRONG_CURRENT_PASSWORD" as const;
  }
  // Better Auth normalizes both passwords before scrypt.
  if (newPassword.normalize("NFKC") === currentPassword.normalize("NFKC")) {
    return "PASSWORD_UNCHANGED" as const;
  }
  const password = await hashPassword(newPassword);
  const token = randomBytes(32).toString("base64url");
  const env = getAuthEnv();
  const signature = await makeSignature(token, env.BETTER_AUTH_SECRET);
  const value = encodeURIComponent(`${token}.${signature}`);
  return db.$transaction(async (tx) => {
    const session = await lockSession(tx, caller, headers);
    if (session.addressVersion !== account.user.addressVersion)
      throw new ApiError("UNAUTHENTICATED");
    const updated = await tx.account.updateMany({
      where: { ...credential, id: account.id, password: account.password },
      data: { password },
    });
    if (updated.count !== 1) throw new ApiError("UNAUTHENTICATED");

    const data = await revokeCredentials(tx, userId, new Date(), { sessionId, revokeDevices });
    await tx.authEmailToken.deleteMany({ where: { userId, kind: "reset" } });
    await tx.session.update({ where: { id: sessionId }, data: { token }, select: { id: true } });
    const secure = env.BETTER_AUTH_URL.startsWith("https:") ? "; Secure" : "";
    const expiry = session.persistent ? `; Expires=${session.expiresAt.toUTCString()}` : "";
    const setCookie = `${session.name}=${value}; Path=/; HttpOnly; SameSite=Lax${secure}${expiry}`;
    return { data, setCookie };
  });
}

export async function revokeOtherSessions(principal: Principal, headers: Headers) {
  const caller = await checkLimits(principal, headers, "revoke-others");
  return getDb().$transaction(async (tx) => {
    await lockSession(tx, caller, headers);
    const { sessions } = await revokeCredentials(tx, caller.userId, new Date(), {
      sessionId: caller.sessionId,
      revokeDevices: false,
    });
    return { sessions };
  });
}
