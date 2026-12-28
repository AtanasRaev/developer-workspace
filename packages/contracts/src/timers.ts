import { FlatProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { ProjectId, ProjectName } from "./project-values";
import { TerminalStartInput, TimerRevision } from "./terminal";
import { TimeEntryInstant } from "./time-entry-values";

import { WorkDescription, WorkDetails, WorkTask } from "./work-details";

export const SetTimerDetailsInput = WorkDetails.extend({ revision: TimerRevision });
export type SetTimerDetailsInput = z.infer<typeof SetTimerDetailsInput>;

const revision = TimerRevision;
const transition = { revision, requestKey: z.uuid() };

export const UpdateTimerInput = z.discriminatedUnion("action", [
  TerminalStartInput.extend({
    ...WorkDetails.partial().shape,
    gitContext: TerminalStartInput.shape.gitContext.optional(),
  }),
  z.strictObject({ action: z.enum(["pause", "resume"]), ...transition }),
  z.strictObject({ action: z.literal("stop"), ...transition, billable: z.boolean().optional() }),
]);
export type UpdateTimerInput = z.infer<typeof UpdateTimerInput>;

// Older servers can still return snapshots without details.
const sample = {
  task: WorkTask.nullable().optional(),
  description: WorkDescription.optional(),
  revision,
  serverNow: z.iso.datetime(),
};
const active = {
  ...sample,
  projectId: ProjectId,
  projectName: ProjectName,
  ...FlatProjectDisplay.shape,
  recordedSeconds: z.int().nonnegative(),
};

export const TimerSnapshot = z.discriminatedUnion("state", [
  z.object({
    ...sample,
    state: z.literal("idle"),
    projectId: z.null(),
    projectName: z.null(),
    projectColor: z.null(),
    projectIcon: z.null(),
    runningSince: z.null(),
    recordedSeconds: z.literal(0),
  }),
  z.object({ ...active, state: z.literal("running"), runningSince: TimeEntryInstant }),
  z.object({ ...active, state: z.literal("paused"), runningSince: z.null() }),
]);
export type TimerSnapshot = z.infer<typeof TimerSnapshot>;

export const TeamTimerSnapshot = z.discriminatedUnion("state", [
  TimerSnapshot.options[0].strict(),
  TimerSnapshot.options[1].strict(),
  TimerSnapshot.options[2].strict(),
]);
export type TeamTimerSnapshot = z.infer<typeof TeamTimerSnapshot>;
