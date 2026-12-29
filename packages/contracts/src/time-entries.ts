import { z } from "zod";
import { ProjectIdParams } from "./projects";
import {
  PositiveTimeEntryInterval,
  TimeEntryId,
  TimeEntryInstant,
  TimeEntryRevision,
} from "./time-entry-values";
import { ListWorkspacesQuery } from "./v1";

import { WorkDetails, WorkDescription } from "./work-details";

export const TimeEntryIdParams = ProjectIdParams.extend({ entryId: TimeEntryId });

export const ListTimeEntriesQuery = ListWorkspacesQuery;
export type ListTimeEntriesQuery = z.infer<typeof ListTimeEntriesQuery>;

export const EntryInvoice = z
  .object({
    id: z.uuid(),
    number: z.string().regex(/^\d+$/).nullable(),
    state: z.enum(["draft", "finalized"]),
    changed: z.boolean(),
  })
  .nullable();
export type EntryInvoice = z.infer<typeof EntryInvoice>;

export const TimeEntryItem = z.object({
  id: TimeEntryId,
  taskId: WorkDetails.shape.taskId,
  description: WorkDescription,
  startsAt: TimeEntryInstant,
  endsAt: TimeEntryInstant,
  durationSeconds: z.int().positive(),
  billable: z.boolean().nullable(),
  invoice: EntryInvoice.optional(),
  hasMissingRate: z.boolean(),
  revision: TimeEntryRevision,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export const WrittenTimeEntry = TimeEntryItem.omit({ invoice: true });
const sessionLink = {
  sessionId: z
    .uuid()
    .nullable()
    .meta({
      description: "The completed work session for this entry, or null for a manual entry.",
      examples: ["00000000-0000-4000-8000-000000000001", null],
    }),
};
export const TimeEntryDetail = TimeEntryItem.extend(sessionLink);
export type TimeEntryDetail = z.infer<typeof TimeEntryDetail>;
export const CorrectedTimeEntry = WrittenTimeEntry.extend(sessionLink);
export type CorrectedTimeEntry = z.infer<typeof CorrectedTimeEntry>;
export type TimeEntryItem = z.infer<typeof TimeEntryItem>;

const intervalFields = { startsAt: TimeEntryInstant, endsAt: TimeEntryInstant };
const positiveInterval = ({ startsAt, endsAt }: { startsAt: string; endsAt: string }) =>
  PositiveTimeEntryInterval.safeParse([startsAt, endsAt]).success;
const intervalError = { path: ["endsAt"] };

export const CreateTimeEntryInput = z
  .strictObject({
    creationKey: z.uuid(),
    ...intervalFields,
    ...WorkDetails.partial().shape,
    billable: z.boolean().optional(),
  })
  .refine(positiveInterval, intervalError)
  .meta({ description: "The end must be after the start. Send neither instant in the future." });
export type CreateTimeEntryInput = z.infer<typeof CreateTimeEntryInput>;

export const UpdateTimeEntryInput = z
  .strictObject({
    revision: TimeEntryRevision,
    ...intervalFields,
    ...WorkDetails.partial().shape,
    billable: z.boolean().optional(),
  })
  .refine(positiveInterval, intervalError)
  .meta({ description: "Send the last read revision and both timestamps of the correction." });
export type UpdateTimeEntryInput = z.infer<typeof UpdateTimeEntryInput>;
