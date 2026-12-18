import { z } from "zod";
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_STATUSES,
  MAX_FEEDBACK_MESSAGE_LENGTH,
  MAX_FEEDBACK_NOTE_LENGTH,
  MAX_FEEDBACK_PATH_LENGTH,
} from "./feedback-values";
import { ListWorkspacesQuery } from "./v1";

export const FEEDBACK_SUBMIT_MAX_BYTES = 32768;
export const FEEDBACK_UPDATE_MAX_BYTES = 8192;

export const FeedbackCategory = z.enum(FEEDBACK_CATEGORIES);
export const FeedbackStatus = z.enum(FEEDBACK_STATUSES);
export const FeedbackUpdatedAt = z.iso.datetime({ precision: 3 });

const PagePath = z
  .string()
  .regex(/^\/(?!\/)/)
  .refine((value) => {
    const [pathname = ""] = value.split(/[?#]/, 1);
    return (
      pathname.length <= MAX_FEEDBACK_PATH_LENGTH &&
      !/[^!-~]/.test(pathname) &&
      !pathname.includes("\\")
    );
  })
  .describe(
    "Local URL pathname up to 2048 characters. The server discards the query and fragment.",
  );

export const CreateFeedbackInput = z.strictObject({
  category: FeedbackCategory,
  submissionId: z.uuid().describe("Reuse this UUID when you retry the same draft.").optional(),
  message: z
    .string()
    .trim()
    .min(1)
    .refine((value) => Array.from(value).length <= MAX_FEEDBACK_MESSAGE_LENGTH)
    .refine((value) => !value.includes("\u0000"))
    .meta({
      pattern: `^(?![\\s\\S]*\\u0000)\\s*\\S(?:[\\s\\S]{0,${MAX_FEEDBACK_MESSAGE_LENGTH - 2}}\\S)?\\s*$`,
      description:
        "The server removes outer whitespace. The remaining message has 1 to 2000 Unicode code points and no null character.",
    }),
  pagePath: PagePath.optional(),
});
export type CreateFeedbackInput = z.infer<typeof CreateFeedbackInput>;

export const UpdateFeedbackInput = z
  .strictObject({
    status: FeedbackStatus.optional(),
    adminNote: z
      .string()
      .regex(/^(?![\s\S]*\u0000)\s*\S/)
      .refine((value) => Array.from(value).length <= MAX_FEEDBACK_NOTE_LENGTH)
      .meta({ maxLength: MAX_FEEDBACK_NOTE_LENGTH })
      .describe("The server removes outer whitespace after it checks the submitted text.")
      .nullable()
      .optional(),
  })
  .refine(({ status, adminNote }) => status !== undefined || adminNote !== undefined)
  .meta({ minProperties: 1 });
export type UpdateFeedbackInput = z.infer<typeof UpdateFeedbackInput>;

export const FeedbackPageQuery = ListWorkspacesQuery.extend({
  cursor: z.base64url().max(96).optional(),
});
export type FeedbackPageQuery = z.infer<typeof FeedbackPageQuery>;

export const ListAdminFeedbackQuery = FeedbackPageQuery.extend({
  status: FeedbackStatus.optional(),
  category: FeedbackCategory.optional(),
});
export type ListAdminFeedbackQuery = z.infer<typeof ListAdminFeedbackQuery>;

export const FeedbackParams = z.object({ feedbackId: z.uuid() });

export const FeedbackItem = z.object({
  id: z.uuid(),
  category: FeedbackCategory,
  message: z.string(),
  status: FeedbackStatus,
  createdAt: z.iso.datetime(),
});

export const AdminFeedbackListItem = FeedbackItem.pick({
  id: true,
  category: true,
  status: true,
  createdAt: true,
}).extend({ preview: z.string() });

export const AdminFeedbackDetail = FeedbackItem.extend({
  pagePath: z.string().nullable(),
  appVersion: z.string().nullable(),
  adminNote: z.string().nullable(),
  updatedAt: FeedbackUpdatedAt,
  user: z.object({ id: z.uuid(), name: z.string(), email: z.string() }),
});
export type AdminFeedbackDetail = z.infer<typeof AdminFeedbackDetail>;
