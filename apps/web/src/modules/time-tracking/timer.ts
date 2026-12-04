import "server-only";
import { randomUUID } from "node:crypto";
import type {
  TerminalStartResult,
  TerminalTimerSnapshot,
  TimerSnapshot,
  UpdateTimerInput,
} from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { saveBillableEntryPrices } from "@/modules/finance/pricing";
import {
  type Principal,
  type TerminalPrincipal,
  requirePersonalWorkspaceOwner,
} from "@/modules/workspaces/authorization";
import { lockTimeProject, lockWorkspaceForTimeWrite, timeWriteTransaction } from "./locks";

const MAX_REVISION = 2147483647;
const timerFields = {
  projectId: true,
  revision: true,
  runningSince: true,
  lastTransitionAt: true,
} as const;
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

export async function getProjectTimer(
  principal: Principal,
  requestedWorkspaceId: string,
): Promise<TimerSnapshot> {
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId);
  return readTimer(getDb(), workspaceId);
}

async function terminalTimerScope(
  principal: TerminalPrincipal,
  requestedWorkspaceId: string,
  projectId: string | undefined,
): Promise<{ workspaceId: string; projectId: string }> {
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
  const access = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId);
  return { workspaceId: access.workspaceId, projectId: principal.projectId };
}

export async function getTerminalProjectTimer(
  principal: TerminalPrincipal,
  requestedWorkspaceId: string,
  projectId: string | undefined,
): Promise<TerminalTimerSnapshot> {
  const scope = await terminalTimerScope(principal, requestedWorkspaceId, projectId);
  return getDb().$transaction(
    async (transaction) => {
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
  workspaceId: string,
  startsAt: Date,
): Promise<void> {
  const overlap = await transaction.timeEntry.findFirst({
    where: { workspaceId, endsAt: { gt: startsAt } },
    select: { id: true },
  });
  if (overlap) throw conflict("overlap");
}

async function saveCompletedIntervals(
  transaction: Prisma.TransactionClient,
  scope: { workspaceId: string; projectId: string },
  runningSince: Date | null,
  instant: Date,
  billable: boolean,
): Promise<void> {
  const intervals = await transaction.projectTimerSegment.findMany({
    where: scope,
    select: { startsAt: true, endsAt: true },
  });
  if (runningSince !== null && runningSince < instant) {
    intervals.push({ startsAt: runningSince, endsAt: instant });
  }
  // Release the reservations before the TimeEntry trigger checks the inserts. The workspace lock
  // excludes other time writers, and the transaction restores both reservations on failure.
  await transaction.projectTimerSegment.deleteMany({ where: scope });
  await transaction.projectTimer.update({
    where: scope,
    data: {
      projectId: null,
      runningSince: null,
      lastTransitionAt: null,
      revision: { increment: 1 },
    },
  });
  if (intervals.length > 0) {
    const data = intervals.map((interval) => ({
      ...scope,
      ...interval,
      creationKey: randomUUID(),
      billable,
    }));
    if (billable) {
      const entries = await transaction.timeEntry.createManyAndReturn({
        data,
        select: { id: true, startsAt: true, endsAt: true },
      });
      await saveBillableEntryPrices(transaction, scope, entries);
    } else {
      await transaction.timeEntry.createMany({ data });
    }
  }
}

export async function updateProjectTimer(
  principal: Principal,
  requestedWorkspaceId: string,
  input: UpdateTimerInput,
): Promise<TimerSnapshot> {
  if (principal.authMethod !== "session") throw new ApiError("FORBIDDEN");
  if (input.action === "start" && input.gitContext) {
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["gitContext"], code: "terminal_context_only" }],
    });
  }
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId);
  return (await applyTimerTransition(workspaceId, input)).snapshot;
}

export async function startTerminalProjectTimer(
  principal: TerminalPrincipal,
  requestedWorkspaceId: string,
  input: UpdateTimerInput,
): Promise<TerminalStartResult> {
  if (input.action !== "start") throw new ApiError("FORBIDDEN");
  if (!input.gitContext) {
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["gitContext"], code: "terminal_context_required" }],
    });
  }

  const scope = await terminalTimerScope(principal, requestedWorkspaceId, input.projectId);
  const { snapshot, startedRequest } = await applyTimerTransition(
    scope.workspaceId,
    input,
    scope.projectId,
  );
  return { revision: snapshot.revision, state: snapshot.state, startedRequest };
}

