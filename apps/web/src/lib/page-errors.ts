import "server-only";
import { unstable_rethrow } from "next/navigation";
import { getLogger, reduceLogArg } from "@/lib/logger";

/** The message of the error that a page throws after an unexpected failure. */
export const PAGE_FAILURE_MESSAGE = "Page request failed";

/**
 * Converts an unexpected server component error into a generic error.
 *
 * Next.js writes an error that a server component throws to stderr with its message, its `cause`
 * chain and its stack. A database error message can contain the database host. This function logs
 * the error class name and the safe code only (`page.unhandled_error`) and returns a new error with
 * a fixed message and no `cause`.
 *
 * Next.js control-flow errors (`redirect()`, `notFound()`, dynamic rendering signals) are thrown
 * again without a change (`unstable_rethrow`).
 */
export function toPageFailure(error: unknown): Error {
  unstable_rethrow(error);
  getLogger().error(
    { event: "page.unhandled_error", error: reduceLogArg(error) },
    "Page request failed",
  );
  return new Error(PAGE_FAILURE_MESSAGE);
}

/** Runs the data loading of a page. An unexpected error becomes a generic error (toPageFailure). */
export async function withPageErrors<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    throw toPageFailure(error);
  }
}
