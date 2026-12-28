import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { historyLinks } from "@/modules/herdr/history-links";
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
  const workspace = {
    select: { ownerId: true, members: { where: account, select: { role: true }, take: 1 } },
  } as const;
  function canBill(row: { ownerId: string; members: { role: string }[] }) {
    return row.ownerId === userId && row.members[0]?.role === "OWNER";
  }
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
          shareLastActive: true,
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
  await rows.json(
    "timeEntries",
    (page) =>
      db.timeEntry.findMany({
        ...page,
        where: timeEntries,
        orderBy: { id: "asc" },
        select: { ...fields.TimeEntry, project: { select: { workspace } } },
      }),
    ({ project, billable, taskId, description, ...entry }) =>
      canBill(project.workspace) ? { ...entry, billable, taskId, description } : entry,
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
  const days = Prisma.sql`
    FROM "HerdrHistoryDay" day
    JOIN "HerdrDevice" d ON d.id=day."deviceId" AND d."workspaceId"=day."workspaceId"
    JOIN "Workspace" w ON w.id=d."workspaceId" AND w.type='PERSONAL' AND w."ownerId"=d."userId"
    JOIN "WorkspaceMember" m ON m."workspaceId"=w.id AND m."userId"=d."userId" AND m.role='OWNER'
  `;
  const dayFields = Prisma.sql`
    day."workspaceId", day."deviceId", d.name AS "deviceName", day.date::text, day."timeZone",
    day."startAt", day."endAt"
  `;
  await rows.json(
    "herdrHistoryDays",
    ({ take, skip }) => db.$queryRaw<unknown[]>`
    SELECT ${dayFields}, day.complete, day."savedAt" ${days}
    WHERE d."userId"=${userId}::uuid ORDER BY d.id,day."startAt" LIMIT ${take} OFFSET ${skip}
  `,
  );
  const sessions = Prisma.sql`
    ${days}
    JOIN "HerdrHistorySession" h ON h."workspaceId"=day."workspaceId" AND h."deviceId"=d.id
      AND h."startAt"=day."startAt"
    ${historyLinks("export")}
    WHERE d."userId"=${userId}::uuid ORDER BY d.id,day."startAt",h.id
  `;
  await rows.json(
    "herdrHistorySessions",
    ({ take, skip }) => db.$queryRaw<unknown[]>`
    SELECT ${dayFields}, h."agentSessionId", h."streamId", h."agentType", h.part,
      h."firstAt", h."lastAt", h.working AS "workingMs", h.blocked AS "waitingMs",
      h.idle AS "idleMs", h.done AS "doneMs", h."noData" AS "noDataMs",
      h.observations, h."finishedTurns", h."attentionEvents",
      CASE WHEN s."releasedAt" IS NULL OR h."firstAt"<s."releasedAt" THEN p.name END AS "profileName",
      coalesce(linked.projects,'[]'::jsonb) AS projects
    ${sessions} LIMIT ${take} OFFSET ${skip}
  `,
    undefined,
    measureRows(
      db,
      Prisma.sql`
    SELECT coalesce(octet_length(linked.projects::text),0) + coalesce(octet_length(p.name),0)
      + coalesce(octet_length(d.name),0) AS bytes ${sessions}
  `,
    ),
  );
  await rows.json("herdrAlerts", (page) =>
    db.herdrAlert.findMany({
      ...page,
      where: { device: { userId, member: { role: "OWNER", workspace: personalWorkspace } } },
      orderBy: { id: "asc" },
      select: fields.HerdrAlert,
    }),
  );
  await rows.json("herdrDevices", async (page) => {
    const devices = await db.herdrDevice.findMany({
      ...page,
      where: account,
      orderBy: { id: "asc" },
      select: fields.HerdrDevice,
    });
    if (!devices.length) return [];
    // The trigger owns the counter. Only the current Personal owner can read it.
    const counts = await db.$queryRaw<{ id: string; storedSessions: number }[]>`
      SELECT d.id, d."storedSessions" FROM "HerdrDevice" d
      JOIN "Workspace" w ON w.id = d."workspaceId" AND w.type = 'PERSONAL' AND w."ownerId" = d."userId"
      JOIN "WorkspaceMember" m ON m."workspaceId" = w.id AND m."userId" = d."userId" AND m.role = 'OWNER'
      WHERE d."userId" = ${userId}::uuid AND d."storedSessions" > 0
        AND d.id = ANY(${devices.map(({ id }) => id)}::uuid[])
    `;
    const byId = new Map(counts.map(({ id, storedSessions }) => [id, storedSessions]));
    return devices.map((device) =>
      byId.has(device.id) ? { ...device, storedSessions: byId.get(device.id) } : device,
    );
  });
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
              workspace,
            },
          },
        },
      }),
    (entry) =>
      timeCsvRow(
        { ...entry, billable: canBill(entry.project.workspace) ? entry.billable : undefined },
        entry.project.workspace.members.length ? entry.project.name : entry.projectId,
      ),
  );
}
