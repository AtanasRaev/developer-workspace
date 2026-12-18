import { z } from "zod";
import { TaskDescription, TaskRevision, TaskStatus, TaskTitle } from "./task-values";

export const REPORT_STATUS_MAX_BODY_BYTES = 1024;

const externalId = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
export const ReportInput = z.strictObject({
  externalId,
  title: TaskTitle,
  description: TaskDescription.transform((description) => description || null),
});
export type ReportInput = z.infer<typeof ReportInput>;

export const ReportStatusInput = z.strictObject({
  externalId,
  sentAt: z.int().nonnegative(),
  known: z.strictObject({ status: TaskStatus, revision: TaskRevision }).optional(),
});
export type ReportStatusInput = z.infer<typeof ReportStatusInput>;

export const ReportReceipt = z.object({ outcome: z.enum(["accepted", "duplicate"]) });
export const ReportStatusResult = z.union([
  z.object({
    outcome: z.literal("waiting"),
    processingStatus: z.enum(["Pending", "Processing", "Processed", "Failed"]),
  }),
  z.object({ outcome: z.enum(["current", "update"]), status: TaskStatus, revision: TaskRevision }),
]);
