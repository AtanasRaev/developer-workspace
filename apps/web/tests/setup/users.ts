import { expect } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createAuth } from "@/lib/auth";
import { getAuthEnv } from "@/lib/env/server";
import { uuidv7 } from "@/lib/uuidv7";
import { authRequest, sessionCookie, verifyCapturedEmail } from "./auth-request";

export const PASSWORD = "correct-horse-battery-staple";

let ipCounter = 0;
/** A new client IP for each request, so the auth rate limits do not apply. */
function nextIp(): string {
  ipCounter++;
  return `198.51.100.${(ipCounter % 250) + 1}`;
}

export interface TestUser {
  userId: string;
  email: string;
  /** `name=value` of the session cookie. */
  cookie: string;
}

/**
 * Registers a user and signs in. The email does not need to be in the test allowlist:
 * the user is registered through an auth instance whose allowlist contains it.
 */
export async function createSignedInUser(
  db: PrismaClient,
  email: string,
  name = "Test User",
): Promise<TestUser> {
  const auth = createAuth({ ...getAuthEnv(), SIGNUP_ALLOWED_EMAILS: email }, db);
  const signUp = await authRequest("/sign-up/email", {
    body: { email, name },
    ip: nextIp(),
    auth,
  });
  expect(signUp.status).toBe(200);
  await verifyCapturedEmail(email, { auth, ip: nextIp(), name, password: PASSWORD });
  const signIn = await authRequest("/sign-in/email", {
    body: { email, password: PASSWORD },
    ip: nextIp(),
  });
  expect(signIn.status).toBe(200);
  const cookie = sessionCookie(signIn);
  expect(cookie).toBeDefined();
  const user = await db.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { userId: user.id, email, cookie: cookie! };
}

/** Request headers with the session cookie. */
export function cookieHeaders(cookie?: string): Headers {
  const headers = new Headers();
  if (cookie !== undefined) headers.set("cookie", cookie);
  return headers;
}

/** Creates a TEAM workspace owned by `ownerId` with the given extra memberships (test data only). */
export async function createTeamWorkspace(
  db: PrismaClient,
  ownerId: string,
  members: { userId: string; role: "ADMIN" | "MEMBER" | "VIEWER" }[] = [],
  name = "Team",
): Promise<string> {
  const id = uuidv7();
  await db.workspace.create({
    data: {
      id,
      name,
      slug: `t-${id}`,
      type: "TEAM",
      ownerId,
      members: {
        create: [{ userId: ownerId, role: "OWNER" }, ...members],
      },
    },
  });
  return id;
}
