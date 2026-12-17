import "server-only";
import { Prisma } from "@/generated/prisma/client";

export function webTimerEvidence(workspaceId: string) {
  // Read at most one qualifying session per active project. Archived projects can have
  // any number of newer sessions.
  return Prisma.sql`
    SELECT project.id AS "projectId"
    FROM "Project" AS project
    JOIN LATERAL (
      SELECT "stoppedAt", id
      FROM "CompletedTimerSession"
      WHERE "workspaceId" = project."workspaceId" AND "projectId" = project.id
        AND "webStartedAndStopped"
      ORDER BY "stoppedAt" DESC, id DESC
      LIMIT 1
    ) AS session ON true
    WHERE project."workspaceId" = ${workspaceId}::uuid AND project."archivedAt" IS NULL
    ORDER BY session."stoppedAt" DESC, session.id DESC
    LIMIT 1
  `;
}

export function cliTimerEvidence(workspaceId: string) {
  // Keep the action literal so the partial index also works with a generic query plan.
  return Prisma.sql`
    SELECT EXISTS (
      SELECT 1 FROM "ProjectTimerRequest"
      WHERE "workspaceId" = ${workspaceId}::uuid AND action = 'start'
        AND "gitCheckoutState" IS NOT NULL
    ) AS started
  `;
}
