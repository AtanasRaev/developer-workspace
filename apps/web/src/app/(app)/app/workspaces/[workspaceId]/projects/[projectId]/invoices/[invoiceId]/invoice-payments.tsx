import type { InvoicePaymentSummary, RecordInvoicePaymentInput } from "@devws/contracts";
import { projectCurrencyMinorUnitDigits } from "@devws/contracts/project-values";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFinanceDenial, SavedNotice } from "@/components/app/finance-feedback";
import { change } from "@/components/app/invoices/invoice-change";
import { checkInvoice, type Detail } from "@/components/app/invoices/invoice-read";
import { useLeaveWarning } from "@/components/app/work-history/use-leave-warning";
import { InvoiceDialog } from "./invoice-dialog";
import { WorkTime } from "./invoice-document";

type Payment = Extract<InvoicePaymentSummary["history"][number], { kind: "payment" }>;
const labels = { unpaid: "Unpaid", partially_paid: "Partially paid", paid: "Paid" };
const warning =
  "You will lose the payment values. Check the history before you record a payment again.";
export function InvoicePayments({
  initial,
  endpoint,
  zone,
  today,
  ready,
}: {
  ready: boolean;
  initial: Detail;
  endpoint: string;
  zone: string;
  today: string;
}) {
  const { currency } = initial;
  const whole = projectCurrencyMinorUnitDigits(currency) === 0;
  const [summary, setSummary] = useState(initial.payments);
  const [notice, setNotice] = useState<{ message: string } | null>(null);
  const [issue, setIssue] = useState<{ message: string } | null>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const [target, setTarget] = useState<"record" | Payment | null>(null);
  const [pending, setPending] = useState(false);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const busy = useRef(false);
  const [attempt, setAttempt] = useState<{
    body: RecordInvoicePaymentInput;
    unknown: boolean;
  } | null>(null);
  const retry = attempt?.unknown ?? false;
  const modal = useRef<HTMLDialogElement>(null);
  const deny = useFinanceDenial("invoice");
  const dirty = target === "record" && (!!amount || date !== today);
  useLeaveWarning(dirty, warning);
  useLayoutEffect(() => {
    if (!pending && issue) alert.current?.focus();
  }, [pending, issue]);
  const reversed = new Set(
    summary?.history.flatMap((r) => (r.kind === "reversal" ? [r.paymentId] : [])),
  );
  function close() {
    setTarget(null);
    setAttempt(null);
    setIssue(null);
    setDate(today);
    setAmount("");
  }
  async function refresh() {
    const result = await checkInvoice(endpoint, initial.id);
    if (result.kind === "denied" || result.kind === "expired") {
      deny(result.kind);
      return null;
    }
    const current = result.kind === "confirmed" ? result.invoice.payments : null;
    setSummary(current);
    return current;
  }
  async function record() {
    const previous = attempt?.body;
    const body =
      previous && (retry || (previous.amount === amount && previous.paymentDate === date))
        ? previous
        : { requestId: crypto.randomUUID(), amount, paymentDate: date };
    const result = await change(endpoint, initial, "payment", body);
    if (result.kind === "unknown" || result.kind === "refused") {
      // Only overpayment proves that the server did not find this request ID.
      const overpayment = result.kind === "refused" && result.field === "amount";
      setAttempt({ body, unknown: result.kind === "unknown" || (retry && !overpayment) });
    }
    return result;
  }
  async function submit() {
    if (busy.current || !target) return;
    busy.current = true;
    setPending(true);
    setNotice(null);
    try {
      if (target === "record") {
        if (
          !/^(?:0|[1-9][0-9]{0,27})(?:\.[0-9]{1,2})?$/.test(amount) ||
          !/[1-9]/.test(amount) ||
          (whole && amount.includes("."))
        ) {
          setIssue({
            message: whole
              ? "Enter a positive whole amount."
              : "Enter a positive amount with up to two decimal places.",
          });
          return;
        }
      } else {
        const latest = await refresh();
        if (!latest) {
          setIssue({ message: "Could not check the payment. Try again." });
          return;
        }
        if (latest.history.some((row) => row.kind === "reversal" && row.paymentId === target.id)) {
          close();
          setNotice({ message: "This payment is already reversed." });
          return;
        }
      }
      const result =
        target === "record"
          ? await record()
          : await change(endpoint, initial, "reversal", { action: "reverse" }, target.id);
      if (result.kind === "expired" || result.kind === "denied") return deny(result.kind);
      let latest = null;
      if (result.kind !== "refused" || result.conflict) {
        setSummary(null);
        latest = await refresh();
      }
      if (result.kind !== "confirmed") {
        setIssue({ message: result.message });
        return;
      }
      const reversedPayment = latest?.history.some(
        (row) => row.kind === "reversal" && row.paymentId === result.paymentId,
      );
      close();
      setNotice({
        message:
          target !== "record"
            ? "Payment reversed in full."
            : reversedPayment
              ? "Payment recorded and already reversed."
              : "Payment recorded.",
      });
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <section aria-label="Payments" className="grid min-w-0 grid-cols-1 gap-4 print:hidden">
      <dl className="grid grid-cols-2 gap-3 rounded-xl border bg-card p-4 tabular-nums lg:grid-cols-4 [&_dd]:font-semibold">
        <div>
          <dt>Status</dt>
          <dd>{summary ? labels[summary.status] : "Unknown"}</dd>
          {summary?.overdue && <dd className="text-destructive">Overdue</dd>}
        </div>
        <div>
          <dt>Total</dt>
          <dd>
            {initial.total} {currency}
          </dd>
        </div>
        <div>
          <dt>Paid amount</dt>
          <dd>{summary ? summary.netPaid + " " + currency : "Unknown"}</dd>
        </div>
        <div>
          <dt>Open balance</dt>
          <dd>{summary ? summary.outstanding + " " + currency : "Unknown"}</dd>
        </div>
      </dl>
      {notice && <SavedNotice result={notice}>{notice.message}</SavedNotice>}
      {!summary && (
        <p>
          Payment details are unknown.{" "}
          <a className="underline" href="">
            Check again
          </a>
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 ref={historyHeading} tabIndex={-1} className="font-semibold">
          Payment history
        </h3>
        {summary && summary.status !== "paid" && (
          <Button
            ref={target === "record" ? opener : undefined}
            disabled={!ready}
            onClick={() => setTarget("record")}
          >
            Record payment
          </Button>
        )}
      </div>
      {summary &&
        (summary.history.length === 0 ? (
          <p>No payments recorded.</p>
        ) : (
          <ol className="divide-y rounded-xl border bg-card">
            {summary.history.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-3 p-4">
                <div className="grid grow gap-1">
                  <p className="font-medium">
                    {row.kind === "payment" ? "Payment " : "Reversal −"}
                    {row.amount} {currency}
                  </p>
                  {row.kind === "payment" && (
                    <p>
                      Received{" "}
                      <time dateTime={row.paymentDate} className="whitespace-nowrap">
                        {row.paymentDate}
                      </time>
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Recorded <WorkTime value={row.recordedAt} zone={zone} /> ({zone}) · Payment{" "}
                    {(row.kind === "payment" ? row.id : row.paymentId).slice(-8)}
                  </p>
                </div>
                {row.kind === "payment" &&
                  (reversed.has(row.id) ? (
                    <strong>Reversed</strong>
                  ) : (
                    <Button
                      ref={
                        target && target !== "record" && target.id === row.id ? opener : undefined
                      }
                      disabled={!ready}
                      variant="outline"
                      onClick={() => setTarget(row)}
                    >
                      Reverse payment
                    </Button>
                  ))}
              </li>
            ))}
          </ol>
        ))}
      {target && (
        <InvoiceDialog
          modal={modal}
          title={target === "record" ? "Record payment" : "Reverse payment?"}
          label={
            target !== "record" ? "Confirm reversal" : retry ? "Retry payment" : "Confirm payment"
          }
          pending={pending}
          dismiss={() => {
            if (dirty && !window.confirm(warning)) return;
            modal.current?.close();
            (opener.current ?? historyHeading.current)?.focus();
            close();
          }}
          submit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <p>
            INV-{initial.number} · <bdi>{initial.clientName}</bdi>
          </p>
          {target === "record" ? (
            <>
              <p>Open balance · {summary ? summary.outstanding + " " + currency : "Unknown"}</p>
              <label className="grid gap-1">
                Amount ({currency})
                <Input
                  inputMode={whole ? "numeric" : "decimal"}
                  required
                  maxLength={31}
                  disabled={pending}
                  readOnly={retry}
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder={summary?.outstanding}
                />
              </label>
              <label className="grid gap-1">
                Date received
                <Input
                  type="date"
                  min="0001-01-01"
                  max="9999-12-31"
                  required
                  disabled={pending}
                  readOnly={retry}
                  value={date}
                  onChange={(event) => setDate(event.target.value)}
                />
              </label>
              <p>Record money already received. You can only reverse a payment in full.</p>
            </>
          ) : (
            <p>
              Reverse the full payment of {target.amount} {currency} received on{" "}
              {target.paymentDate} (payment {target.id.slice(-8)})?
            </p>
          )}
          {issue && (
            <p role="alert" ref={alert} tabIndex={-1}>
              {issue.message}{" "}
              {retry &&
                "The payment may already be recorded. Select Retry payment to send the same request again. Check the history before you start another payment."}
            </p>
          )}
        </InvoiceDialog>
      )}
    </section>
  );
}
