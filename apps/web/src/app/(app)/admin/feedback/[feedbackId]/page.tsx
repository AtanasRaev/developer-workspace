import { PageHead } from "@/components/app/shell/page-head";

import { FeedbackParams } from "@devws/contracts";
import { notFound } from "next/navigation";
import { withPageErrors } from "@/lib/page-errors";
import { getAdminFeedback } from "@/modules/feedback/queries";
import { requireAdminPage } from "../../require-admin-page";
import { TriageForm } from "./triage-form";

export const metadata = { title: "Feedback details · DevAxis" };

export default async function FeedbackDetailPage({
  params,
}: {
  params: Promise<{ feedbackId: string }>;
}) {
  await requireAdminPage();
  const parsed = FeedbackParams.safeParse(await params);
  if (!parsed.success) notFound();
  const item = await withPageErrors(() => getAdminFeedback(parsed.data.feedbackId));
  if (!item) notFound();

  return (
    <main id="main-content" tabIndex={-1} className="grid gap-5 wrap-anywhere">
      <PageHead
        title="Details"
        parent={{ href: "/admin/feedback", label: "Feedback", icon: "feedback" }}
      />
      <h1 className="text-2xl font-semibold">Feedback details</h1>
      <dl className="grid gap-2">
        <div>
          <dt className="font-medium">Category</dt>
          <dd>{item.category}</dd>
        </div>
        <div>
          <dt className="font-medium">Submitter</dt>
          <dd>
            {item.user.name} · {item.user.email} · {item.user.id}
          </dd>
        </div>
        <div>
          <dt className="font-medium">Submitted</dt>
          <dd>
            <time dateTime={item.createdAt}>
              {item.createdAt.replace("T", " ").slice(0, 16)} UTC
            </time>
          </dd>
        </div>
        {item.pagePath && (
          <div>
            <dt className="font-medium">Page path</dt>
            <dd>{item.pagePath}</dd>
          </div>
        )}
        {item.appVersion && (
          <div>
            <dt className="font-medium">App version</dt>
            <dd>{item.appVersion}</dd>
          </div>
        )}
        <div>
          <dt className="font-medium">Message</dt>
          <dd className="whitespace-pre-wrap">{item.message}</dd>
        </div>
      </dl>
      <TriageForm
        key={item.id}
        item={{
          id: item.id,
          status: item.status,
          adminNote: item.adminNote,
          updatedAt: item.updatedAt,
        }}
      />
    </main>
  );
}
