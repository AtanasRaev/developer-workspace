import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { apiHandler } from "@/lib/api/handler";
import { createAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { uuidv7 } from "@/lib/uuidv7";
import {
  requireAuth,
  requireWorkspaceMember,
  requireWorkspaceRole,
} from "@/modules/workspaces/authorization";
import { WorkspaceIdParams } from "@devws/contracts";
import { apiRequest } from "../setup/api-request";
import { authRequest, SESSION_COOKIE } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { cookieHeaders, createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

async function expectApiError(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).code).toBe(code);
}

/** A database client that counts interactive transactions. */
function countingDb(): { db: PrismaClient; transactions: () => number } {
  let count = 0;
  const proxy = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "$transaction") {
        return (...args: unknown[]) => {
          count++;
          return (target.$transaction as (...a: unknown[]) => unknown)(...args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { db: proxy, transactions: () => count };
}

describe("requireAuth: sessions", () => {
  it("rejects a request without a session cookie", async () => {
    await expectApiError(requireAuth(cookieHeaders()), "UNAUTHENTICATED");
  });

  it("rejects a tampered session cookie", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const value = user.cookie.slice(SESSION_COOKIE.length + 1);
    const swapped = value[3] === "A" ? "B" : "A";
    const tampered = `${SESSION_COOKIE}=${value.slice(0, 3)}${swapped}${value.slice(4)}`;
    await expectApiError(requireAuth(cookieHeaders(tampered)), "UNAUTHENTICATED");
  });

  it("rejects an expired session and clears the session cookie", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    await db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } });
    const responseHeaders = new Headers();
    await expectApiError(
      requireAuth(cookieHeaders(user.cookie), { responseHeaders }),
      "UNAUTHENTICATED",
    );
    const cleared = responseHeaders.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(cleared).toMatch(/Max-Age=0/i);
  });

  it("rejects a session after sign-out", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const signOut = await authRequest("/sign-out", {
      cookie: user.cookie,
      origin: "http://localhost:3000",
      ip: "198.51.100.200",
    });
    expect(signOut.status).toBe(200);
    await expectApiError(requireAuth(cookieHeaders(user.cookie)), "UNAUTHENTICATED");
  });

  it("returns a principal without the session token", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const principal = await requireAuth(cookieHeaders(user.cookie));
    // Sign-up and sign-in each make a session. The cookie belongs to the latest one.
    const session = await db.session.findFirstOrThrow({
      where: { userId: user.userId },
      orderBy: { createdAt: "desc" },
    });
    expect(principal).toEqual({
      userId: user.userId,
      authMethod: "session",
      sessionId: session.id,
    });
    expect(JSON.stringify(principal)).not.toContain(session.token);
  });

  it("throws a non-API error (500 path) when the session read fails", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const failingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "session") {
          return new Proxy(
            {},
            {
              get: () => () => Promise.reject(new Error("simulated database failure")),
            },
          );
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const auth = createAuth(getAuthEnv(), failingDb);
    const error = await requireAuth(cookieHeaders(user.cookie), { auth }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeDefined();
    expect(error).not.toBeInstanceOf(ApiError);
  });
});

describe("requireAuth: refresh option", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  /** Signs in and moves the session so that updateAge (1 day) has passed. Returns the session ID. */
  async function staleSession(): Promise<{ cookie: string; sessionId: string; expiresAt: Date }> {
    const user = await createSignedInUser(db, "owner@example.com");
    const session = await db.session.findFirstOrThrow({
      where: { userId: user.userId },
      orderBy: { createdAt: "desc" },
    });
    const expiresAt = new Date(Date.now() + 5 * DAY_MS);
    await db.session.update({ where: { id: session.id }, data: { expiresAt } });
    return { cookie: user.cookie, sessionId: session.id, expiresAt };
  }

  it("does not refresh a session after updateAge with refresh: false", async () => {
    const stale = await staleSession();
    const responseHeaders = new Headers();
    const principal = await requireAuth(cookieHeaders(stale.cookie), {
      responseHeaders,
      refresh: false,
    });
    expect(principal.sessionId).toBe(stale.sessionId);
    expect(responseHeaders.getSetCookie()).toEqual([]);
    const row = await db.session.findUniqueOrThrow({ where: { id: stale.sessionId } });
    expect(row.expiresAt.getTime()).toBe(stale.expiresAt.getTime());
  });

  it("refreshes the same session by default", async () => {
    const stale = await staleSession();
    const responseHeaders = new Headers();
    await requireAuth(cookieHeaders(stale.cookie), { responseHeaders });
    const cookie = responseHeaders.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(cookie).toMatch(/Max-Age=604800/);
    const row = await db.session.findUniqueOrThrow({ where: { id: stale.sessionId } });
    expect(row.expiresAt.getTime()).toBeGreaterThan(stale.expiresAt.getTime() + DAY_MS);
  });

  it("still rejects an expired session with refresh: false", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    await db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } });
    await expectApiError(
      requireAuth(cookieHeaders(user.cookie), { refresh: false }),
      "UNAUTHENTICATED",
    );
  });

  it("still repairs an incomplete personal setup with refresh: false", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    await db.userPreferences.deleteMany({ where: { userId: user.userId } });
    await requireAuth(cookieHeaders(user.cookie), { refresh: false });
    expect(await db.userPreferences.count({ where: { userId: user.userId } })).toBe(1);
  });
});

