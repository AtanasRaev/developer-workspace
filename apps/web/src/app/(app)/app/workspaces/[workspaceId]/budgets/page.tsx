import { ProjectCurrency } from "@devws/contracts/project-values";
import { notFound } from "next/navigation";
import { historyLabels } from "@/components/app/herdr-labels";
import { ApiError } from "@/lib/api/errors";
import { requirePageSession } from "@/lib/page-session";
import { ownerRead } from "@/modules/finance/owner-read";
import { getProjectBudgets } from "@/modules/finance/project-budgets";
import { getPageMe } from "@/modules/identity/me";
import { projectDisplay, projectDisplaySelect } from "@/modules/projects/display";
import { FinanceHeader } from "../finance-header";
import { loadProjectPage } from "../projects/page-data";
import { Budgets } from "./budgets";

export const metadata = { title: "Budgets · DevAxis" };

export default async function BudgetPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ currency?: string | string[] }>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId } = await params;
  const path = "/app/workspaces/" + workspaceId;
  const filter = ProjectCurrency.optional().safeParse((await searchParams).currency || undefined);
  if (!filter.success) notFound();
  // Read revisions first. A concurrent change must make the write fail.
  const { projects, clients } = await loadProjectPage(() =>
    ownerRead(principal, workspaceId, async (db, id) => ({
      projects: await db.project.findMany({
        where: { workspaceId: id, OR: [{ archivedAt: null }, { budgetAmount: { not: null } }] },
        select: {
          id: true,
          revision: true,
          ...projectDisplaySelect,
          clientId: true,
          archivedAt: true,
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      }),
      clients: await db.client.findMany({
        where: { workspaceId: id },
        select: { id: true, name: true },
      }),
    })),
  );
  const report = await loadProjectPage(async () => {
    try {
      return await getProjectBudgets(principal, workspaceId, {});
    } catch (error) {
      if (error instanceof ApiError && error.code === "DEVELOPMENT_COST_REPORT_LIMIT") return null;
      throw error;
    }
  });
  const me = await loadProjectPage(() => getPageMe(principal));
  const labels = historyLabels(projects.map((p) => ({ ...p, archived: !!p.archivedAt })));
  const names = historyLabels(clients, "client");
  const figures = new Map(report?.projects.map((p) => [p.projectId, p]));
  const rows = projects.map((p) => {
    const totals = figures.get(p.id);
    return {
      id: p.id,
      ...projectDisplay(p),
      label: labels.get(p.id)!,
      revision: p.revision,
      archived: !!p.archivedAt,
      client: p.clientId ? names.get(p.clientId)! : "No client",
      budget: totals?.budget,
      totals,
    };
  });
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-5 text-sm wrap-anywhere"
    >
      <FinanceHeader workspaceId={workspaceId} userId={principal.userId} current="budgets" />
      {report ? (
        <Budgets
          path={path}
          initial={rows}
          currency={filter.data}
          preferred={ProjectCurrency.safeParse(me.preferences.currency).data}
        />
      ) : (
        <p>
          More than 500 projects have budgets. Open{" "}
          <a className="underline" href={path + "/projects"}>
            Projects
          </a>{" "}
          and select a project to check or change its budget.
        </p>
      )}
    </main>
  );
}
