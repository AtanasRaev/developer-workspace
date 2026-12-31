import { apiFetch } from "@/lib/api/client";
import type { InvoiceItem, InvoicePaymentSummary } from "@devws/contracts";
import type { Outcome } from "../projects/send-change";

export type Detail = InvoiceItem & { payments: InvoicePaymentSummary | null };
export function snapshot(invoice: InvoiceItem) {
  return {
    dueDate: invoice.dueDate,
    lines: invoice.lines.map(({ sourceEntryId, text }) => ({ sourceEntryId, text })),
  };
}

export async function checkInvoice(
  endpoint: string,
  id: string,
): Promise<Outcome<{ invoice: Detail }>> {
  try {
    const response = await apiFetch(endpoint, {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 401) return { kind: "expired" };
    if (response.status === 403) return { kind: "denied" };
    const body = await response.json();
    if (response.status === 404) {
      if (body?.error?.code === "NOT_FOUND")
        return {
          kind: "refused",
          message: "This invoice is no longer available. Check the invoice list.",
        };
      return { kind: "denied" };
    }
    const invoice: Detail = body?.data;
    if (
      response.ok &&
      invoice?.id === id &&
      Array.isArray(invoice.lines) &&
      (invoice.number === null || Array.isArray(invoice.payments?.history))
    )
      return { kind: "confirmed", invoice };
  } catch {
    /* A read error cannot tell us whether a write succeeded. */
  }
  return { kind: "unknown", message: "Could not check the invoice. Check again." };
}
