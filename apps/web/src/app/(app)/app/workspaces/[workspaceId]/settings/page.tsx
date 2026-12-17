import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { requireWorkspaceExportAccess } from "@/modules/data-export";
import { getWorkspaceDetail } from "@/modules/workspaces/queries";

export const metadata: Metadata = { title: "Workspace settings · Developer Workspace" };

export default async function WorkspaceSettingsPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const principal = await requirePageSession();
  const { workspaceId: requestedId } = await params;
  const { id: workspaceId, name } = await withPageErrors(() =>
    requireWorkspaceExportAccess(principal, requestedId)
      .then((access) => getWorkspaceDetail(access))
      .catch((error: unknown) => {
        if (
          error instanceof ApiError &&
          ["FORBIDDEN", "WORKSPACE_NOT_FOUND"].includes(error.code)
        ) {
          notFound();
        }
        throw error;
      }),
  );
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Workspace settings</h1>
        <p className="wrap-anywhere text-muted-foreground">{name}</p>
      </div>
      <section
        aria-labelledby="workspace-export-heading"
        className="grid justify-items-start gap-3"
      >
        <h2 id="workspace-export-heading" className="text-lg font-semibold">
          Export
        </h2>
        <p>
          The ZIP file contains projects, tasks, time entries, clients, rates, budgets, invoices,
          payments, member names and roles, GitHub links, and your Herdr links in this workspace.
        </p>
        <p>The download limit is 4 MB or 20,000 records. The file contains private data.</p>
        <a
          href={`/api/v1/workspaces/${workspaceId}/export.zip`}
          className={buttonVariants({ variant: "outline" })}
        >
          Download workspace export
        </a>
      </section>
    </main>
  );
}
