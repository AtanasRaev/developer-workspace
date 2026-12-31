import "server-only";
import { DEFAULT_PAGE_LIMIT } from "@devws/contracts";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { getDb } from "@/lib/db";
import { getProjectDetail } from "@/modules/projects";
import type { SessionPrincipal } from "@/modules/workspaces/authorization";

interface ReceivedReport {
  id: string;
  title: string;
  externalId: string;
  status: "Pending" | "Processing" | "Processed" | "Failed";
  taskId: string | null;
  hasTaskNotification: boolean;
}

export async function listReceivedReports(
  principal: SessionPrincipal,
  workspaceId: string,
  projectId: string,
  cursor: string | undefined,
) {
  return getDb().$transaction(
    async (db) => {
      const { project, workspace } = await getProjectDetail(principal, workspaceId, projectId, db);
      const before = cursor === undefined ? null : decodeCursor(cursor);
      const rows = await db.$queryRaw<ReceivedReport[]>`
        SELECT r."id", r."title", r."externalId", r."status", r."taskId",
          (r."taskId" IS NOT NULL AND n."reportId" IS NOT NULL) AS "hasTaskNotification"
        FROM "ReceivedReport" r
        LEFT JOIN "ReportNotification" n
          ON ${workspace.isOwner} AND n."recipientUserId" = ${principal.userId}::uuid
          AND n."workspaceId" = r."workspaceId" AND n."reportId" = r."id"
          AND n."type" = 'report_task_created'
        WHERE r."workspaceId" = ${workspace.workspaceId}::uuid AND r."projectId" = ${project.id}::uuid
          AND (${before}::uuid IS NULL OR r."id" < ${before}::uuid)
        ORDER BY r."id" DESC
        LIMIT ${DEFAULT_PAGE_LIMIT + 1}
      `;
      const items = rows.slice(0, DEFAULT_PAGE_LIMIT);
      const last = items.at(-1);
      const nextCursor = last && rows.length > DEFAULT_PAGE_LIMIT ? encodeCursor(last.id) : null;
      return { project, workspace, items, nextCursor };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
