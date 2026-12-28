import {
  DiscardInvoiceInput,
  INVOICE_PATCH_MAX_BODY_BYTES,
  InvoiceDetailItem,
  PatchInvoiceInput,
  InvoiceIdItem,
  InvoiceIdParams,
  InvoiceItem,
} from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { discardInvoice, patchInvoice, getInvoiceDetail } from "@/modules/invoices";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]";

export const GET = apiHandler({
  route,
  auth: true,
  params: InvoiceIdParams,
  response: InvoiceDetailItem,
  async handle({ principal, params: { id: workspaceId, projectId, invoiceId } }) {
    return { data: await getInvoiceDetail(principal, { workspaceId, projectId }, invoiceId) };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  params: InvoiceIdParams,
  body: PatchInvoiceInput,
  maxBodyBytes: INVOICE_PATCH_MAX_BODY_BYTES,
  response: InvoiceItem,
  async handle({ principal, body, params: { id: workspaceId, projectId, invoiceId } }) {
    return { data: await patchInvoice(principal, { workspaceId, projectId }, invoiceId, body) };
  },
});

export const DELETE = apiHandler({
  route,
  auth: true,
  params: InvoiceIdParams,
  body: DiscardInvoiceInput,
  response: InvoiceIdItem,
  async handle({ principal, params: { id: workspaceId, projectId, invoiceId } }) {
    return { data: await discardInvoice(principal, { workspaceId, projectId }, invoiceId) };
  },
});

export const { OPTIONS, POST, PUT } = getExplicitRouteFallbackHandlers(
  route,
  "GET, HEAD, OPTIONS, PATCH, DELETE",
);
