import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { APIError, createAuthEndpoint, formCsrfMiddleware } from "better-auth/api";
import { ChangeNameInput } from "@devws/contracts";
import { z } from "zod";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { findAddressAccounts, lockAccount } from "./account-lock";

type Kind = "verify" | "reset";
type Deliver = (kind: Kind, email: string, token: string) => Promise<void> | void;

const lifetime = { verify: 24 * 60 * 60_000, reset: 30 * 60_000 };
const address = z.email().transform((email) => email.toLowerCase());
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function revokeCredentials(
  db: Prisma.TransactionClient,
  userId: string,
  now: Date,
  keep?: { sessionId: string; revokeDevices: boolean },
) {
  const { count: sessions } = await db.session.deleteMany({
    where: { userId, ...(keep && { id: { not: keep.sessionId } }) },
  });
  if (keep && !keep.revokeDevices) return { sessions, tokens: 0, devices: 0 };
  const { count: tokens } = await db.projectTerminalToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: now },
  });
  const { count: devices } = await db.herdrDevice.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: now },
  });
  return { sessions, tokens, devices };
}

export function authEmailPlugin(
  db: PrismaClient,
  deliver: Deliver,
  origin: string,
  allowActivationMail: (email: string) => Promise<boolean>,
) {
  async function issue(email: string, kind: Kind, register = false) {
    const mailAllowed = kind !== "verify" || (await allowActivationMail(email));
    if (!mailAllowed && !register) return;
    const recipient = await db.$transaction(async (tx) => {
      let users = await findAddressAccounts(tx, email, true);
      if (users.length === 0 && register) {
        await tx.user.createMany({ data: { email, name: "" }, skipDuplicates: true });
        users = await findAddressAccounts(tx, email, true);
      }
      if (!mailAllowed) return;
      const user = users[0];
      if (users.length !== 1 || user?.emailVerified !== (kind === "reset")) return;
      const token = randomBytes(32).toString("base64url");
      const data = {
        digest: digest(token),
        addressVersion: user.addressVersion,
        expiresAt: new Date(Date.now() + lifetime[kind]),
      };
      await tx.authEmailToken.upsert({
        where: { userId_kind: { userId: user.id, kind } },
        create: { userId: user.id, kind, ...data },
        update: data,
      });
      return { email: user.email, token };
    });
    if (recipient) await deliver(kind, recipient.email, recipient.token);
  }

  async function consume(
    kind: Kind,
    token: string,
    hashPassword: () => Promise<string>,
    displayName?: string,
  ) {
    const tokenDigest = digest(token);
    const candidate = await db.authEmailToken.findUnique({
      where: { digest: tokenDigest, kind, expiresAt: { gt: new Date() } },
      select: { userId: true },
    });
    if (!candidate) return false;
    const password = await hashPassword();

    return db.$transaction(async (tx) => {
      const { userId } = candidate;
      const user = await lockAccount(tx, userId);
      if (!user || user.emailVerified !== (kind === "reset")) return false;
      const now = new Date();
      const consumed = await tx.authEmailToken.deleteMany({
        where: {
          userId,
          kind,
          digest: tokenDigest,
          addressVersion: user.addressVersion,
          expiresAt: { gt: now },
        },
      });
      if (!consumed.count) return false;

      const credential = { userId, accountId: userId, providerId: "credential" };
      const updated = await tx.account.updateMany({ where: credential, data: { password } });
      if (!updated.count) await tx.account.create({ data: { ...credential, password } });

      if (kind === "verify") {
        await tx.user.update({
          where: { id: userId },
          data: { name: displayName, emailVerified: true, image: null },
        });
      }
      await revokeCredentials(tx, userId, now);
      await tx.authEmailToken.deleteMany({ where: { userId } });
      return true;
    });
  }

  function passwordEndpoint(path: "/verify-email" | "/reset-password", kind: Kind) {
    return createAuthEndpoint(
      path,
      {
        method: "POST",
        use: [formCsrfMiddleware],
        body: z.object({
          token: tokenSchema,
          newPassword: z.string(),
          name: ChangeNameInput.shape.name.optional(),
        }),
      },
      async (ctx) => {
        if (kind === "verify" && ctx.request?.headers.get("origin") !== origin) {
          throw new APIError("FORBIDDEN", { code: "INVALID_ORIGIN" });
        }
        const { token, newPassword, name: displayName } = ctx.body;
        const { minPasswordLength, maxPasswordLength } = ctx.context.password.config;
        if (newPassword.length < minPasswordLength)
          throw new APIError("BAD_REQUEST", { code: "PASSWORD_TOO_SHORT" });
        if (newPassword.length > maxPasswordLength)
          throw new APIError("BAD_REQUEST", { code: "PASSWORD_TOO_LONG" });
        if (kind === "verify" && !displayName) throw new APIError("BAD_REQUEST");
        const hash = () => ctx.context.password.hash(newPassword);
        if (!(await consume(kind, token, hash, displayName))) {
          throw new APIError("BAD_REQUEST", { code: "INVALID_TOKEN" });
        }
        return ctx.json({ status: true });
      },
    );
  }

  return {
    id: "address-bound-auth",
    endpoints: {
      signUpEmail: createAuthEndpoint(
        "/sign-up/email",
        {
          method: "POST",
          use: [formCsrfMiddleware],
          body: z.object({ email: address, name: ChangeNameInput.shape.name }),
        },
        async (ctx) => {
          await issue(ctx.body.email, "verify", true);
          return ctx.json({ status: true });
        },
      ),
      sendVerificationEmail: createAuthEndpoint(
        "/send-verification-email",
        {
          method: "POST",
          use: [formCsrfMiddleware],
          body: z.object({ email: address }),
        },
        async (ctx) => {
          await issue(ctx.body.email, "verify");
          return ctx.json({ status: true });
        },
      ),
      requestPasswordReset: createAuthEndpoint(
        "/request-password-reset",
        {
          method: "POST",
          use: [formCsrfMiddleware],
          body: z.object({ email: address }),
        },
        async (ctx) => {
          await issue(ctx.body.email, "reset");
          return ctx.json({ status: true });
        },
      ),
      verifyEmail: passwordEndpoint("/verify-email", "verify"),
      resetPassword: passwordEndpoint("/reset-password", "reset"),
    },
  };
}
