import "server-only";
import { getDb } from "@/lib/db";
import {
  requirePersonalWorkspaceOwner,
  type SessionPrincipal,
} from "@/modules/workspaces/authorization";
import { deriveOnboardingSteps } from "./steps";

export async function readOnboardingPreference({ userId }: SessionPrincipal) {
  const { onboardingHidden } = await getDb().userPreferences.findUniqueOrThrow({
    where: { userId },
    select: { onboardingHidden: true },
  });
  return { hidden: onboardingHidden };
}

export async function setOnboardingPreference({ userId }: SessionPrincipal, hidden: boolean) {
  const { onboardingHidden } = await getDb().userPreferences.update({
    where: { userId },
    data: { onboardingHidden: hidden },
    select: { onboardingHidden: true },
  });
  return { hidden: onboardingHidden };
}

export async function readOnboardingSteps(
  principal: SessionPrincipal,
  requestedWorkspaceId: string,
) {
  const { workspaceId, userId } = await requirePersonalWorkspaceOwner(
    principal,
    requestedWorkspaceId,
  );
  const db = getDb();
  const active = { workspaceId, archivedAt: null };
  const select = { id: true };
  const orderBy = [{ createdAt: "desc" }, { id: "desc" }] as const;
  const [project, taskProject, timer, webSessions, cliStart, repositoryProject, device] =
    await Promise.all([
      db.project.findFirst({ where: active, orderBy: [...orderBy], select }),
      db.project.findFirst({
        where: { ...active, tasks: { some: { archivedAt: null } } },
        orderBy: [...orderBy],
        select,
      }),
      db.projectTimer.findUnique({ where: { workspaceId }, select: { projectId: true } }),
      // The first stop receipt after this start belongs to the same timer. The terminal
      // start records a checkout state, and the terminal stop records a terminal project.
      db.$queryRaw<{ projectId: string }[]>`
        SELECT session."projectId"
        FROM "CompletedTimerSession" AS session
        JOIN "Project" AS project ON project."workspaceId" = session."workspaceId"
          AND project.id = session."projectId"
        JOIN "ProjectTimerRequest" AS start ON start."workspaceId" = session."workspaceId"
          AND start."requestKey" = session."startRequestKey"
        JOIN LATERAL (
          SELECT "terminalProjectId"
          FROM "ProjectTimerRequest"
          WHERE "workspaceId" = session."workspaceId" AND "timerUserId" IS NULL
            AND action = 'stop' AND "inputRevision" > start."inputRevision"
          ORDER BY "inputRevision"
          LIMIT 1
        ) AS stop ON stop."terminalProjectId" IS NULL
        WHERE session."workspaceId" = ${workspaceId}::uuid
          AND project."archivedAt" IS NULL AND start."gitCheckoutState" IS NULL
        ORDER BY session."stoppedAt" DESC, session.id DESC
        LIMIT 1
      `,
      db.projectTimerRequest.findFirst({
        where: { workspaceId, action: "start", gitCheckoutState: { not: null } },
        select: { requestKey: true },
      }),
      db.project.findFirst({
        where: {
          ...active,
          OR: [
            { repositoryLinks: { some: { removedAt: null } } },
            { githubRepository: { repositoryId: { not: null }, accessLost: false } },
          ],
        },
        orderBy: [...orderBy],
        select,
      }),
      db.herdrDevice.findFirst({
        where: { workspaceId, userId, revokedAt: null },
        select,
      }),
    ]);
  return deriveOnboardingSteps({
    workspaceId,
    projectId: (taskProject ?? project)?.id,
    taskProjectId: taskProject?.id,
    activeTimerProjectId: timer?.projectId ?? undefined,
    webSessionProjectId: webSessions[0]?.projectId,
    cliStart: Boolean(cliStart),
    repositoryProjectId: repositoryProject?.id,
    device: Boolean(device),
  });
}
