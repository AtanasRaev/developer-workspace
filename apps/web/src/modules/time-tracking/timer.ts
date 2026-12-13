import "server-only";
import { randomUUID } from "node:crypto";
import type {
  TeamTimerSnapshot,
  TerminalControlResult,
  TerminalStartResult,
  TerminalTimerSnapshot,
  TimerSnapshot,
  UpdateTimerInput,
} from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { saveBillableEntryPrices } from "@/modules/finance/pricing";
import {
  type Principal,
  type TerminalPrincipal,
  requirePersonalWorkspaceOwner,
  requireWorkspaceMember,
} from "@/modules/workspaces/authorization";
import { lockTimeProject, lockWorkspaceForTimeWrite, timeWriteTransaction } from "./locks";

const MAX_REVISION = 2147483647;
const timerFields = {
  projectId: true,
  revision: true,
  runningSince: true,
  lastTransitionAt: true,
} as const;
type TimerScope = { workspaceId: string; userId: string | null };
type TimerProject = TimerScope & { projectId: string };
type Timer = Prisma.ProjectTimerGetPayload<{ select: typeof timerFields }>;
type TimerRead = {
  revision: number;
  projectId: string | null;
  projectName: string | null;
  runningSince: Date | null;
  recordedSeconds: number;
  serverNow: Date;
};

function conflict(code: string): ApiError {
  return new ApiError("CONFLICT", { details: [{ path: [], code }] });
}

async function readTimer(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  workspaceId: string,
): Promise<TimerSnapshot> {
  // Read the state and closed intervals in one snapshot, including when a stop commits during GET.
  const [row] = await db.$queryRaw<TimerRead[]>`
    SELECT COALESCE(timer."revision", 0) AS "revision",
           timer."projectId", project."name" AS "projectName", timer."runningSince",
           COALESCE((
             SELECT SUM(EXTRACT(EPOCH FROM (segment."endsAt" - segment."startsAt")))
             FROM "ProjectTimerSegment" segment
             WHERE segment."workspaceId" = timer."workspaceId"
               AND segment."projectId" = timer."projectId"
           ), 0)::double precision AS "recordedSeconds",
           clock_timestamp() AS "serverNow"
    FROM (SELECT ${workspaceId}::uuid AS "id") workspace
    LEFT JOIN "ProjectTimer" timer ON timer."workspaceId" = workspace."id"
    LEFT JOIN "Project" project ON project."workspaceId" = workspace."id"
                               AND project."id" = timer."projectId"
  `;
  if (!row) throw new Error("Missing timer snapshot");
  const sample = { revision: row.revision, serverNow: row.serverNow.toISOString() };
  if (row.projectId === null) {
    return {
      ...sample,
      state: "idle",
      projectId: null,
      projectName: null,
      runningSince: null,
      recordedSeconds: 0,
    };
  }
  if (row.projectName === null) throw new Error("Missing timer project");
  const active = {
    ...sample,
    projectId: row.projectId,
    projectName: row.projectName,
    recordedSeconds: row.recordedSeconds,
  };
  if (row.runningSince === null) return { ...active, state: "paused", runningSince: null };
  return {
    ...active,
    state: "running",
    runningSince: row.runningSince.toISOString().replace(".000Z", "Z"),
  };
}

async function readTimerState(db: Prisma.TransactionClient, { workspaceId, userId }: TimerScope) {
  if (userId === null) return readTimer(db, workspaceId);
  const timer = await db.teamProjectTimer.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { revision: true, runningSince: true, project: { select: { id: true, name: true } } },
  });
  const result: TeamTimerSnapshot =
    timer?.project == null
      ? { revision: timer?.revision ?? 0, state: "idle", projectId: null, projectName: null }
      : {
          revision: timer.revision,
          state: timer.runningSince === null ? "paused" : "running",
          projectId: timer.project.id,
          projectName: timer.project.name,
        };
  return result;
}

