import type { CreateInvoiceInput, InvoiceItem } from "@devws/contracts";
import { isId } from "../directory-read";
import { sendChange } from "../projects/send-change";
import { readIssueCode } from "../resource-mutation";

type Action = "update" | "discard" | "finalize" | "payment" | "reversal";

export function change(
  endpoint: string,
  invoice: InvoiceItem,
  action: Action,
  body: object,
  paymentId?: string,
) {
  const payment = action === "payment" || action === "reversal";
  const path =
    endpoint + (paymentId ? "/payments/" + paymentId + "/reversal" : payment ? "/payments" : "");
  return sendChange<{ draft?: InvoiceItem; paymentId?: string }>(
    path,
    payment ? "POST" : action === "discard" ? "DELETE" : "PATCH",
    body,
    "The result is unknown. Check the invoice before you try again.",
    async (response) => {
      if (response.ok) {
        const { data } = await response.json();
        if (!data?.id) return;
        if (payment) {
          if (data.kind !== action || (paymentId && data.paymentId !== paymentId)) return;
          return { kind: "confirmed", paymentId: paymentId ?? data.id };
        } else {
          if (data.id !== invoice.id) return;
          if (action === "update") {
            if (
              data.number !== null ||
              !Array.isArray(data.lines) ||
              data.lines.length !== invoice.lines.length
            )
              return;
            return { kind: "confirmed", draft: data };
          }
          if (action === "finalize" && !data.number) return;
        }
        return { kind: "confirmed" };
      }
      if (response.status === 404 && (await response.clone().json()).error?.code === "NOT_FOUND")
        return {
          kind: "refused",
          conflict: true,
          message: "This invoice or payment is no longer available. Check the invoice list.",
        };
      if (response.status !== 409) return;
      const code = await readIssueCode(response);
      if (!payment && code === "due_date_past")
        return {
          kind: "refused",
          field: "dueDate",
          message:
            "The due date is before today in your account time zone. Change or remove the due date.",
        };
      if (action === "payment" && code === "overpayment")
        return {
          kind: "refused",
          conflict: true,
          message: "The amount exceeds the open balance. Check the payments.",
        };
      return {
        kind: "refused",
        conflict: true,
        message: payment
          ? "The invoice or payment request changed. Check the payments."
          : code === "invoice_changed"
            ? "The saved draft differs from the version you saw. Check the saved values."
            : "The invoice changed elsewhere. Check whether it is final.",
      };
    },
  );
}

export function createDraft(endpoint: string, input: CreateInvoiceInput) {
  return sendChange<{ id: string }>(
    endpoint,
    "POST",
    input,
    "The result is unknown. Check the drafts before you try again.",
    async (response) => {
      if (response.status === 409)
        return {
          kind: "refused",
          conflict: true,
          message:
            "The project client or the available entries changed. Check the selection before you try again.",
        };
      if (response.status === 201) {
        const { data } = await response.json();
        if (
          isId(data?.id) &&
          data.number === null &&
          data.clientId === input.clientId &&
          data.lines?.length === input.entryIds.length
        )
          return { kind: "confirmed", id: data.id };
      }
    },
  );
}