async function applyTimerTransition(
  workspaceId: string,
  input: UpdateTimerInput,
  terminalProjectId?: string,
): Promise<{ snapshot: TimerSnapshot; startedRequest: boolean }> {
  return getDb().$transaction(async (transaction) => {
    await lockWorkspaceForTimeWrite(transaction, workspaceId);
    // Keep the authorized terminal target stable until an exact replay or a new start completes.
    const terminalProject = terminalProjectId
      ? await lockTimeProject(transaction, workspaceId, terminalProjectId)
      : undefined;

    const receiptKey = { workspaceId, requestKey: input.requestKey };
    const request = await transaction.projectTimerRequest.findUnique({
      where: { workspaceId_requestKey: receiptKey },
      select: {
        action: true,
        inputRevision: true,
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
        request.gitCheckoutState !== gitCheckoutState ||
        request.gitBranch !== gitBranch ||
        (input.action === "stop" && (request.billable ?? false) !== billable)
      ) {
        throw conflict("timer_request_key");
      }
      const snapshot = await readTimer(transaction, workspaceId);
      // A later start can be on the same project. An intervening stop receipt distinguishes it.
      const stopped =
        terminalProjectId && snapshot.projectId === terminalProjectId
          ? await transaction.projectTimerRequest.findFirst({
              where: { workspaceId, action: "stop", inputRevision: { gt: input.revision } },
              select: { requestKey: true },
            })
          : undefined;
      return {
        snapshot,
        startedRequest:
          terminalProjectId !== undefined &&
          snapshot.projectId === terminalProjectId &&
          stopped === null,
      };
    }

    if (terminalProject?.archivedAt != null) throw conflict("timer_project_archived");
    const timer = await transaction.projectTimer.findUnique({
      where: { workspaceId },
      select: timerFields,
    });
    const revision = timer?.revision ?? 0;
    if (revision !== input.revision) throw conflict("timer_stale");
    // Reserve the final revision for a stop so an unfinished timer can always be closed.
    const lastRevision = input.action === "stop" ? MAX_REVISION : MAX_REVISION - 1;
    if (revision >= lastRevision) throw conflict("timer_revision_limit");

    const projectId = transitionProject(timer, input);
    const project = terminalProject ?? (await lockTimeProject(transaction, workspaceId, projectId));
    if (project.archivedAt !== null) throw conflict("timer_project_archived");
    const instant = await transitionTime(transaction, timer?.lastTransitionAt ?? null);
    const scope = { workspaceId, projectId };
    const runningSince = timer?.runningSince ?? null;

    switch (input.action) {
      case "start":
      case "resume": {
        await checkUnboundedInterval(transaction, workspaceId, instant);
        const running = {
          projectId,
          revision: revision + 1,
          runningSince: instant,
          lastTransitionAt: instant,
        };
        await transaction.projectTimer.upsert({
          where: { workspaceId },
          create: { workspaceId, ...running },
          update: running,
        });
        break;
      }
      case "pause":
        if (runningSince !== null && runningSince < instant) {
          await transaction.projectTimerSegment.create({
            data: { ...scope, startsAt: runningSince, endsAt: instant },
          });
        }
        await transaction.projectTimer.update({
          where: scope,
          data: { runningSince: null, lastTransitionAt: instant, revision: { increment: 1 } },
        });
        break;
      case "stop":
        await saveCompletedIntervals(
          transaction,
          scope,
          runningSince,
          instant,
          input.billable ?? false,
        );
        break;
    }

    await transaction.projectTimerRequest.create({
      data: {
        ...receiptKey,
        action: input.action,
        inputRevision: input.revision,
        projectId: requestedProjectId,
        billable,
        gitCheckoutState,
        gitBranch,
      },
    });
    return {
      snapshot: await readTimer(transaction, workspaceId),
      startedRequest: terminalProjectId !== undefined,
    };
  }, timeWriteTransaction);
}
