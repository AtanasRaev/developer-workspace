import "server-only";
import type { InvoicePaymentSummary, RecordInvoicePaymentInput } from "@devws/contracts";
import { projectCurrencyMinorUnitDigits } from "@devws/contracts/project-values";
import type {
  Invoice,
  InvoicePayment,
  InvoicePaymentReversal,
  Prisma,
} from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { formatMinorUnits, parseDecimalUnits } from "@/modules/finance/summary-totals";
import { invoiceClock, isPastDueDate } from "./clock";

type PayableInvoice = Pick<
  Invoice,
  "id" | "workspaceId" | "currency" | "total" | "finalizedAt" | "dueDate"
>;

const paymentAmountError = { path: ["amount"], code: "invalid_payment_amount" };

function scope(invoice: PayableInvoice) {
  return { workspaceId: invoice.workspaceId, invoiceId: invoice.id };
}

function toUnits(amount: Prisma.Decimal, invoice: PayableInvoice) {
  return parseDecimalUnits(amount.toFixed(), projectCurrencyMinorUnitDigits(invoice.currency));
}

function paymentItem(payment: InvoicePayment, invoice: PayableInvoice) {
  return {
    id: payment.id,
    kind: "payment" as const,
    amount: formatMinorUnits(toUnits(payment.amount, invoice), invoice.currency),
    paymentDate: payment.paymentDate.toISOString().slice(0, 10),
    recordedAt: payment.recordedAt.toISOString(),
  };
}

function reversalItem(
  reversal: InvoicePaymentReversal,
  payment: InvoicePayment,
  invoice: PayableInvoice,
) {
  return {
    id: reversal.id,
    kind: "reversal" as const,
    paymentId: payment.id,
    amount: formatMinorUnits(toUnits(payment.amount, invoice), invoice.currency),
    recordedAt: reversal.recordedAt.toISOString(),
  };
}

export async function readInvoicePayments(
  db: Prisma.TransactionClient,
  invoice: PayableInvoice,
  userId: string,
): Promise<InvoicePaymentSummary | null> {
  if (!invoice.finalizedAt) return null;
  const rows = await db.invoicePayment.findMany({
    where: scope(invoice),
    include: { reversal: true },
    orderBy: [{ recordedAt: "asc" }, { id: "asc" }],
  });
  const history: InvoicePaymentSummary["history"] = [];
  let netPaid = 0n;
  for (const payment of rows) {
    history.push(paymentItem(payment, invoice));
    if (payment.reversal) {
      history.push(reversalItem(payment.reversal, payment, invoice));
    } else {
      netPaid += toUnits(payment.amount, invoice);
    }
  }
  history.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
  const outstanding = toUnits(invoice.total, invoice) - netPaid;
  return {
    netPaid: formatMinorUnits(netPaid, invoice.currency),
    outstanding: formatMinorUnits(outstanding, invoice.currency),
    status: outstanding === 0n ? "paid" : netPaid === 0n ? "unpaid" : "partially_paid",
    overdue:
      outstanding > 0n &&
      invoice.dueDate !== null &&
      isPastDueDate(invoice.dueDate, await invoiceClock(db, userId, "read")),
    history,
  };
}

// The caller checks finalization and holds the workspace and invoice locks through commit.
export async function saveInvoicePayment(
  db: Prisma.TransactionClient,
  invoice: PayableInvoice,
  input: RecordInvoicePaymentInput,
) {
  const digits = projectCurrencyMinorUnitDigits(invoice.currency);
  const [, fraction = ""] = input.amount.split(".");
  if (fraction.length > digits) {
    throw new ApiError("VALIDATION_ERROR", { details: [paymentAmountError] });
  }
  const units = parseDecimalUnits(input.amount, digits);
  if (units <= 0n) {
    throw new ApiError("VALIDATION_ERROR", { details: [paymentAmountError] });
  }

  const key = scope(invoice);
  const saved = await db.invoicePayment.findUnique({
    where: { workspaceId_invoiceId_requestId: { ...key, requestId: input.requestId } },
  });
  const amount = formatMinorUnits(units, invoice.currency);
  if (saved) {
    const item = paymentItem(saved, invoice);
    if (item.amount !== amount || item.paymentDate !== input.paymentDate) {
      throw new ApiError("CONFLICT");
    }
    return item;
  }

  const { _sum } = await db.invoicePayment.aggregate({
    where: { ...key, reversal: null },
    _sum: { amount: true },
  });
  const paid = _sum.amount ? toUnits(_sum.amount, invoice) : 0n;
  if (units > toUnits(invoice.total, invoice) - paid) {
    throw new ApiError("CONFLICT", {
      details: [{ path: ["amount"], code: "overpayment" }],
    });
  }

  const payment = await db.invoicePayment.create({
    data: {
      ...key,
      requestId: input.requestId,
      amount,
      paymentDate: new Date(`${input.paymentDate}T00:00:00.000Z`),
    },
  });
  return paymentItem(payment, invoice);
}

// Only original payments can be targets. A retry returns the saved reversal.
export async function saveInvoicePaymentReversal(
  db: Prisma.TransactionClient,
  invoice: PayableInvoice,
  paymentId: string,
) {
  const key = scope(invoice);
  const payment = await db.invoicePayment.findUnique({
    where: { workspaceId_invoiceId_id: { ...key, id: paymentId } },
    include: { reversal: true },
  });
  if (!payment) throw new ApiError("NOT_FOUND");
  const reversal =
    payment.reversal ?? (await db.invoicePaymentReversal.create({ data: { ...key, paymentId } }));
  return reversalItem(reversal, payment, invoice);
}