async function sessionTimerScope(
  db: Prisma.TransactionClient,
  principal: Principal,
  requestedWorkspaceId: string,
) {
  if (principal.authMethod !== "session") throw new ApiError("FORBIDDEN");
  const { workspaceId, userId, role } = await requireWorkspaceMember(
    principal,
    requestedWorkspaceId,
    db,
  );
  const workspace = await db.workspace.findUnique({
    where: { id: workspaceId },
    select: { type: true, ownerId: true },
  });
  if (!workspace) throw new ApiError("WORKSPACE_NOT_FOUND");
  if (workspace.type === "PERSONAL") {
    if (role !== "OWNER") throw new ApiError("FORBIDDEN");
    if (workspace.ownerId !== userId) throw new ApiError("WORKSPACE_NOT_FOUND");
    return { workspaceId, userId: null, canBill: true };
  }
  return { workspaceId, userId, canBill: role === "OWNER" && workspace.ownerId === userId };
}

export async function getProjectTimer(
  principal: Principal,
  requestedWorkspaceId: string,
): Promise<TimerSnapshot | TeamTimerSnapshot> {
  return getDb().$transaction(
    async (db) => {
      const scope = await sessionTimerScope(db, principal, requestedWorkspaceId);
      return readTimerState(db, scope);
    },
    { isolationLevel: "RepeatableRead" },
  );
}

async function terminalTimerScope(
  principal: TerminalPrincipal,
  requestedWorkspaceId: string,
  projectId: string | undefined,
  db?: Prisma.TransactionClient,
): Promise<{ workspaceId: string; projectId: string }> {
  if (principal.purpose !== "TIMER") throw new ApiError("FORBIDDEN");
  if (principal.workspaceId !== requestedWorkspaceId.toLowerCase()) {
    throw new ApiError("WORKSPACE_NOT_FOUND");
  }
  if (projectId === undefined) {
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["projectId"], code: "terminal_project_required" }],
    });
  }
  if (principal.projectId !== projectId.toLowerCase()) {
    throw new ApiError("NOT_FOUND");
  }
  const access = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId, db);
  return { workspaceId: access.workspaceId, projectId: principal.projectId };
}

