import "server-only";
import type { ProjectBudgets, ProjectBudgetsQuery, ProjectCurrency } from "@devws/contracts";
import { projectCurrencyMinorUnitDigits } from "@devws/contracts/project-values";
import { Prisma } from "@/generated/prisma/client";
import type { Principal } from "@/modules/workspaces/authorization";
import { budgetUsagePercent } from "./development-cost-report";
import { ownerRead } from "./owner-read";
import { groupByProject, reportProjects } from "./report-projects";
import { formatMinorUnits, parseDecimalUnits, roundEarningsMinorUnits } from "./summary-totals";

type Row = { projectId: string; currency: ProjectCurrency | null; seconds: bigint; units: string };

export function getProjectBudgets(
  principal: Principal,
  id: string,
  { projectId }: ProjectBudgetsQuery,
): Promise<ProjectBudgets> {
  return ownerRead(principal, id, async (db, workspaceId) => {
    const projects = await reportProjects(db, workspaceId, {
      id: projectId,
      budgetAmount: { not: null },
    });
    if (!projects.length) return { projects: [] };
    // Subtract priced time from all billable time, including entries without segments.
    const rows = await db.$queryRaw<Row[]>`
     WITH work AS NOT MATERIALIZED (
       SELECT id,"projectId","startsAt","endsAt" FROM "TimeEntry"
       WHERE "workspaceId"=${workspaceId}::uuid AND billable IS TRUE
         ${projectId ? Prisma.sql`AND "projectId"=${projectId}::uuid` : Prisma.sql`AND "projectId" IN (SELECT id FROM "Project" WHERE "workspaceId"=${workspaceId}::uuid AND "budgetAmount" IS NOT NULL)`}
     ), prices AS (
       SELECT e."projectId",s.currency,s."rateAmount",
         extract(epoch FROM least(e."endsAt",s."endsAt")-greatest(e."startsAt",s."startsAt"))::bigint AS seconds
       FROM work e JOIN "TimeEntryPriceSegment" s ON s."workspaceId"=${workspaceId}::uuid AND s."entryId"=e.id
         AND s."startsAt"<e."endsAt" AND s."endsAt">e."startsAt" AND s.currency IS NOT NULL
     )
     SELECT "projectId",null AS currency,extract(epoch FROM sum("endsAt"-"startsAt"))::bigint AS seconds,'0' AS units
     FROM work GROUP BY "projectId"
     UNION ALL
     SELECT "projectId",currency,sum(seconds)::bigint,trunc(sum(seconds*"rateAmount")*10000)::text
     FROM prices GROUP BY "projectId",currency ORDER BY currency`;
    const byProject = groupByProject(rows);
    return {
      projects: projects.map(({ project, budgetAmount, budgetCurrency }) => {
        const currency = budgetCurrency!;
        const budget = parseDecimalUnits(
          budgetAmount!.toString(),
          projectCurrencyMinorUnitDigits(currency),
        );
        let used = 0n,
          unrated = 0n;
        const otherCurrencies = [];
        for (const row of byProject.get(project.projectId) ?? []) {
          if (!row.currency) {
            unrated += row.seconds;
            continue;
          }
          unrated -= row.seconds;
          const units = roundEarningsMinorUnits(BigInt(row.units), row.currency);
          if (row.currency === currency) used = units;
          else
            otherCurrencies.push({
              currency: row.currency,
              amount: formatMinorUnits(units, row.currency),
            });
        }
        return {
          ...project,
          budget: { currency, amount: formatMinorUnits(budget, currency) },
          used: formatMinorUnits(used, currency),
          remaining: formatMinorUnits(budget - used, currency),
          usagePercent: budgetUsagePercent(used, budget),
          otherCurrencies,
          unratedSeconds: Number(unrated),
        };
      }),
    };
  });
}
