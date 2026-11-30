import "server-only";
import {
  ERROR_MESSAGES,
  ERROR_STATUS,
  type ErrorCode,
  type ErrorResponse,
  type IssueDetail,
} from "@devws/contracts";
import type { z } from "zod";

/**
 * An error with a code of the `/api/v1` error envelope. The API handler turns it into an error
 * response. The message is the fixed message of the code.
 */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly details?: IssueDetail[];

  constructor(code: ErrorCode, options: { details?: IssueDetail[] } = {}) {
    super(ERROR_MESSAGES[code]);
    this.name = "ApiError";
    this.code = code;
    this.details = options.details;
  }

  get status(): number {
    return ERROR_STATUS[this.code];
  }
}

/** Validation issues as details: the path and the issue code only, never the input value. */
export function issueDetails(issues: readonly z.core.$ZodIssue[]): IssueDetail[] {
  return issues.map((issue) => ({
    path: issue.path.map((part) => (typeof part === "number" ? part : String(part))),
    code: issue.code,
  }));
}

export function validationError(issues: readonly z.core.$ZodIssue[]): ApiError {
  return new ApiError("VALIDATION_ERROR", { details: issueDetails(issues) });
}

/** Makes an error response with the fixed message of the code. */
export function errorResponse(
  code: ErrorCode,
  requestId: string,
  details?: readonly IssueDetail[],
): Response {
  const body: ErrorResponse = {
    error: {
      code,
      message: ERROR_MESSAGES[code],
      requestId,
      ...(details && details.length > 0 ? { details: [...details] } : {}),
    },
  };
  return Response.json(body, { status: ERROR_STATUS[code] });
}