export async function getTerminalProjectTimer(
  principal: TerminalPrincipal,
  requestedWorkspaceId: string,
  projectId: string | undefined,
): Promise<TerminalTimerSnapshot> {
  return getDb().$transaction(
    async (transaction) => {
      const scope = await terminalTimerScope(
        principal,
        requestedWorkspaceId,
        projectId,
        transaction,
      );
      const project = await transaction.project.findUnique({
        where: { workspaceId_id: { workspaceId: scope.workspaceId, id: scope.projectId } },
        select: { archivedAt: true },
      });
      if (!project) throw new ApiError("NOT_FOUND");
      if (project.archivedAt !== null) throw conflict("timer_project_archived");

      const timer = await transaction.projectTimer.findUnique({
        where: { workspaceId: scope.workspaceId },
        select: { revision: true, projectId: true, runningSince: true },
      });

      return {
        revision: timer?.revision ?? 0,
        projectMatches: timer?.projectId === scope.projectId,
        control: principal.control,
        state:
          timer?.projectId == null ? "idle" : timer.runningSince === null ? "paused" : "running",
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

function transitionProject(timer: Timer | null, input: UpdateTimerInput): string {
  if (input.action === "start") {
    if (timer?.projectId != null) throw conflict("timer_state");
    return input.projectId.toLowerCase();
  }
  if (
    timer?.projectId == null ||
    (input.action === "pause" && timer.runningSince === null) ||
    (input.action === "resume" && timer.runningSince !== null)
  ) {
    throw conflict("timer_state");
  }
  return timer.projectId;
}

async function transitionTime(
  transaction: Prisma.TransactionClient,
  lastTransitionAt: Date | null,
): Promise<Date> {
  const [clock] = await transaction.$queryRaw<{ instant: Date }[]>`
    SELECT date_trunc('second', clock_timestamp()) AS "instant"
  `;
  if (!clock) throw new Error("Missing database clock");
  if (lastTransitionAt !== null && clock.instant < lastTransitionAt) {
    throw conflict("timer_clock");
  }
  return clock.instant;
}

async function checkUnboundedInterval(
  transaction: Prisma.TransactionClient,
  { workspaceId, userId }: TimerScope,
  startsAt: Date,
): Promise<void> {
  const overlap = await transaction.timeEntry.findFirst({
    where: { workspaceId, timerUserId: userId, endsAt: { gt: startsAt } },
    select: { id: true },
  });
  if (overlap) throw conflict("overlap");
}

function findTimer(db: Prisma.TransactionClient, { workspaceId, userId }: TimerScope) {
  return userId === null
    ? db.projectTimer.findUnique({ where: { workspaceId }, select: timerFields })
    : db.teamProjectTimer.findUnique({
        where: { workspaceId_userId: { workspaceId, userId } },
        select: timerFields,
      });
}

async function updateTimer(
  db: Prisma.TransactionClient,
  { workspaceId, projectId, userId }: TimerProject,
  data: Pick<
    Prisma.ProjectTimerUncheckedUpdateInput,
    "projectId" | "runningSince" | "lastTransitionAt" | "revision"
  >,
) {
  if (userId === null) {
    await db.projectTimer.update({ where: { workspaceId, projectId }, data });
  } else {
    await db.teamProjectTimer.update({
      where: { workspaceId_userId: { workspaceId, userId }, projectId },
      data,
    });
  }
}

async function saveCompletedIntervals(
  db: Prisma.TransactionClient,
  { workspaceId, projectId, userId }: TimerProject,
  runningSince: Date | null,
  instant: Date,
  billable: boolean,
): Promise<boolean> {
  const project = { workspaceId, projectId };
  const select = { startsAt: true, endsAt: true } as const;
  const intervals =
    userId === null
      ? await db.projectTimerSegment.findMany({ where: project, select })
      : await db.teamProjectTimerSegment.findMany({ where: { ...project, userId }, select });
  if (runningSince !== null && runningSince < instant) {
    intervals.push({ startsAt: runningSince, endsAt: instant });
  }
  // Release the reservations before the TimeEntry triggers check the inserts.
  if (userId === null) {
    await db.projectTimerSegment.deleteMany({ where: project });
  } else {
    await db.teamProjectTimerSegment.deleteMany({ where: { ...project, userId } });
  }
  await updateTimer(
    db,
    { ...project, userId },
    {
      projectId: null,
      runningSince: null,
      lastTransitionAt: null,
      revision: { increment: 1 },
    },
  );

  if (intervals.length === 0) return false;
  const data = intervals.map((interval) => ({
    ...project,
    ...interval,
    timerUserId: userId,
    creationKey: randomUUID(),
    billable,
  }));
  if (billable) {
    const entries = await db.timeEntry.createManyAndReturn({
      data,
      select: { id: true, startsAt: true, endsAt: true },
    });
    await saveBillableEntryPrices(db, project, entries);
  } else {
    await db.timeEntry.createMany({ data });
  }
  return true;
}

async function recordCompletedSession(
  db: Prisma.TransactionClient,
  scope: TimerProject,
  revision: number,
  stoppedAt: Date,
) {
  const { workspaceId, projectId, userId } = scope;
  const start = await db.projectTimerRequest.findFirst({
    where: { workspaceId, timerUserId: userId, action: "start", inputRevision: { lt: revision } },
    orderBy: { inputRevision: "desc" },
    select: { requestKey: true, projectId: true },
  });
  if (!start || start.projectId !== projectId) {
    throw new Error("Missing start receipt for completed timer");
  }
  await db.completedTimerSession.create({
    data: { workspaceId, projectId, startRequestKey: start.requestKey, stoppedAt },
  });
}

// The membership operation holds the workspace lock before it calls this function.
export async function closeDepartingTeamTimer(
  db: Prisma.TransactionClient,
  workspaceId: string,
  userId: string,
) {
  const timer = await findTimer(db, { workspaceId, userId });
  if (!timer?.projectId || !timer.lastTransitionAt) return;
  const projectId = timer.projectId;
  const project = await lockTimeProject(db, workspaceId, projectId);
  if (project.archivedAt !== null) throw conflict("timer_project_archived");

  // If the clock moved back, close at the last transition without adding running time.
  const instant = await transitionTime(db, null);
  const stoppedAt = instant < timer.lastTransitionAt ? timer.lastTransitionAt : instant;
  const scope = { workspaceId, projectId, userId };
  const saved = await saveCompletedIntervals(db, scope, timer.runningSince, stoppedAt, false);
  if (saved) await recordCompletedSession(db, scope, timer.revision, stoppedAt);
}

export async function updateProjectTimer(
  principal: Principal,
  requestedWorkspaceId: string,
  input: UpdateTimerInput,
): Promise<TimerSnapshot | TeamTimerSnapshot> {
  if (principal.authMethod !== "session") throw new ApiError("FORBIDDEN");
  if (input.action === "start" && input.gitContext) {
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["gitContext"], code: "terminal_context_only" }],
    });
  }
  const { workspaceId } = await requireWorkspaceMember(principal, requestedWorkspaceId);
  return (await applyTimerTransition(workspaceId, input, principal)).snapshot;
}

