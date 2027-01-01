import "../setup/page-account";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { MAX_TASK_REVISION } from "@devws/contracts/task-values";
import {
  canCreate,
  permissions,
  recoveryMessage,
  repeatMessage,
  writeTask,
} from "@/components/app/task-directory/change";
import type { Task } from "@/components/app/task-directory/query";

const userId = randomUUID();
const other = { userId: randomUUID(), name: "Lin" };
const task: Task = {
  id: randomUUID(),
  revision: 2,
  title: "Prepare survey",
  type: "FEATURE",
  priority: "NORMAL",
  status: "TODO",
  workspace: { id: randomUUID(), name: "Studio", type: "TEAM" },
  project: { id: randomUUID(), name: "Field notes", archived: false, icon: null, color: null },
  archivedAt: null,
  assignee: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  pullRequests: { count: 0, items: [] },
};
const move = { kind: "move", task, status: "DONE" } as const;
afterEach(() => vi.unstubAllGlobals());

it.each(["VIEWER", "ADMIN", undefined] as const)("does not offer writes for role %s", (role) => {
  if (role) expect(canCreate(role, true)).toBe(false);
  expect(permissions({ ...task, assignee: { userId, name: "Lee" } }, role, userId)).toEqual({});
});
it("restricts active changes to each role and the current assignee", () => {
  expect(permissions(task, "MEMBER", userId)).toEqual({
    archive: false,
    move: false,
    take: true,
    release: false,
    assign: false,
  });
  expect(permissions({ ...task, assignee: other }, "MEMBER", userId)).toEqual({
    archive: false,
    move: false,
    take: false,
    release: false,
    assign: false,
  });
  expect(permissions({ ...task, assignee: other }, "OWNER", userId)).toEqual({
    archive: true,
    move: true,
    take: false,
    release: false,
    assign: true,
  });
  expect(permissions({ ...task, revision: MAX_TASK_REVISION }, "OWNER", userId).move).toBe(false);
  const archived = { ...task, archivedAt: task.createdAt };
  expect(permissions(archived, "OWNER", userId)).toEqual({ archive: true });
  expect(permissions(archived, "MEMBER", userId)).toEqual({ archive: false });
  expect(permissions({ ...archived, revision: MAX_TASK_REVISION }, "OWNER", userId)).toEqual({
    archive: false,
  });
  expect(
    permissions({ ...archived, project: { ...task.project, archived: true } }, "OWNER", userId),
  ).toEqual({});
  expect(
    permissions({ ...task, project: { ...task.project, archived: true } }, "OWNER", userId),
  ).toEqual({});
  const personal = { ...task, workspace: { ...task.workspace, type: "PERSONAL" as const } };
  expect(permissions(personal, "OWNER", userId)).toEqual({
    archive: true,
    move: true,
    take: false,
    release: false,
    assign: false,
  });
  expect(permissions(personal, "MEMBER", userId)).toEqual({});
});

it("uses the saved status and assignee, not the submitted values", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: { ...task, status: "IN_PROGRESS", revision: 3 } }))
    .mockResolvedValueOnce(Response.json({ data: { assignee: other } }));
  vi.stubGlobal("fetch", fetch);
  expect(await writeTask(move)).toMatchObject({
    kind: "confirmed",
    message: "Moved to In progress.",
  });
  expect(await writeTask({ kind: "take", task, userId })).toMatchObject({
    kind: "confirmed",
    message: "Assigned to Lin.",
  });
  expect(fetch.mock.calls[0]?.[0]).toMatch(/\/status$/);
  expect(fetch.mock.calls[1]?.[0]).toMatch(/\/assignee$/);
});

