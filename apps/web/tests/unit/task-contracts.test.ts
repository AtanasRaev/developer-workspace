import {
  CreateTaskInput,
  ListTasksQuery,
  SetTeamTaskAssigneeInput,
  TaskIdParams,
  UpdateTaskInput,
} from "@devws/contracts";
import {
  TASK_DESCRIPTION_MAX_CODE_POINTS,
  TASK_TITLE_MAX_LENGTH,
  TaskDescription,
  TaskTitle,
} from "@devws/contracts/task-values";
import { describe, expect, it } from "vitest";

const id = "01890000-0000-7000-8000-0000000000a1";

describe("task contracts", () => {
  it("requires one assignee ID or an explicit null", () => {
    expect(SetTeamTaskAssigneeInput.parse({ userId: id })).toEqual({ userId: id });
    expect(SetTeamTaskAssigneeInput.parse({ userId: null })).toEqual({ userId: null });
    for (const body of [{}, { userId: "invalid" }, { userId: id, title: "Task" }]) {
      expect(SetTeamTaskAssigneeInput.safeParse(body).success).toBe(false);
    }
  });

  it("trims text and defaults priority and status while requiring an explicit type", () => {
    expect(
      CreateTaskInput.parse({
        title: " Track a bug ",
        description: " First line\n<em>Second line</em> ",
        type: "BUG",
        creationKey: id,
      }),
    ).toEqual({
      title: "Track a bug",
      description: "First line\n<em>Second line</em>",
      type: "BUG",
      creationKey: id,
      priority: "NORMAL",
      status: "TODO",
    });
    expect(CreateTaskInput.safeParse({ title: "No type", creationKey: id }).success).toBe(false);
  });

  it.each([
    { type: "STORY" },
    { priority: "URGENT" },
    { status: "CLOSED" },
    { workspaceId: id },
    { projectId: id },
  ])("rejects unsupported field values or unknown fields %o", (extra) => {
    expect(
      CreateTaskInput.safeParse({ creationKey: id, title: "Task", type: "BUG", ...extra }).success,
    ).toBe(false);
  });

  it("keeps an omitted description distinct from null and blank text", () => {
    expect(UpdateTaskInput.parse({ revision: 1, status: "DONE" })).not.toHaveProperty(
      "description",
    );
    expect(UpdateTaskInput.parse({ revision: 1, description: null }).description).toBeNull();
    expect(UpdateTaskInput.parse({ revision: 1, description: "  \r\n" }).description).toBe("");
    expect(UpdateTaskInput.safeParse({ revision: 1 }).success).toBe(false);
  });

  it.each(["x", "é", "😀", "\u0001"])("counts %j as one description code point", (character) => {
    const description = character.repeat(TASK_DESCRIPTION_MAX_CODE_POINTS);
    expect(TaskDescription.parse(description)).toBe(description);
    expect(TaskDescription.safeParse(description + character).success).toBe(false);
  });

  it("counts combining marks as code points and counts whitespace before trimming", () => {
    const description = "e\u0301".repeat(TASK_DESCRIPTION_MAX_CODE_POINTS / 2);
    expect(TaskDescription.parse(description)).toBe(description);
    expect(TaskDescription.safeParse(" " + description).success).toBe(false);
    const title = "😀".repeat(TASK_TITLE_MAX_LENGTH / 2);
    expect(TaskTitle.parse(title)).toBe(title);
    expect(TaskTitle.safeParse(title + " ").success).toBe(false);
    expect(TaskTitle.safeParse(" \r\n").success).toBe(false);
  });

  it.each(["\u0000", "\uD800", "\uDFFF"])("rejects %j in both title and description", (invalid) => {
    expect(TaskTitle.safeParse(`Before${invalid}after`).success).toBe(false);
    expect(TaskDescription.safeParse(`Before${invalid}after`).success).toBe(false);
  });

  it("uses the existing list bounds and validates all path UUIDs", () => {
    expect(ListTasksQuery.parse({})).toEqual({});
    expect(ListTasksQuery.parse({ limit: "100", cursor: "abc" })).toEqual({
      limit: 100,
      cursor: "abc",
    });
    expect(ListTasksQuery.safeParse({ limit: "101" }).success).toBe(false);
    expect(ListTasksQuery.safeParse({ cursor: "abc=" }).success).toBe(false);
    expect(TaskIdParams.parse({ id, projectId: id, taskId: id })).toEqual({
      id,
      projectId: id,
      taskId: id,
    });
    for (const field of ["id", "projectId", "taskId"]) {
      expect(
        TaskIdParams.safeParse({ id, projectId: id, taskId: id, [field]: "invalid" }).success,
      ).toBe(false);
    }
  });
});
