import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { exportSelect as fields } from "./fields";
import type { ExportRows } from "./rows";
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

  await rows.json("profile", (page) =>
    db.user.findMany({
      ...page,
      where: { id: userId },
      orderBy: { id: "asc" },
      select: fields.User,
    }),
  );
  await rows.json("preferences", (page) =>
    db.userPreferences.findMany({
      ...page,
      where: account,
      orderBy: { userId: "asc" },
      select: fields.UserPreferences,
    }),
  );
  await rows.json("sessions", (page) =>
    db.session.findMany({
      ...page,
      where: account,
      orderBy: { id: "asc" },
      select: fields.Session,
    }),
  );
  await rows.json("memberships", (page) =>
    db.workspaceMember.findMany({
      ...page,
      where: account,
      orderBy: { workspaceId: "asc" },
      select: {
        ...fields.WorkspaceMember,
        shareWorkStatus: true,
        shareOnlinePresence: true,
        workspace: { select: { name: true, type: true } },
      },
    }),
  );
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
  await rows.json("assignedTasks", (page) =>
    db.task.findMany({
      ...page,
      where: { assignment: account },
      orderBy: { id: "asc" },
      select: fields.Task,
    }),
  );
  await rows.json("cliTokens", (page) =>
    db.projectTerminalToken.findMany({
      ...page,
      where: account,
      orderBy: { id: "asc" },
      select: fields.ProjectTerminalToken,
    }),
  );
  await rows.json("herdrDevices", (page) =>
    db.herdrDevice.findMany({
      ...page,
      where: account,
      orderBy: { id: "asc" },
      select: fields.HerdrDevice,
    }),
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
