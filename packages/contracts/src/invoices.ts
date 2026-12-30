import { ProjectResponseName, FlatProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { ClientId } from "./client-values";
import { PROJECT_NAME_MAX_LENGTH, ProjectCurrency } from "./project-values";
import { TimeSummaryDate } from "./time-summary";
import { SearchWorkHistoryInput } from "./work-history";
import { ProjectIdParams } from "./projects";

export const INVOICE_ENTRY_LIMIT = 100;
export const INVOICE_CREATE_MAX_BODY_BYTES = 8192;
// Allow 100 saved and 100 new texts (6 bytes per escaped UTF-16 unit), IDs and dates.
export const INVOICE_PATCH_MAX_BODY_BYTES = 256 * 1024;
export const InvoiceIdParams = ProjectIdParams.extend({ invoiceId: z.uuid() });
export const InvoiceListQuery = z.object({ after: z.uuid().optional() });

const dueDate = z.iso
  .date()
  .refine((date) => !date.startsWith("0000-"))
  .nullable();
const entryIds = z.array(z.uuid().toLowerCase()).min(1).max(INVOICE_ENTRY_LIMIT);

export const CreateInvoiceInput = z.strictObject({
  clientId: ClientId.toLowerCase(),
  dueDate: dueDate.optional(),
  entryIds: entryIds
    .refine((ids) => new Set(ids).size === ids.length, "Select each entry once.")
    .meta({ uniqueItems: true }),
});
export type CreateInvoiceInput = z.infer<typeof CreateInvoiceInput>;

const lineText = z
  .string()
  .min(1)
  .max(PROJECT_NAME_MAX_LENGTH)
  .regex(/^[^\p{Cc}\p{Cs}\u2028\u2029]+$/u)
  .refine((value) => value === value.trim())
  .nullable();
const draftLines = z
  .array(z.strictObject({ sourceEntryId: z.uuid().toLowerCase(), text: lineText }))
  .max(INVOICE_ENTRY_LIMIT);
const lineUpdates = draftLines
  .min(1)
  .refine((lines) => new Set(lines.map((line) => line.sourceEntryId)).size === lines.length);

const expected = z.strictObject({ dueDate, lines: draftLines }).optional();
export const FinalizeInvoiceInput = z.strictObject({ action: z.literal("finalize"), expected });
export const PatchInvoiceInput = z.discriminatedUnion("action", [
  FinalizeInvoiceInput,
  z
    .strictObject({
      action: z.literal("update"),
      expected,
      dueDate: dueDate.optional(),
      lines: lineUpdates.optional(),
    })
    .refine((input) => input.dueDate !== undefined || input.lines !== undefined)
    .meta({ minProperties: 2 }),
]);
export type PatchInvoiceInput = z.infer<typeof PatchInvoiceInput>;
export const DiscardInvoiceInput = z.strictObject({ action: z.literal("discard") });
export const InvoiceIdItem = z.object({ id: z.uuid() });
const amount = z.string().regex(/^[0-9]+(?:\.[0-9]{2})?$/);

const InvoiceFields = InvoiceIdItem.extend({
  projectId: z.uuid(),
  projectName: z.string(),
  clientId: ClientId,
  clientName: z.string(),
  currency: ProjectCurrency,
  number: z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .nullable(),
  createdAt: z.iso.datetime(),
  finalizedAt: z.iso.datetime().nullable(),
  dueDate,
  total: amount,
});

const sourceInterval = z.object({
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  durationSeconds: z.int().positive(),
});

const ratePart = z.object({
  hourlyRate: z.string().regex(/^(?:0|[1-9][0-9]{0,14})\.[0-9]{4}$/),
  billableSeconds: z.int().positive(),
});
export const InvoiceRateBreakdown = z.array(ratePart.extend({ amount })).min(1);

export const InvoiceItem = InvoiceFields.extend({
  lines: z.array(
    sourceInterval.extend({
      sourceEntryId: z.uuid(),
      sourceRevision: z.int().nonnegative(),
      text: lineText,
      amount,
      rateBreakdown: InvoiceRateBreakdown,
    }),
  ),
});
export type InvoiceItem = z.infer<typeof InvoiceItem>;

export const InvoicePickerItem = sourceInterval.extend({
  id: z.uuid(),
  currency: ProjectCurrency,
  text: lineText.unwrap(),
  rateParts: z.array(ratePart).min(1),
  amount,
});
export type InvoicePickerItem = z.infer<typeof InvoicePickerItem>;

export const InvoicePicker = z.object({
  ...FlatProjectDisplay.shape,
  projectName: ProjectResponseName,
  client: z.object({ id: ClientId, name: z.string() }).nullable(),
  entries: z.array(InvoicePickerItem),
  nextAfter: z.uuid().nullable(),
});

export const RecordInvoicePaymentInput = z.strictObject({
  requestId: z.uuid(),
  amount: z.string().regex(/^(?:0|[1-9][0-9]{0,27})(?:\.[0-9]{1,2})?$/),
  paymentDate: z.iso.date().refine((date) => !date.startsWith("0000-")),
});
export type RecordInvoicePaymentInput = z.infer<typeof RecordInvoicePaymentInput>;

export const InvoicePaymentIdParams = InvoiceIdParams.extend({ paymentId: z.uuid() });
export const ReverseInvoicePaymentInput = z.strictObject({ action: z.literal("reverse") });

const paymentRecord = z.object({
  id: z.uuid(),
  amount,
  recordedAt: z.iso.datetime(),
});

export const InvoicePaymentItem = paymentRecord.extend({
  kind: z.literal("payment"),
  paymentDate: z.iso.date(),
});

export const InvoicePaymentReversalItem = paymentRecord.extend({
  kind: z.literal("reversal"),
  paymentId: z.uuid(),
});

const paymentBalance = z.object({
  netPaid: amount,
  outstanding: amount,
  status: z.enum(["unpaid", "partially_paid", "paid"]),
  overdue: z.boolean(),
});
export const InvoicePaymentSummary = paymentBalance.extend({
  history: z.array(z.discriminatedUnion("kind", [InvoicePaymentItem, InvoicePaymentReversalItem])),
});
export type InvoicePaymentSummary = z.infer<typeof InvoicePaymentSummary>;

export const InvoiceDetailItem = InvoiceItem.extend({
  payments: InvoicePaymentSummary.nullable(),
});

export const InvoiceListItem = InvoiceFields.extend({ payments: paymentBalance.nullable() });
const invoiceFilters = z.strictObject({
  state: paymentBalance.shape.status.or(z.literal("draft")).optional(),
  overdue: z.literal(true).optional(),
  clientId: ClientId.optional(),
  projectId: SearchWorkHistoryInput.shape.projectId,
  currency: ProjectCurrency.optional(),
  from: SearchWorkHistoryInput.shape.from,
  to: SearchWorkHistoryInput.shape.to,
  text: SearchWorkHistoryInput.shape.q,
  sort: z.enum(["newest", "due"]).optional(),
});
function pairedDates({ from, to }: z.infer<typeof invoiceFilters>) {
  return (from === undefined) === (to === undefined);
}
export const ExportWorkspaceInvoicesInput = invoiceFilters.refine(pairedDates);
export type ExportWorkspaceInvoicesInput = z.infer<typeof ExportWorkspaceInvoicesInput>;
export const SearchWorkspaceInvoicesInput = invoiceFilters
  .extend({
    limit: z.int().min(1).max(50).optional(),
    cursor: SearchWorkHistoryInput.shape.cursor,
  })
  .refine(pairedDates);
export type SearchWorkspaceInvoicesInput = z.infer<typeof SearchWorkspaceInvoicesInput>;

const invoiceTotal = z.object({ count: z.int().nonnegative(), amount });
export const WorkspaceInvoices = z.object({
  timeZone: z.string(),
  timeZoneFallback: z.boolean(),
  from: TimeSummaryDate.nullable(),
  to: TimeSummaryDate.nullable(),
  items: z.array(InvoiceListItem).max(50),
  nextCursor: z.base64url().nullable(),
  allTimeTotals: z
    .array(
      z.object({
        currency: ProjectCurrency,
        outstanding: invoiceTotal,
        overdue: invoiceTotal,
        drafts: invoiceTotal,
      }),
    )
    .optional(),
});
export type WorkspaceInvoices = z.infer<typeof WorkspaceInvoices>;
