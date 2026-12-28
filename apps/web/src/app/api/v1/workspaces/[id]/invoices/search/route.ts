import {
  WorkspaceInvoices,
  SearchWorkspaceInvoicesInput,
  WorkspaceIdParams,
} from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { searchWorkspaceInvoices } from "@/modules/invoices/search";

const route = "/api/v1/workspaces/[id]/invoices/search";

export const POST = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: WorkspaceIdParams,
  body: SearchWorkspaceInvoicesInput,
  response: WorkspaceInvoices,
  async handle({ principal, params, body }) {
    return { data: await searchWorkspaceInvoices(principal, params.id, body) };
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
