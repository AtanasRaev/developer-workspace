import { notFound } from "next/navigation";
import { decodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";

export function readWorkspacePageCursor(cursor: string | string[] | undefined) {
  if (cursor === undefined) return undefined;
  if (typeof cursor !== "string" || cursor.length > 48) notFound();
  try {
    return decodeCursor(cursor);
  } catch (error) {
    if (error instanceof ApiError && error.code === "VALIDATION_ERROR") notFound();
    throw error;
  }
}

export function WorkspacePageLinks({
  path,
  after,
  nextCursor,
}: {
  path: string;
  after?: string;
  nextCursor: string | null;
}) {
  if (!after && !nextCursor) return null;
  return (
    <nav aria-label="Workspace pages" className="flex flex-wrap gap-3 text-sm">
      {after ? (
        <a href={path} className="underline underline-offset-4">
          First workspace page
        </a>
      ) : null}
      {nextCursor ? (
        <a
          href={`${path}${path.includes("?") ? "&" : "?"}cursor=${nextCursor}`}
          className="underline underline-offset-4"
        >
          Next workspace page
        </a>
      ) : null}
    </nav>
  );
}
