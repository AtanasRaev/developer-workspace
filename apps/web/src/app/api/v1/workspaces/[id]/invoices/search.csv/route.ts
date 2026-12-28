import { ExportWorkspaceInvoicesInput, WorkspaceIdParams } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { invoiceCsv } from "@/modules/finance/csv";
import { invoicesForExport } from "@/modules/invoices/search";

const route = "/api/v1/workspaces/[id]/invoices/search.csv";

export const POST = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: WorkspaceIdParams,
  body: ExportWorkspaceInvoicesInput,
  async handle({ principal, params, body }) {
    return invoiceCsv(await invoicesForExport(principal, params.id, body));
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
