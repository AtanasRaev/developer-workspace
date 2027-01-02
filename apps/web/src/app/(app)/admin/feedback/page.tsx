import { PageHead } from "@/components/app/shell/page-head";
import { FeedbackCategory, FeedbackStatus, ListAdminFeedbackQuery } from "@devws/contracts";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { listAdminFeedback } from "@/modules/feedback/queries";
import { requireAdminPage } from "../require-admin-page";

export const metadata = { title: "Feedback · DevAxis" };

function pageLink(category?: string, status?: string, cursor?: string, limit?: number) {
  const params = new URLSearchParams();
  if (category) params.set("category", category);
  if (status) params.set("status", status);
  if (cursor) params.set("cursor", cursor);
  if (limit) params.set("limit", String(limit));
  return `/admin/feedback?${params}`;
}

export default async function AdminFeedbackPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage();
  const raw = await searchParams;
  const parsed = ListAdminFeedbackQuery.safeParse({
    ...raw,
    category: raw.category === "" ? undefined : raw.category,
    status: raw.status === "" ? undefined : raw.status,
  });
  const result = await withPageErrors(async () => {
    if (!parsed.success) return null;
    try {
      return await listAdminFeedback(parsed.data);
    } catch (error) {
      if (error instanceof ApiError && error.code === "VALIDATION_ERROR") return null;
      throw error;
    }
  });
  const { category, status, cursor, limit } = parsed.data ?? {};
  const next = result?.pagination.nextCursor;

  return (
    <main id="main-content" tabIndex={-1} className="grid gap-5">
      <PageHead
        title="Feedback"
        actions={
          <a href="/admin" className="w-fit underline underline-offset-4">
            Platform administration
          </a>
        }
      />
      <form method="get" action="/admin/feedback" className="flex flex-wrap items-end gap-3">
        <div className="grid gap-2">
          <Label htmlFor="filter-status">Status</Label>
          <select
            id="filter-status"
            name="status"
            defaultValue={status ?? ""}
            className="min-h-8 rounded-md border border-input bg-background px-2"
          >
            <option value="">All statuses</option>
            {FeedbackStatus.options.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="filter-category">Category</Label>
          <select
            id="filter-category"
            name="category"
            defaultValue={category ?? ""}
            className="min-h-8 rounded-md border border-input bg-background px-2"
          >
            <option value="">All categories</option>
            {FeedbackCategory.options.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </div>
        <Button type="submit">Apply filters</Button>
      </form>
      {!result ? (
        <p>Check the filters or start from the first page.</p>
      ) : result.data.length === 0 ? (
        <p>No feedback found.</p>
      ) : (
        <ul className="grid gap-3">
          {result.data.map(({ id, preview, category, status, createdAt }) => (
            <li key={id} className="grid gap-2 rounded-md border p-3 wrap-anywhere">
              <a
                href={`/admin/feedback/${id}`}
                className="w-fit font-medium underline underline-offset-4"
              >
                {preview}
              </a>
              <p className="text-sm">
                {category} · {status} · <time dateTime={createdAt}>{createdAt.slice(0, 10)}</time>
              </p>
            </li>
          ))}
        </ul>
      )}
      {(cursor || next) && (
        <nav aria-label="Feedback pages" className="flex flex-wrap gap-4">
          {cursor && (
            <a
              className="underline underline-offset-4"
              href={pageLink(category, status, undefined, limit)}
            >
              First page
            </a>
          )}
          {next && (
            <a
              className="underline underline-offset-4"
              href={pageLink(category, status, next, limit)}
            >
              Next page
            </a>
          )}
        </nav>
      )}
    </main>
  );
}
