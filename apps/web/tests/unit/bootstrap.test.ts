import { afterEach, describe, expect, it, vi } from "vitest";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import {
  MAX_ATTEMPTS,
  PERSONAL_WORKSPACE_INDEX,
  bootstrapInAuthHook,
  ensurePersonalWorkspace,
} from "@/modules/identity/bootstrap";
import { runWithRequestContext } from "@/lib/request-context";
import { captureLogs, withoutTime } from "../setup/logs";

const USER_ID = "01890000-0000-7000-8000-000000000001";
const EMAIL = "owner@example.com";

// P2002 shape observed from Prisma 7.10.1 with @prisma/adapter-pg.
function uniqueViolation(index: string) {
  return new Prisma.PrismaClientKnownRequestError(`Unique constraint failed: ${index}`, {
    code: "P2002",
    clientVersion: "7.10.1",
    meta: {
      driverAdapterError: {
        name: "DriverAdapterError",
        cause: {
          originalCode: "23505",
          kind: "UniqueConstraintViolation",
          constraint: { index },
          table: "Workspace",
        },
      },
      modelName: "Workspace",
    },
  });
}

function foreignKeyViolation() {
  return new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", {
    code: "P2003",
    clientVersion: "7.10.1",
    meta: { modelName: "Workspace" },
  });
}

/** A fake transaction client. The calls are recorded. */
function fakeTx(existingWorkspaceId?: string) {
  return {
    $queryRaw: vi.fn(async () => [{ emailVerified: true }]),
    workspace: {
      findFirst: vi.fn(async () => (existingWorkspaceId ? { id: existingWorkspaceId } : null)),
      create: vi.fn(async () => ({})),
    },
    workspaceMember: {
      createMany: vi.fn(async () => ({ count: 1 })),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    userPreferences: {
      createMany: vi.fn(async () => ({ count: 1 })),
    },
  };
}

/**
 * A fake database. Each `$transaction` call takes the next scripted step: an error to throw,
 * or a fake transaction client to run the callback with.
 */
function fakeDb(steps: Array<Error | ReturnType<typeof fakeTx>>) {
  const $transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
    const step = steps[$transaction.mock.calls.length - 1];
    if (!step) throw new Error("unexpected $transaction call");
    if (step instanceof Error) throw step;
    return fn(step);
  });
  return { db: { $transaction } as unknown as PrismaClient, $transaction };
}