describe("requireAuth: personal workspace repair", () => {
  it("does not run a transaction when the setup is complete", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const counting = countingDb();
    await requireAuth(cookieHeaders(user.cookie), { db: counting.db });
    expect(counting.transactions()).toBe(0);
  });

  it("recreates missing preferences, then a missing membership, without duplicates", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const headers = cookieHeaders(user.cookie);
    const workspace = await db.workspace.findFirstOrThrow({ where: { ownerId: user.userId } });

    await db.userPreferences.deleteMany({ where: { userId: user.userId } });
    await requireAuth(headers);
    expect(await db.userPreferences.count({ where: { userId: user.userId } })).toBe(1);

    await db.workspaceMember.deleteMany({ where: { userId: user.userId } });
    await requireAuth(headers);
    const members = await db.workspaceMember.findMany({ where: { userId: user.userId } });
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ workspaceId: workspace.id, role: "OWNER" });

    const counting = countingDb();
    await requireAuth(headers, { db: counting.db });
    expect(counting.transactions()).toBe(0);
    expect(await db.workspace.count({ where: { ownerId: user.userId } })).toBe(1);
    expect(await db.workspaceMember.count({ where: { userId: user.userId } })).toBe(1);
    expect(await db.userPreferences.count({ where: { userId: user.userId } })).toBe(1);
  });

  it("recreates missing preferences and a missing membership with one requireAuth call", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const workspace = await db.workspace.findFirstOrThrow({
      where: { ownerId: user.userId, type: "PERSONAL" },
    });

    await db.userPreferences.deleteMany({ where: { userId: user.userId } });
    await db.workspaceMember.deleteMany({
      where: { workspaceId: workspace.id, userId: user.userId, role: "OWNER" },
    });
    expect(await db.userPreferences.count({ where: { userId: user.userId } })).toBe(0);
    expect(await db.workspaceMember.count({ where: { userId: user.userId } })).toBe(0);

    await requireAuth(cookieHeaders(user.cookie));

    const workspaces = await db.workspace.findMany({ where: { ownerId: user.userId } });
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatchObject({ id: workspace.id, type: "PERSONAL" });
    const members = await db.workspaceMember.findMany({ where: { userId: user.userId } });
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ workspaceId: workspace.id, role: "OWNER" });
    expect(await db.userPreferences.count({ where: { userId: user.userId } })).toBe(1);
  });

  it("repairs once under 10 concurrent requests", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    await db.workspaceMember.deleteMany({ where: { userId: user.userId } });
    const headers = cookieHeaders(user.cookie);
    await Promise.all(Array.from({ length: 10 }, () => requireAuth(headers)));
    expect(await db.workspace.count({ where: { ownerId: user.userId } })).toBe(1);
    expect(await db.workspaceMember.count({ where: { userId: user.userId } })).toBe(1);
    expect(await db.userPreferences.count({ where: { userId: user.userId } })).toBe(1);
  });

  it("repairs a personal membership that was demoted to MEMBER", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const workspace = await db.workspace.findFirstOrThrow({
      where: { ownerId: user.userId, type: "PERSONAL" },
    });
    await db.workspaceMember.updateMany({
      where: { workspaceId: workspace.id, userId: user.userId },
      data: { role: "MEMBER" },
    });

    await requireAuth(cookieHeaders(user.cookie));

    const members = await db.workspaceMember.findMany({ where: { userId: user.userId } });
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ workspaceId: workspace.id, role: "OWNER" });
  });

  it("creates the personal workspace for a user who has only a TEAM membership", async () => {
    const owner = await createSignedInUser(db, "owner@example.com");
    const user = await createSignedInUser(db, "member@example.com");
    const team = await createTeamWorkspace(db, owner.userId, [
      { userId: user.userId, role: "MEMBER" },
    ]);
    await db.workspace.deleteMany({ where: { ownerId: user.userId, type: "PERSONAL" } });
    await db.userPreferences.deleteMany({ where: { userId: user.userId } });
    expect(await db.workspaceMember.count({ where: { userId: user.userId } })).toBe(1);

    await requireAuth(cookieHeaders(user.cookie));

    const personal = await db.workspace.findMany({
      where: { ownerId: user.userId, type: "PERSONAL" },
    });
    expect(personal).toHaveLength(1);
    const members = await db.workspaceMember.findMany({
      where: { userId: user.userId },
      orderBy: { workspaceId: "asc" },
    });
    expect(members.map((m) => [m.workspaceId, m.role]).sort()).toEqual(
      [
        [team, "MEMBER"],
        [personal[0]!.id, "OWNER"],
      ].sort(),
    );
    expect(await db.userPreferences.count({ where: { userId: user.userId } })).toBe(1);
  });

  it("fails closed when the repair fails", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    await db.workspaceMember.deleteMany({ where: { userId: user.userId } });
    const failingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "$transaction") {
          return () => Promise.reject(new Error("simulated transaction failure"));
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const error = await requireAuth(cookieHeaders(user.cookie), { db: failingDb }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ApiError);
    expect(await db.workspaceMember.count({ where: { userId: user.userId } })).toBe(0);
  });
});

