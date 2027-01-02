import "server-only";
import { projectObject } from "@/modules/projects/display";
import { Prisma } from "@/generated/prisma/client";

// h supplies the session identity. Durable links use the first stream.
// A task and a direct link to its project give one project.
export function historyLinks(output: "api" | "export" = "api", projectId?: string) {
  const project =
    output === "export"
      ? Prisma.sql`jsonb_build_object('id',pr.id,'name',pr.name,'archived',pr."archivedAt" IS NOT NULL)`
      : projectObject(Prisma.sql`pr`, true);
  return Prisma.sql`
  LEFT JOIN "HerdrAgentSession" s ON h."streamId" IS NULL AND s."workspaceId"=d."workspaceId"
    AND s."deviceId"=d.id AND s."agentSessionId"=h."agentSessionId"
  LEFT JOIN "HerdrAgentProfile" p ON p."workspaceId"=s."workspaceId"
    AND p."userId"=d."userId" AND p.id=s."profileId"
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(${project}
      ORDER BY pr.id) AS projects
    FROM (
      SELECT DISTINCT l."projectId" FROM "HerdrAssociation" l
      WHERE l."workspaceId"=d."workspaceId" AND l."userId"=d."userId" AND l."deviceId"=d.id
        ${projectId ? Prisma.sql`AND l."projectId"=${projectId}::uuid` : Prisma.empty}
        AND l."agentSessionId"=h."agentSessionId" AND l."streamId"=coalesce(s."firstStreamId",h."streamId")
    ) links JOIN "Project" pr ON pr."workspaceId"=d."workspaceId" AND pr.id=links."projectId"
  ) linked ON true
`;
}