it.each([
  [401, "expired"],
  [403, "refused"],
  [404, "denied"],
  [429, "refused"],
  [500, "unknown"],
] as const)("handles %i without retry", async (status, kind) => {
  const fetch = vi.fn(async () =>
    Response.json(
      { error: { code: status === 403 ? "FORBIDDEN" : "WORKSPACE_NOT_FOUND" } },
      { status },
    ),
  );
  vi.stubGlobal("fetch", fetch);
  expect((await writeTask(move)).kind).toBe(kind);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("does not confirm malformed results or changes to a different task", async () => {
  for (const data of [
    { ...task, id: randomUUID() },
    { ...task, status: "unknown" },
    { ...task, revision: -1 },
    { ...task, revision: MAX_TASK_REVISION + 1 },
    { ...task, revision: 1.5 },
  ]) {
    vi.stubGlobal("fetch", async () => Response.json({ data }));
    expect((await writeTask(move)).kind).toBe("unknown");
  }
  vi.stubGlobal("fetch", async () => Response.json({ data: {} }));
  expect((await writeTask({ kind: "release", task, userId: null })).kind).toBe("unknown");
});

it("checks an archive conflict within the original deadline and preserves a refusal if that check fails", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ data: { archivedAt: task.createdAt } }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockRejectedValueOnce(new Error());
  vi.stubGlobal("fetch", fetch);
  expect(await writeTask(move)).toEqual({ kind: "refused", message: "This project is archived." });
  expect(fetch.mock.calls[0]?.[1].signal).toBeInstanceOf(AbortSignal);
  expect(fetch.mock.calls[1]?.[1].signal).toBe(fetch.mock.calls[0]?.[1].signal);
  expect(await writeTask(move)).toMatchObject({
    kind: "refused",
    message: "The server reported a conflict.",
  });
});

it("does not suggest a departure when a conflict check finds the member", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ data: { archivedAt: null } }))
      .mockResolvedValueOnce(Response.json({ data: task }))
      .mockResolvedValueOnce(Response.json({ data: [{ userId }] })),
  );
  expect(await writeTask({ kind: "assign", task, userId })).toEqual({
    kind: "refused",
    message: "The server reported a conflict.",
  });
});

it("reports a possible departure if the Owner cannot check all member pages", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ data: { archivedAt: null } }))
    .mockResolvedValueOnce(Response.json({ data: task }))
    .mockResolvedValueOnce(Response.json({ data: [], pagination: { nextCursor: "next" } }))
    .mockRejectedValueOnce(new Error());
  vi.stubGlobal("fetch", fetch);
  expect(await writeTask({ kind: "assign", task, userId })).toMatchObject({
    kind: "refused",
    message: expect.stringContaining("may no longer be a member of the Team"),
  });
  expect(fetch.mock.calls[4]?.[0]).toContain("cursor=next");
  expect(fetch.mock.calls[4]?.[1].signal).toBe(fetch.mock.calls[0]?.[1].signal);
});

it("keeps the first result uncertain for every unconfirmed repeat", () => {
  const warning = "The first request may already have created the task. ";
  expect(repeatMessage({ kind: "expired" })).toBe(warning + "You are signed out.");
  expect(repeatMessage({ kind: "denied" })).toBe(warning + "Your workspace access changed.");
  expect(repeatMessage({ kind: "unknown", message: "Try again." })).toBe(
    warning + "We could not confirm the repeat request.",
  );
  for (const message of ["This project is archived.", "Request limit reached. Try again later."]) {
    expect(repeatMessage({ kind: "refused", message })).toBe(warning + message);
  }
  expect(repeatMessage({ kind: "confirmed", message: "Task created.", id: task.id })).toBe(
    "Task created.",
  );
});

it("sends a separate archive patch and confirms only the new state and revision of the same task", async () => {
  for (const archive of [true, false]) {
    const current = { ...task, archivedAt: archive ? null : task.createdAt };
    const saved = {
      ...task,
      revision: task.revision + 1,
      archivedAt: archive ? task.createdAt : null,
    };
    const write = { kind: "archive", task: current } as const;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data: saved }));
    vi.stubGlobal("fetch", fetch);
    const result = await writeTask(write);
    expect(result).toEqual({
      kind: "confirmed",
      id: task.id,
      message: archive ? "Archived. Find this task in Archived." : "Restored.",
    });
    expect(recoveryMessage(write.kind, result)).toBe(
      archive ? "Archived. Find this task in Archived." : "Restored.",
    );
    expect(fetch).toHaveBeenCalledWith(
      `/api/v1/workspaces/${task.workspace.id}/projects/${task.project.id}/tasks/${task.id}`,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ revision: task.revision, archive }),
      }),
    );
    for (const data of [
      { ...saved, id: randomUUID() },
      { ...saved, revision: task.revision },
      { ...saved, archivedAt: current.archivedAt },
      { ...saved, archivedAt: "invalid" },
      { ...saved, archivedAt: undefined },
    ]) {
      fetch.mockResolvedValueOnce(Response.json({ data }));
      expect((await writeTask(write)).kind).toBe("unknown");
    }
  }
});