export async function updateTerminalProjectTimer(
  principal: TerminalPrincipal,
  requestedWorkspaceId: string,
  controlProjectId: string | undefined,
  input: UpdateTimerInput,
): Promise<TerminalStartResult | TerminalControlResult> {
  const start = input.action === "start";
  if (!start && (!principal.control || (input.action === "stop" && input.billable))) {
    throw new ApiError("FORBIDDEN");
  }
  if (start && !input.gitContext) {
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["gitContext"], code: "terminal_context_required" }],
    });
  }

  const scope = await terminalTimerScope(
    principal,
    requestedWorkspaceId,
    start ? input.projectId : controlProjectId,
  );
  const { snapshot, startedRequest, replayed } = await applyTimerTransition(
    scope.workspaceId,
    input,
    principal,
  );
  const data = {
    revision: snapshot.revision,
    state: snapshot.state,
    projectMatches: snapshot.projectId === scope.projectId,
    control: principal.control,
    replayed,
  };
  return start ? { ...data, startedRequest } : data;
}

async function applyTimerTransition(
  workspaceId: string,
  input: UpdateTimerInput,
  principal: Principal,
): Promise<{
  snapshot: TimerSnapshot | TeamTimerSnapshot;
  startedRequest: boolean;
  replayed: boolean;
}> {
  return getDb().$transaction(async (transaction) => {
    await lockWorkspaceForTimeWrite(transaction, workspaceId);
    // Keep ownership and the authorized project in the transaction that accepts the receipt.
    const terminal = principal.authMethod === "token";
    const terminalProjectId = terminal ? principal.projectId : undefined;
    const access = terminal
      ? {
          ...(await requirePersonalWorkspaceOwner(principal, workspaceId, transaction)),
          userId: null,
          canBill: false,
        }
      : await sessionTimerScope(transaction, principal, workspaceId);
    const { userId } = access;
    const scope = { workspaceId: access.workspaceId, userId };
    if (input.action === "stop" && input.billable && !access.canBill)
      throw new ApiError("FORBIDDEN");
    const terminalProject = terminalProjectId
      ? await lockTimeProject(transaction, workspaceId, terminalProjectId)
      : undefined;
    const receiptProjectId = input.action === "start" ? null : (terminalProjectId ?? null);

    const requestKey = input.requestKey.toLowerCase();
    const receiptKey: Prisma.ProjectTimerRequestWhereUniqueInput =
      userId === null
        ? { workspaceId_requestKey: { workspaceId, requestKey } }
        : {
            workspaceId_timerUserId_memberRequestKey: {
              workspaceId,
              timerUserId: userId,
              memberRequestKey: requestKey,
            },
          };
    const request = await transaction.projectTimerRequest.findUnique({
      where: receiptKey,
      select: {
        action: true,
        inputRevision: true,
        terminalProjectId: true,
        projectId: true,
        billable: true,
        gitCheckoutState: true,
        gitBranch: true,
      },
    });
    const requestedProjectId = input.action === "start" ? input.projectId.toLowerCase() : null;
    const billable = input.action === "stop" ? (input.billable ?? false) : null;
    const gitContext = input.action === "start" ? input.gitContext : undefined;
    const gitCheckoutState = gitContext?.state ?? null;
    const gitBranch = gitContext && gitContext.state !== "detached" ? gitContext.branch : null;
    if (request) {
      if (
        request.action !== input.action ||
        request.inputRevision !== input.revision ||
        request.projectId !== requestedProjectId ||
        request.terminalProjectId !== receiptProjectId ||
        request.gitCheckoutState !== gitCheckoutState ||
        request.gitBranch !== gitBranch ||
        (input.action === "stop" && (request.billable ?? false) !== billable)
      ) {
        throw conflict("timer_request_key");
      }
      const snapshot = await readTimerState(transaction, scope);
      // A later start can be on the same project. An intervening stop receipt distinguishes it.
      const stopped =
        input.action === "start" && terminalProjectId && snapshot.projectId === terminalProjectId
          ? await transaction.projectTimerRequest.findFirst({
              where: { workspaceId, action: "stop", inputRevision: { gt: input.revision } },
              select: { requestKey: true },
            })
          : undefined;
      return {
        snapshot,
        replayed: true,
        startedRequest:
          terminalProjectId !== undefined &&
          snapshot.projectId === terminalProjectId &&
          stopped === null,
      };
    }

    if (terminalProject?.archivedAt != null) throw conflict("timer_project_archived");
    const timer = await findTimer(transaction, scope);
    const revision = timer?.revision ?? 0;
    if (revision !== input.revision) throw conflict("timer_stale");
    // Reserve the final revision for a stop so an unfinished timer can always be closed.
    const lastRevision = input.action === "stop" ? MAX_REVISION : MAX_REVISION - 1;
    if (revision >= lastRevision) throw conflict("timer_revision_limit");

    if (
      terminalProjectId &&
      input.action !== "start" &&
      timer?.projectId != null &&
      timer.projectId !== terminalProjectId
    ) {
      throw conflict("timer_project_scope");
    }
    const projectId = transitionProject(timer, input);
    const project = terminalProject ?? (await lockTimeProject(transaction, workspaceId, projectId));
    if (project.archivedAt !== null) throw conflict("timer_project_archived");
    const instant = await transitionTime(transaction, timer?.lastTransitionAt ?? null);
    const activeProject = { ...scope, projectId };
    const runningSince = timer?.runningSince ?? null;

    switch (input.action) {
      case "start":
      case "resume": {
        await checkUnboundedInterval(transaction, scope, instant);
        const running = {
          projectId,
          revision: revision + 1,
          runningSince: instant,
          lastTransitionAt: instant,
        };
        if (userId === null) {
          await transaction.projectTimer.upsert({
            where: { workspaceId },
            create: { workspaceId, ...running },
            update: running,
          });
        } else {
          await transaction.teamProjectTimer.upsert({
            where: { workspaceId_userId: { workspaceId, userId } },
            create: { workspaceId, userId, ...running },
            update: running,
          });
        }
        break;
      }
      case "pause":
        if (runningSince !== null && runningSince < instant) {
          const interval = { workspaceId, projectId, startsAt: runningSince, endsAt: instant };
          if (userId === null) {
            await transaction.projectTimerSegment.create({ data: interval });
          } else {
            await transaction.teamProjectTimerSegment.create({ data: { ...interval, userId } });
          }
        }
        await updateTimer(transaction, activeProject, {
          runningSince: null,
          lastTransitionAt: instant,
          revision: { increment: 1 },
        });
        break;
      case "stop": {
        const saved = await saveCompletedIntervals(
          transaction,
          activeProject,
          runningSince,
          instant,
          input.billable ?? false,
        );
        if (saved) await recordCompletedSession(transaction, activeProject, revision, instant);
        break;
      }
    }

    await transaction.projectTimerRequest.create({
      data: {
        workspaceId,
        requestKey: userId === null ? requestKey : randomUUID(),
        timerUserId: userId,
        memberRequestKey: userId === null ? null : requestKey,
        action: input.action,
        inputRevision: input.revision,
        projectId: requestedProjectId,
        terminalProjectId: receiptProjectId,
        billable,
        gitCheckoutState,
        gitBranch,
      },
    });
    return {
      snapshot: await readTimerState(transaction, scope),
      startedRequest: terminalProjectId !== undefined,
      replayed: false,
    };
  }, timeWriteTransaction);
}
