import "server-only";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { uuidv7 } from "@/lib/uuidv7";
import type { ReportProject } from "./report-binding";
import type { ReportInput } from "./report-request";

export async function receiveReport(target: ReportProject, report: ReportInput) {
  const { workspaceId, projectId } = target;
  const { externalId, title, description } = report;
  return getDb().$transaction(
    async (transaction) => {
      const [project] = await transaction.$queryRaw<{ archivedAt: Date | null }[]>`
      SELECT "archivedAt" FROM "Project"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "id" = ${projectId}::uuid
      FOR SHARE
    `;
      if (!project) throw new ApiError("NOT_FOUND");
      if (project.archivedAt === null) {
        const inserted = await transaction.$executeRaw`
        INSERT INTO "ExternalReport" ("id", "workspaceId", "projectId", "externalId", "title", "description")
        VALUES (${uuidv7()}::uuid, ${workspaceId}::uuid, ${projectId}::uuid, ${externalId}, ${title}, ${description})
        ON CONFLICT ("workspaceId", "projectId", "externalId") DO NOTHING
      `;
        if (inserted === 1) return "accepted";
      }

      // At READ COMMITTED this statement sees the winner of a concurrent insert.
      const [existing] = await transaction.$queryRaw<
        { title: string; description: string | null }[]
      >`
      SELECT "title", "description" FROM "ExternalReport"
      WHERE "workspaceId" = ${workspaceId}::uuid AND "projectId" = ${projectId}::uuid
        AND "externalId" = ${externalId}
    `;
      if (existing?.title === title && existing.description === description) return "duplicate";
      throw new ApiError("CONFLICT");
    },
    { isolationLevel: "ReadCommitted" },
  );
}
