import "server-only";
import { getDb } from "@/lib/db";
import { resolveGitHubConnection } from "@/modules/github-repositories/connection";
import {
  requirePersonalWorkspaceOwner,
  type SessionPrincipal,
} from "@/modules/workspaces/authorization";
import { deriveOnboardingSteps } from "./steps";
import { cliTimerEvidence, webTimerEvidence } from "./timer-evidence";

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

// An active task also proves that an active project exists.
export async function readOnboardingCompletion(
  principal: SessionPrincipal,
  requestedWorkspaceId: string,
) {
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId);
  const db = getDb();
  const [taskProject, sessions] = await Promise.all([
    db.project.findFirst({
      where: { workspaceId, archivedAt: null, tasks: { some: { archivedAt: null } } },
      select: { id: true },
    }),
    db.$queryRaw<{ projectId: string }[]>(webTimerEvidence(workspaceId)),
  ]);
  return Boolean(taskProject && sessions.length);
}

export async function readOnboardingSteps(principal: SessionPrincipal, workspaceId: string) {
  return deriveOnboardingSteps(await readOnboardingEvidence(principal, workspaceId));
}

export async function readOnboardingEvidence(
  principal: SessionPrincipal,
  requestedWorkspaceId: string,
) {
  const { workspaceId, userId } = await requirePersonalWorkspaceOwner(
    principal,
    requestedWorkspaceId,
  );
  const db = getDb();
  const fingerprint = resolveGitHubConnection(workspaceId, null, { purpose: "verify" }).connection
    ?.fingerprint;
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
      db.$queryRaw<{ projectId: string }[]>(webTimerEvidence(workspaceId)),
      db.$queryRaw<{ started: boolean }[]>(cliTimerEvidence(workspaceId)),
      db.project.findFirst({
        where: {
          ...active,
          OR: [
            { repositoryLinks: { some: { removedAt: null } } },
            ...(fingerprint
              ? [
                  {
                    githubRepository: {
                      appId: null,
                      binding: fingerprint,
                      repositoryId: { not: null },
                      accessLost: false,
                    },
                  },
                ]
              : []),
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
  return {
    workspaceId,
    projectId: (taskProject ?? project)?.id,
    taskProjectId: taskProject?.id,
    activeTimerProjectId: timer?.projectId ?? undefined,
    webSessionProjectId: webSessions[0]?.projectId,
    cliStart: cliStart[0]?.started ?? false,
    repositoryProjectId: repositoryProject?.id,
    device: Boolean(device),
  };
}