describe("requireWorkspaceMember", () => {
  it("returns the access of a member", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const principal = await requireAuth(cookieHeaders(user.cookie));
    const workspace = await db.workspace.findFirstOrThrow({ where: { ownerId: user.userId } });
    expect(await requireWorkspaceMember(principal, workspace.id)).toEqual({
      workspaceId: workspace.id,
      userId: user.userId,
      role: "OWNER",
    });
  });

  it("gives WORKSPACE_NOT_FOUND for another user's, a random and an invalid workspace ID", async () => {
    const a = await createSignedInUser(db, "owner@example.com");
    const b = await createSignedInUser(db, "second@example.com");
    const principalB = await requireAuth(cookieHeaders(b.cookie));
    const workspaceA = await db.workspace.findFirstOrThrow({ where: { ownerId: a.userId } });
    await expectApiError(requireWorkspaceMember(principalB, workspaceA.id), "WORKSPACE_NOT_FOUND");
    await expectApiError(requireWorkspaceMember(principalB, uuidv7()), "WORKSPACE_NOT_FOUND");
    await expectApiError(requireWorkspaceMember(principalB, "x"), "WORKSPACE_NOT_FOUND");
  });
});

describe("requireWorkspaceRole", () => {
  // Test-only handler. No route file uses requireWorkspaceRole in v0.0.4.
  const adminOnly = apiHandler({
    route: "/test/workspaces/[id]/admin",
    auth: true,
    params: WorkspaceIdParams,
    async handle({ principal, params }) {
      const access = await requireWorkspaceRole(principal, params.id, ["OWNER", "ADMIN"]);
      return { data: { workspaceId: access.workspaceId, role: access.role } };
    },
  });

  it("allows an allowed role, forbids another role and hides the workspace from non-members", async () => {
    const a = await createSignedInUser(db, "owner@example.com");
    const b = await createSignedInUser(db, "second@example.com");
    const c = await createSignedInUser(db, "third@example.com");
    const teamId = await createTeamWorkspace(db, a.userId, [{ userId: b.userId, role: "VIEWER" }]);
    const params = { id: teamId };

    const owner = await apiRequest(adminOnly, `/workspaces/${teamId}/admin`, {
      cookie: a.cookie,
      params,
    });
    expect(owner.status).toBe(200);
    expect(await owner.json()).toEqual({ data: { workspaceId: teamId, role: "OWNER" } });

    const viewer = await apiRequest(adminOnly, `/workspaces/${teamId}/admin`, {
      cookie: b.cookie,
      params,
    });
    expect(viewer.status).toBe(403);
    const viewerBody = await viewer.json();
    expect(viewerBody.error).toMatchObject({ code: "FORBIDDEN" });
    expect(viewerBody.error.requestId).toBe(viewer.headers.get("x-request-id"));

    const outsider = await apiRequest(adminOnly, `/workspaces/${teamId}/admin`, {
      cookie: c.cookie,
      params,
    });
    expect(outsider.status).toBe(404);
    expect((await outsider.json()).error.code).toBe("WORKSPACE_NOT_FOUND");
  });
});
