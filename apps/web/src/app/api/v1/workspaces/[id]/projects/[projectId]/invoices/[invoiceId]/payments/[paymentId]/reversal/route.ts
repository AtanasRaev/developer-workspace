import {
  InvoicePaymentIdParams,
  InvoicePaymentReversalItem,
  ReverseInvoicePaymentInput,
} from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { reverseInvoicePayment } from "@/modules/invoices";

const route =
  "/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/payments/[paymentId]/reversal";

export const POST = apiHandler({
  route,
  auth: true,
  params: InvoicePaymentIdParams,
  body: ReverseInvoicePaymentInput,
  response: InvoicePaymentReversalItem,
  async handle({ principal, params: { id: workspaceId, projectId, invoiceId, paymentId } }) {
    return {
      data: await reverseInvoicePayment(
        principal,
        { workspaceId, projectId },
        invoiceId,
        paymentId,
      ),
    };
  },
});

export const { GET, HEAD, OPTIONS, PATCH, PUT, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, POST",
);