describe("ensurePersonalWorkspace", () => {
  it("creates the workspace, the OWNER membership and the preferences", async () => {
    const tx = fakeTx();
    const { db, $transaction } = fakeDb([tx]);

    const { workspaceId } = await ensurePersonalWorkspace(USER_ID, db);

    expect($transaction).toHaveBeenCalledTimes(1);
    expect(tx.workspace.create).toHaveBeenCalledWith({
      data: {
        id: workspaceId,
        name: "Personal",
        slug: `p-${workspaceId}`,
        type: "PERSONAL",
        ownerId: USER_ID,
      },
    });
    expect(tx.workspaceMember.createMany).toHaveBeenCalledWith({
      data: [{ workspaceId, userId: USER_ID, role: "OWNER" }],
      skipDuplicates: true,
    });
    expect(tx.workspaceMember.updateMany).toHaveBeenCalledWith({
      where: { workspaceId, userId: USER_ID, role: { not: "OWNER" } },
      data: { role: "OWNER" },
    });
    expect(tx.userPreferences.createMany).toHaveBeenCalledWith({
      data: [{ userId: USER_ID }],
      skipDuplicates: true,
    });
  });

  it("uses the existing workspace and does not create a new one", async () => {
    const tx = fakeTx("existing-id");
    const { db } = fakeDb([tx]);

    await expect(ensurePersonalWorkspace(USER_ID, db)).resolves.toEqual({
      workspaceId: "existing-id",
    });
    expect(tx.workspace.create).not.toHaveBeenCalled();
    expect(tx.workspaceMember.createMany).toHaveBeenCalledTimes(1);
    expect(tx.workspaceMember.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.userPreferences.createMany).toHaveBeenCalledTimes(1);
  });

  it("tries MAX_ATTEMPTS (3) times on the personal index conflict, then throws", async () => {
    const errors = [1, 2, 3].map(() => uniqueViolation(PERSONAL_WORKSPACE_INDEX));
    const { db, $transaction } = fakeDb(errors);

    expect(MAX_ATTEMPTS).toBe(3);
    await expect(ensurePersonalWorkspace(USER_ID, db)).rejects.toBe(errors[2]);
    expect($transaction).toHaveBeenCalledTimes(3);
  });

  it("runs the complete transaction again after one personal index conflict", async () => {
    const { db, $transaction } = fakeDb([
      uniqueViolation(PERSONAL_WORKSPACE_INDEX),
      fakeTx("winner-id"),
    ]);

    await expect(ensurePersonalWorkspace(USER_ID, db)).resolves.toEqual({
      workspaceId: "winner-id",
    });
    expect($transaction).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a slug conflict (P2002 on Workspace_slug_key)", uniqueViolation("Workspace_slug_key")],
    ["an unknown user (P2003)", foreignKeyViolation()],
    [
      "a transaction timeout (P2028)",
      new Prisma.PrismaClientKnownRequestError("Transaction API error", {
        code: "P2028",
        clientVersion: "7.10.1",
      }),
    ],
    ["a generic error", new Error("connection lost")],
  ])("does not try again on %s", async (_label, error) => {
    const { db, $transaction } = fakeDb([error, fakeTx()]);

    await expect(ensurePersonalWorkspace(USER_ID, db)).rejects.toBe(error);
    expect($transaction).toHaveBeenCalledTimes(1);
  });
});

describe("bootstrapInAuthHook", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const REQUEST_ID = "01890000-0000-7000-8000-0000000000aa";

  it.each([
    ["a Prisma error", foreignKeyViolation(), "P2003"],
    ["a generic error", new TypeError(`secret details for ${EMAIL} ${USER_ID}`), "TypeError"],
    ["a non-Error value", `thrown ${EMAIL}`, "UnknownError"],
  ])("logs one fixed message with the code only for %s", async (_label, error, code) => {
    const logs = captureLogs();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const ensure = vi.fn(async () => {
      throw error;
    });

    // The real context: the /api/auth route sets the request ID but never the user ID.
    await runWithRequestContext({ requestId: REQUEST_ID }, async () => {
      await expect(bootstrapInAuthHook(USER_ID, ensure)).resolves.toBeUndefined();
    });

    expect(ensure).toHaveBeenCalledWith(USER_ID);
    expect(consoleError).not.toHaveBeenCalled();
    const lines = logs.lines();
    expect(lines).toHaveLength(1);
    const line = withoutTime(lines[0]!);
    // Inside an /api/auth request the line has the request ID only.
    expect(line).toEqual({
      level: "error",
      requestId: REQUEST_ID,
      event: "bootstrap_failed",
      code,
      msg: "Personal workspace bootstrap failed.",
    });
    expect(line).not.toHaveProperty("err");
    expect(line).not.toHaveProperty("stack");
    const logged = logs.text();
    expect(logged).not.toContain(EMAIL);
    expect(logged).not.toContain(USER_ID);
    if (error instanceof Error) {
      expect(logged).not.toContain(error.message);
    }
  });

  it("has no user ID outside a request", async () => {
    const logs = captureLogs();
    await bootstrapInAuthHook(USER_ID, async () => {
      throw new Error(`failed for ${USER_ID}`);
    });
    expect(logs.text()).not.toContain(USER_ID);
    expect(logs.lines()).toHaveLength(1);
  });

  it("does not log when the bootstrap succeeds", async () => {
    const logs = captureLogs();
    const ensure = vi.fn(async () => ({ workspaceId: "w" }));

    await expect(bootstrapInAuthHook(USER_ID, ensure)).resolves.toBeUndefined();
    expect(logs.lines()).toEqual([]);
  });
});
