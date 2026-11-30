import { z } from "zod";

/** Error codes of the `/api/v1` error envelope. */
export const ErrorCode = z.enum([
  "VALIDATION_ERROR",
  "UNAUTHENTICATED",
  "FORBIDDEN",
  "WORKSPACE_NOT_FOUND",
  "NOT_FOUND",
  "CONFLICT",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
  "SERVICE_UNAVAILABLE",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** HTTP status for each error code. */
export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  WORKSPACE_NOT_FOUND: 404,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
};

/** Fixed error messages. A response never contains request-derived text. */
export const ERROR_MESSAGES: Readonly<Record<ErrorCode, string>> = {
  VALIDATION_ERROR: "The request is not valid.",
  UNAUTHENTICATED: "Authentication is required.",
  FORBIDDEN: "You do not have permission for this operation.",
  WORKSPACE_NOT_FOUND: "The workspace was not found.",
  NOT_FOUND: "The resource was not found.",
  CONFLICT: "The request conflicts with the current state.",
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
