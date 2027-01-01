import { beforeEach, expect, it, vi } from "vitest";
import { requireAuth } from "@/modules/workspaces/authorization";

const { getSession, hasCompletePersonalSetup, ensurePersonalWorkspace, getDb } = vi.hoisted(() => ({
  getSession: vi.fn(),
  hasCompletePersonalSetup: vi.fn(),
  ensurePersonalWorkspace: vi.fn(),
  getDb: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({
  getAuth: () => ({ api: { getSession } }),
  getReadOnlySessionAuth: () => ({ api: { getSession } }),
}));
vi.mock("@/lib/db", () => ({ getDb }));
vi.mock("@/modules/identity/bootstrap", () => ({
  hasCompletePersonalSetup,
  ensurePersonalWorkspace,
}));

const userId = "01890000-0000-7000-8000-000000000001";
const sessionId = "synthetic-session";
const session = (emailVerified: boolean) => ({
  headers: new Headers(),
  response: { user: { id: userId, emailVerified }, session: { id: sessionId } },
});

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue(session(true));
  hasCompletePersonalSetup.mockResolvedValue(false);
});

it("reads a verified session without refresh or Personal setup repair", async () => {
  const headers = new Headers();
  await expect(requireAuth(headers, { readOnly: true })).resolves.toEqual({
    userId,
    sessionId,
    authMethod: "session",
  });
  expect(getSession).toHaveBeenCalledWith({
    headers,
    returnHeaders: true,
    query: { disableRefresh: true },
  });
  expect(hasCompletePersonalSetup).not.toHaveBeenCalled();
  expect(ensurePersonalWorkspace).not.toHaveBeenCalled();
  expect(getDb).not.toHaveBeenCalled();
});

it("only defers renewal on an explicit request from the handler", async () => {
  const headers = new Headers({ "x-expected-user-id": "unrelated" });
  await requireAuth(headers, { readOnly: true });
  expect(getSession).toHaveBeenLastCalledWith({
    headers,
    returnHeaders: true,
    query: { disableRefresh: true },
  });
  const plain = new Headers();
  await requireAuth(plain, { readOnly: true, deferRefresh: true });
  expect(getSession).toHaveBeenLastCalledWith({ headers: plain, returnHeaders: true });
  expect(hasCompletePersonalSetup).not.toHaveBeenCalled();
});

it("rejects an unverified session in read-only mode", async () => {
  getSession.mockResolvedValue(session(false));
  await expect(requireAuth(new Headers(), { readOnly: true })).rejects.toMatchObject({
    code: "UNAUTHENTICATED",
  });
  expect(ensurePersonalWorkspace).not.toHaveBeenCalled();
});

it("repairs an incomplete setup in the default mode", async () => {
  const db = {};
  getDb.mockReturnValue(db);
  await requireAuth(new Headers());
  expect(hasCompletePersonalSetup).toHaveBeenCalledWith(userId, db);
  expect(ensurePersonalWorkspace).toHaveBeenCalledWith(userId, db);
});
