import type { CreateTaskInput, TaskItem } from "@devws/contracts";
import { TASK_WRITE_MAX_BODY_BYTES } from "@devws/contracts/task-values";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as postTask } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/route";
import { PATCH as patchTask } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/route";
import { POST as postProject } from "@/app/api/v1/workspaces/[id]/projects/route";
import type { Principal } from "@/modules/workspaces/authorization";
import { createProject } from "@/modules/projects";
import { createTask, updateTask } from "@/modules/tasks";
import { apiRequest } from "../setup/api-request";

const origin = "http://localhost:3000";
const id = "01890000-0000-7000-8000-0000000000a1";
const projectId = "01890000-0000-7000-8000-0000000000a2";
const taskId = "01890000-0000-7000-8000-0000000000a3";
const creationKey = "01890000-0000-7000-8000-0000000000a4";
const projectPath = `/workspaces/${id}/projects`;
const tasksPath = `${projectPath}/${projectId}/tasks`;
const headers = { origin, "content-type": "application/json" };

vi.mock("@/lib/env/server", () => ({ getAuthEnv: () => ({ BETTER_AUTH_URL: origin }) }));
vi.mock("@/modules/workspaces/authorization", () => ({
  requireAuth: async (): Promise<Principal> => ({
    userId: id,
    authMethod: "session",
    sessionId: id,
  }),
}));
vi.mock("@/modules/tasks", () => ({
  createTask: vi.fn(),
  updateTask: vi.fn(),
  listTasks: vi.fn(),
  getTask: vi.fn(),
}));
vi.mock("@/modules/projects", () => ({ createProject: vi.fn(), listProjects: vi.fn() }));

const title = "😀".repeat(100);
const description = "😀".repeat(4000);
const task: TaskItem = {
  id: taskId,
  title,
  description,
  type: "BUG",
  status: "IN_PROGRESS",
  priority: "HIGH",
  revision: 0,
  createdAt: "2026-12-02T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
};

function escapedJson(object: Record<string, string | number>): string {
  function escape(value: string) {
    const codeUnits = value
      .split("")
      .map((char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
    return `"${codeUnits.join("")}"`;
  }
  return `{${Object.entries(object)
    .map(([key, value]) => `${escape(key)}:${typeof value === "string" ? escape(value) : value}`)
    .join(",")}}`;
}

function taskBody(fields: Record<string, string | number>) {
  return escapedJson({
    title,
    description,
    type: task.type,
    priority: task.priority,
    status: task.status,
    ...fields,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(createTask).mockResolvedValue(task);
  vi.mocked(updateTask).mockResolvedValue({ ...task, revision: 1 });
  vi.mocked(createProject).mockResolvedValue({
    id: projectId,
    name: "Synthetic Project",
    archivedAt: null,
    revision: 0,
  });
});

describe("task write body limits", () => {
  it("accepts escapes in a maximum-length title, description, and all other create fields", async () => {
    const res = await apiRequest(postTask, tasksPath, {
      method: "POST",
      headers,
      params: { id, projectId },
      body: taskBody({ creationKey }),
    });
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual(task);
    const input: CreateTaskInput = {
      title,
      description,
      type: "BUG",
      priority: "HIGH",
      status: "IN_PROGRESS",
      creationKey,
    };
    expect(createTask).toHaveBeenCalledWith(
      expect.objectContaining({ userId: id }),
      id,
      projectId,
      input,
    );
  });

  it("accepts a fully escaped task edit at the byte limit and rejects one extra byte", async () => {
    const json = taskBody({ revision: 0 });
    const body = json.padEnd(TASK_WRITE_MAX_BODY_BYTES, " ");
    expect(Buffer.byteLength(body)).toBe(TASK_WRITE_MAX_BODY_BYTES);
    for (const [candidate, expected] of [
      [body, 200],
      [body + " ", 400],
    ] as const) {
      const res = await apiRequest(patchTask, `${tasksPath}/${taskId}`, {
        method: "PATCH",
        headers,
        params: { id, projectId, taskId },
        body: candidate,
      });
      expect(res.status).toBe(expected);
      if (expected === 400) {
        expect((await res.json()).error).toMatchObject({
          code: "VALIDATION_ERROR",
          details: [{ path: [], code: "body_too_large" }],
        });
      }
    }
    expect(updateTask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ userId: id }),
      id,
      projectId,
      taskId,
      expect.objectContaining({ title, description, revision: 0 }),
    );
  });

  it("validates unescaped input by UTF-8 bytes and rejects malformed UTF-8", async () => {
    const json = JSON.stringify({ creationKey, title, type: "BUG", description });
    const missingBytes = TASK_WRITE_MAX_BODY_BYTES - Buffer.byteLength(json);
    const padding = " ".repeat(missingBytes);
    const valid = await apiRequest(postTask, tasksPath, {
      method: "POST",
      headers,
      params: { id, projectId },
      body: padding + json,
    });
    expect(valid.status).toBe(201);
    const overLimit = await apiRequest(postTask, tasksPath, {
      method: "POST",
      headers,
      params: { id, projectId },
      body: padding + " " + json,
    });
    expect(overLimit.status).toBe(400);
    expect((await overLimit.json()).error.details).toEqual([{ path: [], code: "body_too_large" }]);
    const malformed = await apiRequest(postTask, tasksPath, {
      method: "POST",
      headers,
      params: { id, projectId },
      body: new Uint8Array([0x22, 0xff, 0x22]),
    });
    expect(malformed.status).toBe(400);
    expect((await malformed.json()).error.details).toEqual([{ path: [], code: "invalid_json" }]);
    expect(createTask).toHaveBeenCalledTimes(1);
  });

  it("keeps Project writes limited to 4096 bytes", async () => {
    const body = JSON.stringify({ name: "Synthetic Project", creationKey }).padEnd(4096, " ");
    const accepted = await apiRequest(postProject, projectPath, {
      method: "POST",
      headers,
      params: { id },
      body,
    });
    expect(accepted.status).toBe(201);
    const rejected = await apiRequest(postProject, projectPath, {
      method: "POST",
      headers,
      params: { id },
      body: body + " ",
    });
    expect(rejected.status).toBe(400);
    expect((await rejected.json()).error.details).toEqual([{ path: [], code: "body_too_large" }]);
    expect(createProject).toHaveBeenCalledTimes(1);
  });
});
