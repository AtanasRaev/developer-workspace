import { InvoiceListQuery, InvoicePicker, ProjectIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getInvoicePicker } from "@/modules/invoices";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/invoices/eligible-entries";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  query: InvoiceListQuery,
  response: InvoicePicker,
  async handle({ principal, params: { id: workspaceId, projectId }, query }) {
    return { data: await getInvoicePicker(principal, { workspaceId, projectId }, query.after) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
