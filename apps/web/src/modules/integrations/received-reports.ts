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
        SELECT "id", "title", "externalId", "status", "taskId"
        FROM "ReceivedReport"
        WHERE "workspaceId" = ${workspace.workspaceId}::uuid AND "projectId" = ${project.id}::uuid
          AND (${before}::uuid IS NULL OR "id" < ${before}::uuid)
        ORDER BY "id" DESC
        LIMIT ${DEFAULT_PAGE_LIMIT + 1}
      `;
      const items = rows.slice(0, DEFAULT_PAGE_LIMIT);
      const last = items.at(-1);
      const nextCursor = last && rows.length > DEFAULT_PAGE_LIMIT ? encodeCursor(last.id) : null;
      return { project, items, nextCursor };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
