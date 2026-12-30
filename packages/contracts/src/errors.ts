import { z } from "zod";
import { MAX_DEVELOPMENT_COST_REPORT_PROJECTS } from "./development-cost-report";

export const MAX_INVOICE_EXPORT_ROWS = 10_000;
export const MAX_TOTALS_CLIENTS = 500;

/** Error codes of the `/api/v1` error envelope. */
export const ErrorCode = z.enum([
  "VALIDATION_ERROR",
  "INVOICE_EXPORT_LIMIT",
  "TIMESHEET_EXPORT_LIMIT",
  "DATA_EXPORT_LIMIT",
  "CLIENT_TOTALS_LIMIT",
  "DEVELOPMENT_COST_REPORT_LIMIT",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "WORKSPACE_NOT_FOUND",
  "NOT_FOUND",
  "METHOD_NOT_ALLOWED",
  "CONFLICT",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
  "SERVICE_UNAVAILABLE",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** HTTP status for each error code. */
export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  VALIDATION_ERROR: 400,
  INVOICE_EXPORT_LIMIT: 400,
  TIMESHEET_EXPORT_LIMIT: 400,
  DATA_EXPORT_LIMIT: 400,
  CLIENT_TOTALS_LIMIT: 400,
  DEVELOPMENT_COST_REPORT_LIMIT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  WORKSPACE_NOT_FOUND: 404,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
};

/** Fixed error messages. A response never contains request-derived text. */
export const ERROR_MESSAGES: Readonly<Record<ErrorCode, string>> = {
  VALIDATION_ERROR: "The request is not valid.",
  INVOICE_EXPORT_LIMIT:
    "Select fewer invoices. The export exceeds the invoice count or file size limit.",
  TIMESHEET_EXPORT_LIMIT:
    "Choose a shorter date range. The export limit is 366 days and 10,000 entries.",
  CLIENT_TOTALS_LIMIT: `The report limit is ${MAX_TOTALS_CLIENTS} clients.`,
  DATA_EXPORT_LIMIT: "The export exceeds 4 MB or 20,000 records.",
  DEVELOPMENT_COST_REPORT_LIMIT: `Choose a shorter date range. The report limit is ${MAX_DEVELOPMENT_COST_REPORT_PROJECTS} projects.`,
  UNAUTHENTICATED: "Authentication is required.",
  FORBIDDEN: "You do not have permission for this operation.",
  WORKSPACE_NOT_FOUND: "The workspace was not found.",
  NOT_FOUND: "The resource was not found.",
  METHOD_NOT_ALLOWED: "The method is not allowed for this resource.",
  CONFLICT: "The request conflicts with the current state.",
  PAYLOAD_TOO_LARGE: "The request body is too large.",
  RATE_LIMITED: "Too many requests.",
  INTERNAL_ERROR: "An internal error occurred.",
  SERVICE_UNAVAILABLE: "The service is not available.",
};

/** One validation issue. It holds the path and the issue code only, never the input value. */
export const IssueDetail = z.object({
  path: z.array(z.union([z.string(), z.number()])),
  code: z.string(),
});
export type IssueDetail = z.infer<typeof IssueDetail>;

export const ErrorResponse = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    requestId: z.uuid(),
    details: z.array(IssueDetail).optional(),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;
