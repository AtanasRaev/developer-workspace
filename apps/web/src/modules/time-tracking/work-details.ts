import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";

type Details = { taskId: string | null; description: string | null };

// Call after locking the workspace and project and checking the Personal Owner or Team membership.
// These users can read every task in the project, including completed tasks.
export async function workDetails(
  db: Prisma.TransactionClient,
  { workspaceId, projectId }: { workspaceId: string; projectId: string },
  input: Partial<Details>,
  current: Details = { taskId: null, description: null },
): Promise<Details> {
  const taskId =
    input.taskId === undefined ? current.taskId : (input.taskId?.toLowerCase() ?? null);
  if (taskId && taskId !== current.taskId) {
    const [task] = await db.$queryRaw<{ archived: boolean }[]>`
      SELECT "archivedAt" IS NOT NULL AS archived FROM "Task"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "projectId" = ${projectId}::uuid
        AND id = ${taskId}::uuid FOR SHARE
    `;
    if (!task) throw new ApiError("NOT_FOUND");
    if (task.archived)
      throw new ApiError("CONFLICT", { details: [{ path: [], code: "task_archived" }] });
  }
  return {
    taskId,
    description: input.description === undefined ? current.description : input.description,
  };
}

export const sessionFields = {
  revision: true,
  description: true,
  task: { select: { id: true, title: true, archivedAt: true } },
} as const;

export function sessionDetails({
  revision,
  description,
  task,
}: Prisma.CompletedTimerSessionGetPayload<{ select: typeof sessionFields }>) {
  return {
    revision,
    description,
    task: task && { id: task.id, title: task.title, archived: task.archivedAt !== null },
  };
}
