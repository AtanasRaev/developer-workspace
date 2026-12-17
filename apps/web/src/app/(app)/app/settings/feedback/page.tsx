import { FeedbackPageQuery } from "@devws/contracts";
import type { Metadata } from "next";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { listOwnFeedback } from "@/modules/feedback/queries";

export const metadata: Metadata = { title: "My feedback · Developer Workspace" };

const path = "/app/settings/feedback";

export default async function MyFeedbackPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const principal = await requirePageSession();
  const { cursor } = await searchParams;
  const query = FeedbackPageQuery.safeParse({ cursor });
  const result = await withPageErrors(async () => {
    if (!query.success) return null;
    try {
      return await listOwnFeedback(principal.userId, query.data);
    } catch (error) {
      if (error instanceof ApiError && error.code === "VALIDATION_ERROR") return null;
      throw error;
    }
  });
  const next = result?.pagination.nextCursor;

  return (
    <main id="main-content" tabIndex={-1} className="grid gap-4">
      <a href="/app/settings" className="w-fit underline underline-offset-4">
        Account settings
      </a>
      <h1 className="text-2xl font-semibold">My feedback</h1>
      {!result ? (
        <p>This page link is invalid.</p>
      ) : result.data.length === 0 ? (
        <p>You have no feedback on this page.</p>
      ) : (
        <ul className="grid gap-3">
          {result.data.map(({ id, message, category, status, createdAt }) => (
            <li key={id} className="grid gap-2 rounded-md border p-3 wrap-anywhere">
              <p className="text-sm">
                {category} · {status} · <time dateTime={createdAt}>{createdAt.slice(0, 10)}</time>
              </p>
              <p className="whitespace-pre-wrap">{message}</p>
            </li>
          ))}
        </ul>
      )}
      {(cursor || next) && (
        <nav aria-label="My feedback pages" className="flex flex-wrap gap-4">
          {cursor && (
            <a className="underline underline-offset-4" href={path}>
              First page
            </a>
          )}
          {next && (
            <a
              className="underline underline-offset-4"
              href={`${path}?cursor=${encodeURIComponent(next)}`}
            >
              Next page
            </a>
          )}
        </nav>
      )}
    </main>
  );
}
