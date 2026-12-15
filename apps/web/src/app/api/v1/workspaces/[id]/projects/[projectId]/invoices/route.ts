import {
  INVOICE_CREATE_MAX_BODY_BYTES,
  CreateInvoiceInput,
  InvoiceItem,
  InvoiceListItem,
  InvoiceListQuery,
  ProjectIdParams,
} from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { createInvoice, listInvoices } from "@/modules/invoices";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/invoices";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  query: InvoiceListQuery,
  response: InvoiceListItem.array(),
  async handle({ principal, params: { id: workspaceId, projectId }, query }) {
    const { items, pagination } = await listInvoices(
      principal,
      { workspaceId, projectId },
      query.after,
    );
    return { data: items, pagination };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  body: CreateInvoiceInput,
  maxBodyBytes: INVOICE_CREATE_MAX_BODY_BYTES,
  response: InvoiceItem,
  successStatus: 201,
  async handle({ principal, params: { id: workspaceId, projectId }, body }) {
    return { data: await createInvoice(principal, { workspaceId, projectId }, body) };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
