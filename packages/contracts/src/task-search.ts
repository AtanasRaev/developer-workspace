import { ProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { ProjectId, ProjectName } from "./project-values";
import { TaskPriority, TaskStatus, TaskType } from "./task-values";
import { TaskAssignee, TaskItem } from "./tasks";
import { WorkspaceListItem } from "./v1";
import { SearchWorkHistoryInput } from "./work-history";

export const SearchTasksInput = z
  .strictObject({
    workspaceId: z.uuid().optional(),
    projectId: ProjectId.optional(),
    assignee: z.union([z.enum(["me", "none"]), z.uuid()]).optional(),
    status: z.array(TaskStatus).min(1).optional(),
    type: z.array(TaskType).min(1).optional(),
    priority: z.array(TaskPriority).min(1).optional(),
    archived: z.enum(["exclude", "only", "include"]).default("exclude"),
    text: SearchWorkHistoryInput.shape.q
      .unwrap()
      .regex(/^[^\uD800-\uDFFF]*$/u)
      .optional(),
    sort: z.enum(["updated", "created", "priority", "status"]).default("updated"),
    limit: z.int().min(1).max(50).default(50),
    cursor: SearchWorkHistoryInput.shape.cursor,
  })
  .refine(
    ({ assignee, workspaceId }) =>
      !assignee || assignee === "me" || assignee === "none" || !!workspaceId,
  );
export type SearchTasksInput = z.infer<typeof SearchTasksInput>;

const TaskSearchItem = TaskItem.omit({ description: true }).extend({
  archivedAt: z.iso.datetime().nullable(),
  project: z.object({
    id: ProjectId,
    name: ProjectName,
    ...ProjectDisplay.shape,
    archived: z.boolean(),
  }),
  workspace: WorkspaceListItem.pick({ id: true, name: true, type: true }),
  assignee: TaskAssignee.nullable(),
  pullRequests: z.object({
    count: z.int().nonnegative(),
    items: z
      .array(
        z.object({
          number: z.union([z.int().positive(), z.string().regex(/^[1-9][0-9]+$/)]),
          state: z.null().describe("Saved task links do not contain a pull request state."),
          url: z.string(),
        }),
      )
      .max(3),
  }),
});

export const TaskSearch = z.object({
  items: z.array(TaskSearchItem).max(50),
  nextCursor: z.string().nullable(),
  countsByStatus: z.record(TaskStatus, z.int().nonnegative()).optional(),
});
export type TaskSearch = z.infer<typeof TaskSearch>;
