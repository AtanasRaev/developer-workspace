import { ProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { GitHubRepositoryName } from "./github-repositories";
import { ProjectIdParams } from "./projects";
import { ProjectId, ProjectName } from "./project-values";
import { TimeEntryItem } from "./time-entries";
import { EarningsTotal } from "./time-summary";
import { GitContext } from "./terminal";

import { WorkDetails, WorkDescription, WorkTask } from "./work-details";
import { TimeEntryRevision } from "./time-entry-values";

export const UpdateCompletedTimerSessionInput = WorkDetails.partial().extend({
  revision: TimeEntryRevision,
});
export type UpdateCompletedTimerSessionInput = z.infer<typeof UpdateCompletedTimerSessionInput>;
const sessionDetails = {
  revision: TimeEntryRevision,
  task: WorkTask.extend({ archived: z.boolean() }).nullable(),
  description: WorkDescription,
};

export const CompletedTimerSessionQuery = z.strictObject({
  cursor: z.base64url().max(64).optional(),
});
export type CompletedTimerSessionQuery = z.infer<typeof CompletedTimerSessionQuery>;

export const CompletedTimerSessionParams = ProjectIdParams.extend({ sessionId: z.uuid() });

export const CompletedSessionAssociationParams = CompletedTimerSessionParams.extend({
  associationId: z.uuid(),
});

const sessionTime = z.object({
  startedAt: z.iso.datetime(),
  workedSeconds: z.int().nonnegative(),
  pausedSeconds: z.int().nonnegative(),
});
const span = TimeEntryItem.pick({ startsAt: true, endsAt: true, durationSeconds: true });
export const CompletedTimerSessionDetail = z.object({
  ...sessionDetails,
  canEditDetails: z.boolean().meta({
    description: "The caller recorded the session and the project is active.",
    examples: [true, false],
  }),
  id: z.uuid(),
  project: z.object({ id: ProjectId, name: ProjectName, ...ProjectDisplay.shape }),
  stoppedAt: z.iso.datetime(),
  startedAt: sessionTime.shape.startedAt.nullable(),
  workedSeconds: sessionTime.shape.workedSeconds.nullable(),
  pausedSeconds: sessionTime.shape.pausedSeconds.nullable(),
  linked: z.boolean(),
  intervals: z.array(
    span.extend({
      entryId: z
        .uuid()
        .meta({
          description:
            "Time entry for this interval. Only the workspace Owner receives this field.",
          examples: ["00000000-0000-4000-8000-000000000001"],
        })
        .optional(),
      billable: TimeEntryItem.shape.billable.optional(),
      invoice: TimeEntryItem.shape.invoice,
      hasMissingRate: z.boolean().optional(),
      amounts: EarningsTotal.shape.amounts.optional(),
    }),
  ),
  pauses: z.array(span),
});
export const WrittenCompletedTimerSession = CompletedTimerSessionDetail.extend({
  intervals: CompletedTimerSessionDetail.shape.intervals.element.omit({ invoice: true }).array(),
});
export type CompletedTimerSessionDetail = z.infer<typeof CompletedTimerSessionDetail>;

export const CompletedTimerSessionItem = z.object({
  ...sessionDetails,
  ...sessionTime.partial().shape,
  id: z.uuid(),
  stoppedAt: z.iso.datetime(),
  gitContext: GitContext.nullable(),
  pullRequest: z
    .object({
      id: z.uuid(),
      repositoryName: GitHubRepositoryName,
      number: z.int().positive(),
      canOpen: z.boolean(),
      mergedAt: z.iso.datetime().nullable(),
      mergeStatus: z.enum(["merged", "pending", "delayed"]).nullable(),
    })
    .nullable(),
});
export type CompletedTimerSessionItem = z.infer<typeof CompletedTimerSessionItem>;

export const CompletedSessionAssociationResult = z.object({
  id: z.uuid(),
  revision: z.int().min(0).max(2147483647),
});

export const RemoveCompletedSessionAssociation = z.strictObject({ associationId: z.uuid() });
