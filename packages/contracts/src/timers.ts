import { z } from "zod";
import { ProjectId, ProjectName } from "./project-values";
import { TerminalStartInput, TimerRevision } from "./terminal";
import { TimeEntryInstant } from "./time-entry-values";

const revision = TimerRevision;
const transition = { revision, requestKey: z.uuid() };

export const UpdateTimerInput = z.discriminatedUnion("action", [
  TerminalStartInput.extend({ gitContext: TerminalStartInput.shape.gitContext.optional() }),
  z.strictObject({ action: z.enum(["pause", "resume"]), ...transition }),
  z.strictObject({ action: z.literal("stop"), ...transition, billable: z.boolean().optional() }),
]);
export type UpdateTimerInput = z.infer<typeof UpdateTimerInput>;

const sample = { revision, serverNow: z.iso.datetime() };
const active = {
  ...sample,
  projectId: ProjectId,
  projectName: ProjectName,
  recordedSeconds: z.int().nonnegative(),
};

export const TimerSnapshot = z.discriminatedUnion("state", [
  z.object({
    ...sample,
    state: z.literal("idle"),
    projectId: z.null(),
    projectName: z.null(),
    runningSince: z.null(),
    recordedSeconds: z.literal(0),
  }),
  z.object({ ...active, state: z.literal("running"), runningSince: TimeEntryInstant }),
  z.object({ ...active, state: z.literal("paused"), runningSince: z.null() }),
]);
export type TimerSnapshot = z.infer<typeof TimerSnapshot>;

export const TeamTimerSnapshot = z.discriminatedUnion("state", [
  z.strictObject({
    revision,
    state: z.literal("idle"),
    projectId: z.null(),
    projectName: z.null(),
  }),
  z.strictObject({
    revision,
    state: z.enum(["running", "paused"]),
    projectId: ProjectId,
    projectName: ProjectName,
  }),
]);
export type TeamTimerSnapshot = z.infer<typeof TeamTimerSnapshot>;
