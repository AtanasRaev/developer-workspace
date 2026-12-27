"use client";

import type { InvoicePaymentSummary } from "@devws/contracts";
import {
  projectCurrencyMinorUnitDigits,
  type ProjectCurrency,
} from "@devws/contracts/project-values";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "../resource-mutation";

const statusLabels = { unpaid: "Unpaid", partially_paid: "Partially paid", paid: "Paid" };

export function InvoicePayments({
  summary,
  currency,
  today,
  endpoint,
  pagePath,
}: {
  summary: InvoicePaymentSummary;
  currency: ProjectCurrency;
  today: string;
  endpoint: string;
  pagePath: string;
}) {
  const requestId = useRef<string>(null);
  const [target, setTarget] = useState<{ id: string; amount: string } | null>(null);
  const { issue, pending, blocked, refresh, submit } = useApiMutation(() => undefined);
  const unknown = issue?.kind === "unknown";
  const reversed = new Set(
    summary.history.flatMap((row) => (row.kind === "reversal" ? [row.paymentId] : [])),
  );
  const digits = projectCurrencyMinorUnitDigits(currency);

  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    requestId.current ??= crypto.randomUUID();
    const outcome = await submit(
      "POST",
      endpoint,
      {
        requestId: requestId.current,
        amount: values.get("amount"),
        paymentDate: values.get("paymentDate"),
      },
      "The invoice or the payment request changed. Reload the payments.",
      () => {
        requestId.current = null;
        form.reset();
        refresh();
      },
      (status, code) => {
        if (code === "overpayment") {
          return { kind: "conflict", message: "The amount exceeds the outstanding balance." };
        }
        if (status === 400) {
          return digits === 0
            ? "Enter a positive whole amount and a valid payment date."
            : "Enter a positive amount with up to two decimal places and a valid payment date.";
        }
      },
    );
    if (outcome && outcome !== "unknown") requestId.current = null;
  }

  function reverse(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target) return;
    void submit(
      "POST",
      `${endpoint}/${target.id}/reversal`,
      { action: "reverse" },
      "The invoice changed. Reload the payments.",
      () => {
        setTarget(null);
        refresh();
      },
    );
  }

  return (
    <section aria-labelledby="invoice-payments" className="grid gap-4 print:hidden">
      <h2 className="text-xl font-semibold" id="invoice-payments">
        Payments
      </h2>
      <dl className="flex flex-wrap gap-2 text-sm [&>div]:grow">
        <div>
          <dt>Payment status</dt>
          <dd className="font-medium">{statusLabels[summary.status]}</dd>
        </div>
        <div>
          <dt>Net amount paid</dt>
          <dd className="font-medium whitespace-nowrap">
            {summary.netPaid} {currency}
          </dd>
        </div>
        <div>
          <dt>Outstanding balance</dt>
          <dd className="font-medium whitespace-nowrap">
            {summary.outstanding} {currency}
          </dd>
        </div>
      </dl>
      <noscript>{SAVE_NO_SCRIPT}</noscript>
      <MutationFeedback
        issue={issue}
        pending={pending}
        reloadLabel="Reload payments"
        onReload={() => refresh()}
      />
      {summary.status !== "paid" ? (
        <form
          action={pagePath}
          method="post"
          onSubmit={(event) => void record(event)}
          aria-busy={pending}
        >
          <fieldset
            disabled={pending || blocked || target !== null}
            className="flex flex-wrap items-end gap-3"
          >
            <label className="grid gap-1 text-sm">
              Amount ({currency})
              <Input
                name="amount"
                inputMode={digits === 0 ? "numeric" : "decimal"}
                maxLength={31}
                required
                readOnly={unknown}
              />
            </label>
            <label className="grid gap-1 text-sm">
              Payment date (UTC)
              <Input
                name="paymentDate"
                type="date"
                defaultValue={today}
                required
                readOnly={unknown}
              />
            </label>
            <Button type="submit">{unknown && !target ? "Retry payment" : "Record payment"}</Button>
          </fieldset>
        </form>
      ) : null}
      <h3 className="font-medium">Payment history</h3>
      {summary.history.length === 0 ? (
        <p className="text-sm">No payments recorded.</p>
      ) : (
        <ol className="grid gap-2 text-sm">
          {summary.history.map((row) => (
            <li key={row.id} className="grid gap-1 rounded-lg border p-3">
              <p className="font-medium">
                {row.kind === "payment" ? "Payment" : "Reversal"}{" "}
                <span className="whitespace-nowrap">
                  {row.kind === "reversal" ? "−" : ""}
                  {row.amount} {currency}
                </span>
              </p>
              {row.kind === "payment" ? (
                <p>
                  Payment date{" "}
                  <time className="whitespace-nowrap" dateTime={row.paymentDate}>
                    {row.paymentDate}
                  </time>
                </p>
              ) : null}
              <p>
                Recorded{" "}
                <time className="whitespace-nowrap" dateTime={row.recordedAt}>
                  {row.recordedAt.replace("T", " ")}
                </time>
              </p>
              {row.kind === "payment" && reversed.has(row.id) ? <p>Reversed</p> : null}
              {row.kind === "payment" && !reversed.has(row.id) && target?.id !== row.id ? (
                <Button
                  type="button"
                  className="w-fit"
                  variant="outline"
                  disabled={pending || blocked || unknown || target !== null}
                  onClick={() => setTarget(row)}
                >
                  Reverse payment
                </Button>
              ) : null}
              {target?.id === row.id ? (
                <form
                  action={pagePath}
                  method="post"
                  className="grid gap-2"
                  onSubmit={reverse}
                  aria-busy={pending}
                >
                  <p>
                    Reverse the full payment of{" "}
                    <span className="whitespace-nowrap">
                      {target.amount} {currency}
                    </span>
                    ?
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" disabled={pending || blocked}>
                      {unknown ? "Retry reversal" : "Confirm reversal"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending || unknown}
                      onClick={() => setTarget(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </form>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
