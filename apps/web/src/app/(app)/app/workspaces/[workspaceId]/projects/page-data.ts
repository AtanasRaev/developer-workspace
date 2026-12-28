import "server-only";
import { notFound, redirect } from "next/navigation";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";

export function loadProjectPage<T>(load: () => Promise<T>): Promise<T> {
  return withPageErrors(async () => {
    try {
      return await load();
    } catch (error) {
      if (error instanceof ApiError && error.code === "UNAUTHENTICATED") redirect("/sign-in");
      if (
        error instanceof ApiError &&
        ["VALIDATION_ERROR", "FORBIDDEN", "WORKSPACE_NOT_FOUND", "NOT_FOUND"].includes(error.code)
      ) {
        notFound();
      }
      throw error;
    }
  });
}
