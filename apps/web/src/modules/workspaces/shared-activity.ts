import "server-only";
import { projectObject } from "@/modules/projects/display";
import { Prisma } from "@/generated/prisma/client";

// All three reads use the current WorkspaceMember row as "member".
export const sharedOnline = Prisma.sql`
  member."shareOnlinePresence" AND member."onlineUntil" > statement_timestamp()
`;

// An inner join lists only shared timers. A left join keeps every directory entry.
export const sharedWork = Prisma.sql`
  SELECT CASE WHEN timer."runningSince" IS NULL THEN 'Paused' ELSE 'Working' END AS state,
    CASE WHEN member."shareWorkProject"
      THEN ${projectObject(Prisma.sql`project`)}
    END AS project
  FROM "TeamProjectTimer" timer
  JOIN "Project" project ON project."workspaceId" = timer."workspaceId"
    AND project.id = timer."projectId" AND project."archivedAt" IS NULL
  WHERE member."shareWorkStatus" AND timer."workspaceId" = member."workspaceId"
    AND timer."userId" = member."userId"
`;
