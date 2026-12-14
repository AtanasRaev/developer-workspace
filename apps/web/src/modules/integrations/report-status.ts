import "server-only";
import type { TaskStatus } from "@devws/contracts/task-values";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";
import type { ReportProject } from "./report-binding";
import type { ReportStatusInput } from "./report-request";

interface ReportTaskStatus {
  processingStatus: "Pending" | "Processing" | "Processed" | "Failed";
  status: TaskStatus | null;
  revision: number | null;
}

export async function syncReportStatus(
  target: ReportProject,
  ownerId: string,
  { externalId, known }: ReportStatusInput,
) {
  return getDb().$transaction(
    async (db) => {
      const { workspaceId } = await requireWorkspaceOwner(
        db,
        { userId: ownerId },
        target.workspaceId,
      );
      const [report] = await db.$queryRaw<ReportTaskStatus[]>`
        SELECT report.status AS "processingStatus", task.status, task.revision
        FROM "ReceivedReport" report
        LEFT JOIN "Task" task ON task."workspaceId" = report."workspaceId"
          AND task."projectId" = report."projectId" AND task.id = report."taskId"
        WHERE report."workspaceId" = ${workspaceId}::uuid
          AND report."projectId" = ${target.projectId}::uuid
          AND report."externalId" = ${externalId}
      `;
      if (!report) throw new ApiError("NOT_FOUND");

      const { processingStatus, status, revision } = report;
      if (status === null || revision === null) {
        if (known || processingStatus === "Processed") throw new ApiError("CONFLICT");
        return { outcome: "waiting", processingStatus } as const;
      }
      if (
        known &&
        (known.revision > revision || (known.revision === revision && known.status !== status))
      ) {
        throw new ApiError("CONFLICT");
      }
      return { outcome: known?.revision === revision ? "current" : "update", status, revision };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
