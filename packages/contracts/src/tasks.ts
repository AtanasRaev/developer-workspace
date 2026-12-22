import { z } from "zod";
import { ProjectIdParams } from "./projects";
import {
  TaskDescription,
  TaskId,
  TaskPriority,
  TaskRevision,
  TaskStatus,
  TaskTitle,
  TaskType,
} from "./task-values";
import { ListWorkspacesQuery } from "./v1";

export const TaskIdParams = ProjectIdParams.extend({ taskId: TaskId });

export const ListTasksQuery = ListWorkspacesQuery;
export type ListTasksQuery = z.infer<typeof ListTasksQuery>;

export const TaskAssignee = z.object({ userId: z.uuid(), name: z.string() });
export type TaskAssignee = z.infer<typeof TaskAssignee>;
export const CompletedTaskAssignees = z.array(TaskAssignee);

export const TaskListItem = z.object({
  id: TaskId,
  title: z.string(),
  type: TaskType,
  priority: TaskPriority,
  status: TaskStatus,
  archivedAt: z.iso.datetime().nullable().optional(),
  assignee: TaskAssignee.nullable().optional(),
  completedAssignees: CompletedTaskAssignees.optional(),
});
export type TaskListItem = z.infer<typeof TaskListItem>;

export const TaskItem = TaskListItem.extend({
  description: z.string().nullable(),
  revision: TaskRevision,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type TaskItem = z.infer<typeof TaskItem>;

export const CreateTaskInput = z
  .strictObject({
    creationKey: z.uuid(),
    title: TaskTitle,
    description: TaskDescription.nullable().optional(),
    type: TaskType,
    priority: TaskPriority.default("NORMAL"),
    status: TaskStatus.default("TODO"),
  })
  .describe("A workspace Owner or Team Member can create a task. New Team tasks have no assignee.");
export type CreateTaskInput = z.infer<typeof CreateTaskInput>;

export const UpdateTaskInput = z
  .strictObject({
    revision: TaskRevision,
    archive: z.boolean().optional(),
    title: TaskTitle.optional(),
    description: TaskDescription.nullable().optional(),
    type: TaskType.optional(),
    priority: TaskPriority.optional(),
    status: TaskStatus.optional(),
  })
  .refine(({ archive, title, description, type, priority, status }) => {
    const hasEdit = [title, description, type, priority, status].some(
      (value) => value !== undefined,
    );
    return archive === undefined ? hasEdit : !hasEdit;
  })
  .meta({
    minProperties: 2,
    description:
      "Only the workspace Owner can edit fields. Send the revision and the changes. For a Team task, send the revision and archive alone to archive or restore it.",
  });
export type UpdateTaskInput = z.infer<typeof UpdateTaskInput>;

export const SetTeamTaskAssigneeInput = z
  .strictObject({ userId: z.uuid().nullable() })
  .describe(
    "The Team Owner can select any current member or send null to clear the assignment. A Member can send their own user ID to claim an unassigned task or null to release their task.",
  );
export type SetTeamTaskAssigneeInput = z.infer<typeof SetTeamTaskAssigneeInput>;

export const TeamTaskAssignmentResult = z.object({ assignee: TaskAssignee.nullable() });

export const UpdateTeamTaskStatusInput = z.strictObject({
  revision: TaskRevision,
  status: TaskStatus,
});
export type UpdateTeamTaskStatusInput = z.infer<typeof UpdateTeamTaskStatusInput>;
