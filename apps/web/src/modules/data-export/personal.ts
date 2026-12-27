import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { exportSelect as fields } from "./fields";
import { measureRows, type ExportRows } from "./rows";
import { TIME_CSV_HEADER, timeCsvRow } from "./serialization";

export async function writePersonalRows(
  db: Prisma.TransactionClient,
  rows: ExportRows,
  userId: string,
) {
  const account = { userId };
  const personalWorkspace = { type: "PERSONAL", ownerId: userId } as const;
  const timeEntries: Prisma.TimeEntryWhereInput = {
    OR: [{ timerUserId: userId }, { timerUserId: null, project: { workspace: personalWorkspace } }],
  };

  await rows.json(
    "profile",
    (page) =>
      db.user.findMany({
        ...page,
        where: { id: userId },
        orderBy: { id: "asc" },
        select: fields.User,
      }),
    undefined,
    measureRows(
      db,
      Prisma.sql`
      SELECT octet_length(name) + octet_length(email) + coalesce(octet_length(image), 0) AS bytes
      FROM "User" WHERE id = ${userId}::uuid ORDER BY id
    `,
    ),
  );
  await rows.json(
    "preferences",
    (page) =>
      db.userPreferences.findMany({
        ...page,
        where: account,
        orderBy: { userId: "asc" },
        select: fields.UserPreferences,
      }),
    undefined,
    measureRows(
      db,
      Prisma.sql`
      SELECT octet_length(timezone) AS bytes
      FROM "UserPreferences" WHERE "userId" = ${userId}::uuid ORDER BY "userId"
    `,
    ),
  );
  await rows.json(
    "sessions",
    (page) =>
      db.session.findMany({
        ...page,
        where: account,
        orderBy: { id: "asc" },
        select: fields.Session,
      }),
    undefined,
    measureRows(
      db,
      Prisma.sql`
      SELECT (coalesce(octet_length("userAgent"), 0) + coalesce(octet_length("ipAddress"), 0)) AS bytes
      FROM "Session" WHERE "userId" = ${userId}::uuid ORDER BY id
    `,
    ),
  );
  await rows.json(
    "memberships",
    (page) =>
      db.workspaceMember.findMany({
        ...page,
        where: account,
        orderBy: { workspaceId: "asc" },
        select: {
          ...fields.WorkspaceMember,
          shareWorkStatus: true,
          shareWorkProject: true,
          shareOnlinePresence: true,
          workspace: { select: { name: true, type: true } },
        },
      }),
    undefined,
    measureRows(
      db,
      Prisma.sql`
      SELECT octet_length(w.name) AS bytes
      FROM "WorkspaceMember" m JOIN "Workspace" w ON w.id = m."workspaceId"
      WHERE m."userId" = ${userId}::uuid ORDER BY m."workspaceId"
    `,
    ),
  );
  // Keep the existing archive unchanged for accounts without saved connections.
  const connections = { connectedBy: userId };
  if (
    await db.projectGitHubRepository.findFirst({ where: connections, select: { projectId: true } })
  ) {
    await rows.json("githubConnections", (page) =>
      db.projectGitHubRepository.findMany({
        ...page,
        where: connections,
        orderBy: [{ workspaceId: "asc" }, { projectId: "asc" }],
        select: {
          workspaceId: true,
          projectId: true,
          connectedBy: true,
          githubUserId: true,
          githubLogin: true,
          repositoryRole: true,
          verifiedAt: true,
          sharingConfirmedBy: true,
          sharingConfirmedAt: true,
          sharingTextVersion: true,
        },
      }),
    );
  }
  await rows.json("timeEntries", (page) =>
    db.timeEntry.findMany({
      ...page,
      where: timeEntries,
      orderBy: { id: "asc" },
      select: fields.TimeEntry,
    }),
  );
  await rows.json("personalTimers", (page) =>
    db.projectTimer.findMany({
      ...page,
      where: { workspace: personalWorkspace },
      orderBy: { workspaceId: "asc" },
      select: fields.ProjectTimer,
    }),
  );
  await rows.json("personalTimerSegments", (page) =>
    db.projectTimerSegment.findMany({
      ...page,
      where: { timer: { workspace: personalWorkspace } },
      orderBy: [{ workspaceId: "asc" }, { startsAt: "asc" }],
      select: fields.ProjectTimerSegment,
    }),
  );
  await rows.json("teamTimers", (page) =>
    db.teamProjectTimer.findMany({
      ...page,
      where: account,
      orderBy: { workspaceId: "asc" },
      select: fields.TeamProjectTimer,
    }),
  );
  await rows.json("teamTimerSegments", (page) =>
    db.teamProjectTimerSegment.findMany({
      ...page,
      where: account,
      orderBy: [{ workspaceId: "asc" }, { startsAt: "asc" }],
      select: fields.TeamProjectTimerSegment,
    }),
  );
  await rows.json("completedTimerSessions", (page) =>
    db.completedTimerSession.findMany({
      ...page,
      where: {
        OR: [
          { startRequest: { timerUserId: userId } },
          { startRequest: { timerUserId: null }, project: { workspace: personalWorkspace } },
        ],
      },
      orderBy: { id: "asc" },
      select: fields.CompletedTimerSession,
    }),
  );
  await rows.json(
    "assignedTasks",
    (page) =>
      db.task.findMany({
        ...page,
        where: { assignment: account },
        orderBy: { id: "asc" },
        select: fields.Task,
      }),
    undefined,
    measureRows(
      db,
      Prisma.sql`
      SELECT octet_length(t.title) + coalesce(octet_length(t.description), 0) AS bytes
      FROM "Task" t JOIN "TeamTaskAssignment" a
        ON (a."workspaceId", a."projectId", a."taskId") = (t."workspaceId", t."projectId", t.id)
      WHERE a."userId" = ${userId}::uuid ORDER BY t.id
    `,
    ),
  );
  await rows.json("cliTokens", (page) =>
    db.projectTerminalToken.findMany({
      ...page,
      where: account,
      orderBy: { id: "asc" },
      select: fields.ProjectTerminalToken,
    }),
  );
  await rows.json(
    "herdrDevices",
    (page) =>
      db.herdrDevice.findMany({
        ...page,
        where: account,
        orderBy: { id: "asc" },
        select: {
          ...fields.HerdrDevice,
          agentSessions: {
            select: fields.HerdrAgentSession,
            orderBy: { agentSessionId: "asc" },
            where: { device: { member: { role: "OWNER", workspace: personalWorkspace } } },
          },
        },
      }),
    ({ agentSessions, ...device }) =>
      agentSessions.length ? { ...device, agentSessions } : device,
    // At least 200 bytes per serialized session. Reject an oversized device before loading it.
    measureRows(
      db,
      Prisma.sql`
      SELECT (SELECT count(*)::int * 200 FROM "HerdrAgentSession" s
              JOIN "Workspace" w ON w.id = s."workspaceId" AND w.type = 'PERSONAL'
              JOIN "WorkspaceMember" m ON m."workspaceId" = w.id AND m."userId" = w."ownerId"
              WHERE s."workspaceId" = d."workspaceId" AND s."deviceId" = d.id
                AND w."ownerId" = d."userId" AND m.role = 'OWNER') AS bytes
      FROM "HerdrDevice" d WHERE d."userId" = ${userId}::uuid ORDER BY d.id
    `,
    ),
  );
  await rows.json(
    "feedback",
    (page) =>
      db.feedback.findMany({
        ...page,
        where: account,
        orderBy: { id: "asc" },
        select: fields.Feedback,
      }),
    undefined,
    measureRows(
      db,
      Prisma.sql`
      SELECT octet_length(message) + coalesce(octet_length("pagePath"), 0)
        + coalesce(octet_length("appVersion"), 0) AS bytes
      FROM "Feedback" WHERE "userId" = ${userId}::uuid ORDER BY id
    `,
    ),
  );
  await rows.csv(
    "timeEntries",
    TIME_CSV_HEADER,
    (page) =>
      db.timeEntry.findMany({
        ...page,
        where: timeEntries,
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          projectId: true,
          startsAt: true,
          endsAt: true,
          billable: true,
          project: {
            select: {
              name: true,
              workspace: {
                select: { members: { where: account, select: { userId: true }, take: 1 } },
              },
            },
          },
        },
      }),
    (entry) =>
      timeCsvRow(
        entry,
        entry.project.workspace.members.length ? entry.project.name : entry.projectId,
      ),
  );
}
