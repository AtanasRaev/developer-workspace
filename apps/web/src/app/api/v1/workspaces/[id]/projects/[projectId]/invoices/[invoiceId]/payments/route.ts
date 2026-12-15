import { InvoiceIdParams, InvoicePaymentItem, RecordInvoicePaymentInput } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { recordInvoicePayment } from "@/modules/invoices";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/payments";

export const POST = apiHandler({
  route,
  auth: true,
  params: InvoiceIdParams,
  body: RecordInvoicePaymentInput,
  response: InvoicePaymentItem,
  successStatus: 201,
  async handle({ principal, params: { id: workspaceId, projectId, invoiceId }, body }) {
    return {
      data: await recordInvoicePayment(principal, { workspaceId, projectId }, invoiceId, body),
    };
  },
});

export const { GET, HEAD, OPTIONS, PATCH, PUT, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, POST",
);
