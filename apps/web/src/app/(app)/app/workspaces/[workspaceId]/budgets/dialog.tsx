import {
  ProjectCurrency,
  projectCurrencyMinorUnitDigits,
  SUPPORTED_PROJECT_CURRENCIES,
} from "@devws/contracts/project-values";
import { type FormEvent, useContext, useEffect, useRef, useState } from "react";
import { ChangeDialog } from "@/components/app/projects/change-dialog";
import { change } from "@/components/app/projects/change";
import { useLeaveWarning } from "@/components/app/work-history/use-leave-warning";
import { AccessDenied } from "@/components/app/workspace-access";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import type { Row } from "./budgets";

function validAmount(amount: string, currency: ProjectCurrency) {
  if (!projectCurrencyMinorUnitDigits(currency)) return /^[1-9]\d{0,14}$/.test(amount);
  return /^(0|[1-9]\d{0,14})(\.\d{1,2})?$/.test(amount) && /[1-9]/.test(amount);
}

export function BudgetDialog({
  row,
  remove,
  api,
  preferred,
  close,
  saved,
}: {
  row: Row;
  remove: boolean;
  api: string;
  preferred?: ProjectCurrency;
  close: () => void;
  saved: (row: Row) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const deny = useContext(AccessDenied);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState<{ message: string; blocked?: boolean }>();
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    alert.current?.focus();
  }, [issue]);
  const original = row.budget?.amount ?? "";
  const code = row.budget?.currency ?? preferred ?? "";
  const [amount, setAmount] = useState(original);
  const [currency, setCurrency] = useState<string>(code);
  const dirty = amount !== original || currency !== code;
  useLeaveWarning(dirty && !issue?.blocked, "The unsaved budget will be lost.");
  const action = remove ? "Remove budget" : row.budget ? "Change budget" : "Set budget";
  function dismiss() {
    if (dirty && !issue?.blocked && !window.confirm("Discard the unsaved budget?")) return;
    modal.current?.close();
    close();
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || issue?.blocked) return;
    const parsed = ProjectCurrency.safeParse(currency);
    const value = amount.trim();
    let budget;
    if (!remove) {
      if (!parsed.success || !validAmount(value, parsed.data)) {
        setIssue({ message: "Check the budget currency and amount. Use the limits below." });
        return;
      }
      budget = { amount: value, currency: parsed.data };
    }
    setIssue(undefined);
    setPending(true);
    const result = await change(
      api + "/projects",
      { revision: row.revision, budget: budget ?? null },
      row.id,
    );
    if (result.kind === "expired" || result.kind === "denied") {
      const expired = result.kind === "expired";
      const message = expired
        ? "Your session ended."
        : "You no longer have permission to change this budget.";
      deny?.(
        message,
        <main id="main-content">
          <p
            role="alert"
            tabIndex={-1}
            ref={(node) => {
              node?.focus();
            }}
          >
            {message}
          </p>
          <a className="underline" href={expired ? "/sign-in" : "/app"}>
            {expired ? "Sign in" : "Back to overview"}
          </a>
        </main>,
      );
      return;
    }
    if (result.kind !== "confirmed") {
      setPending(false);
      setIssue({
        blocked: true,
        message:
          result.kind === "unknown"
            ? "The server did not confirm the change. Check the budget before you try again."
            : result.message,
      });
      return;
    }
    if (budget && projectCurrencyMinorUnitDigits(budget.currency)) {
      const [whole, fraction = ""] = budget.amount.split(".");
      budget.amount = whole + "." + fraction.padEnd(2, "0");
    }
    modal.current?.close();
    saved({ ...row, budget, revision: result.revision, totals: undefined });
  }
  return (
    <ChangeDialog
      modal={modal}
      pending={pending}
      title={action + " for " + row.label + (remove ? "?" : "")}
      dismiss={dismiss}
      submit={submit}
      label={remove ? action : "Save budget"}
      disabled={issue?.blocked}
      noValidate
    >
      {issue && (
        <div role="alert" tabIndex={-1} ref={alert}>
          {issue.message}{" "}
          {issue.blocked && (
            <a className="underline" href={location.pathname + location.search}>
              Reload budgets
            </a>
          )}
        </div>
      )}
      {remove ? (
        <p>
          Remove {row.budget!.amount} {row.budget!.currency} from this project? Work and invoices
          stay on the project.
        </p>
      ) : (
        <>
          <p id="budget-rules">
            Enter a positive amount with up to 15 digits before the decimal point. Start amounts
            below one with 0. Omit other leading zeros. Use whole amounts for JPY and KRW. For other
            currencies, use up to two decimal places.
          </p>
          <label className="grid gap-1">
            Budget amount
            <Input
              inputMode="decimal"
              aria-describedby="budget-rules"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              disabled={pending}
              readOnly={issue?.blocked}
            />
          </label>
          <label className="grid gap-1">
            Budget currency
            <Select
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              disabled={pending || issue?.blocked}
            >
              <option value="">Select currency</option>
              {SUPPORTED_PROJECT_CURRENCIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </label>
        </>
      )}
    </ChangeDialog>
  );
}
