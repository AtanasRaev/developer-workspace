import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as catchAll from "@/app/api/v1/[[...path]]/route";
import * as meRoute from "@/app/api/v1/me/route";
import * as workspaceRoute from "@/app/api/v1/workspaces/[id]/route";
import * as workspacesRoute from "@/app/api/v1/workspaces/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

type Handler = (request: Request) => Promise<Response>;

/**
 * A session that needs a refresh (updateAge has passed). A session check would extend
 * `expiresAt` and send a cookie. A rejected route or method must do neither.
 */
async function sessionThatNeedsRefresh() {
  const user = await createSignedInUser(db, "owner@example.com");
  // The newest session is the one of the sign-in cookie.
  const session = await db.session.findFirstOrThrow({
    where: { userId: user.userId },
    orderBy: { createdAt: "desc" },
  });
  const expiresAt = new Date(Date.now() + 5 * DAY_MS);
  await db.session.update({ where: { id: session.id }, data: { expiresAt } });
  return { user, sessionId: session.id, expiresAt };
}

async function expectSessionUnchanged(sessionId: string, expiresAt: Date): Promise<void> {
  const session = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
  expect(session.expiresAt.getTime()).toBe(expiresAt.getTime());
}

describe("rejected methods and paths do no session work", () => {
  it.each([
    ["POST", "/me", meRoute.POST],
    ["DELETE", "/workspaces", workspacesRoute.DELETE],
    ["PUT", "/workspaces/01890000-0000-7000-8000-0000000000d1", workspaceRoute.PUT],
  ] as const)("%s %s gives 405 and does not refresh the session", async (method, path, handler) => {
    const { user, sessionId, expiresAt } = await sessionThatNeedsRefresh();
    const res = await apiRequest(handler as Handler, path, { method, cookie: user.cookie });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe(
      path === "/workspaces" ? "GET, HEAD, OPTIONS, POST" : "GET, HEAD, OPTIONS, PATCH",
    );
    expect(res.headers.get("set-cookie")).toBeNull();
    expect((await res.json()).error.code).toBe("METHOD_NOT_ALLOWED");
    await expectSessionUnchanged(sessionId, expiresAt);
  });

  it.each(["GET", "POST", "DELETE"] as const)(
    "%s on an unknown path gives 404 and does not refresh the session",
    async (method) => {
      const { user, sessionId, expiresAt } = await sessionThatNeedsRefresh();
      const res = await apiRequest(catchAll[method], "/workspaces/x/extra", {
        method,
        cookie: user.cookie,
      });
      expect(res.status).toBe(404);
      expect(res.headers.get("set-cookie")).toBeNull();
      expect((await res.json()).error.code).toBe("NOT_FOUND");
      await expectSessionUnchanged(sessionId, expiresAt);
    },
  );

  it("GET on the real route still refreshes the session (control)", async () => {
    const { user, sessionId, expiresAt } = await sessionThatNeedsRefresh();
    const res = await apiRequest(meRoute.GET, "/me", { cookie: user.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("session_token=");
    const session = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
    expect(session.expiresAt.getTime()).toBeGreaterThan(expiresAt.getTime());
  });
});
