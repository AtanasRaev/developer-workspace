import { redirect } from "next/navigation";
import { requirePageSession } from "@/lib/page-session";
import { checkInvoiceProject } from "@/modules/invoices";
import { loadProjectPage } from "../../page-data";

export default async function InvoicesPage({
  params,
}: {
  params: Promise<{ workspaceId: string; projectId: string }>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const scope = await params;
  await loadProjectPage(() => checkInvoiceProject(principal, scope));
  // The workspace list has its own cursor. Old bookmarks start at the first page.
  redirect(`/app/workspaces/${scope.workspaceId}/invoices?projectId=${scope.projectId}`);
}
