"use client";
import { PROJECT_NAME_MAX_LENGTH } from "@devws/contracts/project-values";
import { useRouter } from "next/navigation";
import { type ClipboardEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFinanceDenial, SavedNotice } from "@/components/app/finance-feedback";
import { change } from "@/components/app/invoices/invoice-change";
import { checkInvoice, snapshot, type Detail } from "@/components/app/invoices/invoice-read";
import { confirmDiscard, useLeaveWarning } from "@/components/app/work-history/use-leave-warning";
import { SAVE_NO_SCRIPT } from "@/components/app/resource-mutation";
import { useHydrated } from "@/components/app/use-hydrated";
import { DraftDueDate } from "../draft-due-date";
import { InvoiceDialog } from "./invoice-dialog";
import { InvoiceHeading, InvoiceLines } from "./invoice-document";
import { InvoicePayments } from "./invoice-payments";

type Props = { initial: Detail; endpoint: string; list: string; zone: string; today: string };
const warning = "You will lose your unsaved invoice changes.";

// A temporary selection change keeps Chromium from grouping insertText with adjacent typing.
function endTypingGroup(input: HTMLInputElement) {
  const { selectionStart: start, selectionEnd: end, selectionDirection: direction } = input;
  if (start === null || end === null) return;
  const away = start > 0 ? start - 1 : 1;
  input.setSelectionRange(away, away);
  input.setSelectionRange(start, end, direction ?? "none");
}

// insertText can leave the old scroll offset. Measure the insertion point
// with the same text direction, including runs in the opposite direction.
function revealCaret(input: HTMLInputElement) {
  const end = input.selectionEnd;
  if (end === null || input.scrollWidth <= input.clientWidth) return;
  const style = getComputedStyle(input);
  const rtl = style.direction === "rtl";
  if (end === input.value.length) {
    input.scrollLeft = rtl ? -input.scrollWidth : input.scrollWidth;
    return;
  }
  const mirror = document.createElement("span");
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    whiteSpace: "pre",
    font: style.font,
    letterSpacing: style.letterSpacing,
    direction: style.direction,
  });
  const text = document.createTextNode(input.value);
  mirror.append(text);
  document.body.append(mirror);
  const range = document.createRange();
  range.setStart(text, end);
  range.collapse(true);
  const box = mirror.getBoundingClientRect();
  const x = range.getBoundingClientRect().left - (rtl ? box.right : box.left);
  mirror.remove();
  const width = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const left = input.scrollLeft - (rtl ? width : 0);
  if (x < left || x > left + width) input.scrollLeft = x + (rtl ? width / 2 : -width / 2);
}

function pasteLine(event: ClipboardEvent<HTMLInputElement>) {
  const text = event.clipboardData.getData("text/plain");
  const { value, selectionStart, selectionEnd } = event.currentTarget;
  if (selectionStart === null || selectionEnd === null) return;
  const line = text.replace(/[\r\n\u2028\u2029]+/g, (breaks, start: number) => {
    const end = start + breaks.length;
    if (start === 0 && (!selectionStart || value[selectionStart - 1] === " " || text[end] === " "))
      return "";
    if (
      end === text.length &&
      (selectionEnd === value.length || value[selectionEnd] === " " || text[start - 1] === " ")
    )
      return "";
    return " ";
  });
  if (line === text) return;
  const input = event.currentTarget;
  endTypingGroup(input);
  if (document.execCommand("insertText", false, line)) {
    event.preventDefault();
    endTypingGroup(input);
    revealCaret(input);
  }
}

export function InvoiceEditor({ initial, endpoint, list, zone, today }: Props) {
  const router = useRouter();
  const [invoice, setInvoice] = useState(initial);
  const [due, setDue] = useState(initial.dueDate ?? "");
  const [edits, setEdits] = useState<Record<string, string | undefined>>({});
  const [restore, setRestore] = useState<Record<string, boolean>>({});
  const [action, setAction] = useState<"finalize" | "discard" | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{ message: string; check?: boolean; past?: boolean } | null>(
    null,
  );
  const [other, setOther] = useState<Detail | null>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const deny = useFinanceDenial("invoice");
  const ready = useHydrated();
  const lines = invoice.lines.flatMap(({ sourceEntryId: id, text }) => {
    const value = restore[id] ? null : edits[id];
    return value === undefined || value === (text ?? "")
      ? []
      : [{ sourceEntryId: id, text: value }];
  });
  const dateChanged = due !== (invoice.dueDate ?? "");
  const dirty = dateChanged || lines.length > 0;
  const [unconfirmed, setUnconfirmed] = useState(false);
  useLeaveWarning(dirty, warning, unconfirmed);
  const busy = useRef(false);
  function reset(saved: Detail) {
    if (dirty && !confirmDiscard(unconfirmed, warning)) return;
    setInvoice(saved);
    setDue(saved.dueDate ?? "");
    setUnconfirmed(false);
    setEdits({});
    setRestore({});
    setOther(null);
    setNotice(null);
  }
  async function check(discard = false) {
    const result = await checkInvoice(endpoint, invoice.id);
    if (result.kind === "denied" || result.kind === "expired") {
      deny(result.kind);
      return false;
    }
    if (result.kind !== "confirmed") {
      setNotice({ message: result.message, check: result.kind === "unknown" });
      return false;
    }
    const current = result.invoice;
    if (
      discard &&
      !current.number &&
      JSON.stringify(snapshot(current)) === JSON.stringify(snapshot(invoice))
    )
      return true;
    setOther(current);
    setNotice({
      message: current.number
        ? "This invoice is final."
        : "Check the saved values below. Your input has not changed.",
    });
    return false;
  }
  async function run(operation: "update" | "finalize" | "discard" | "check") {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setNotice(null);
    try {
      if (operation === "check") {
        await check();
        return;
      }
      if (operation === "discard" && !(await check(true))) return;
      const body =
        operation === "discard"
          ? { action: operation }
          : {
              action: operation,
              expected: snapshot(invoice),
              ...(dateChanged ? { dueDate: due || null } : {}),
              ...(lines.length ? { lines } : {}),
            };
      const result = await change(endpoint, invoice, operation, body);
      if (result.kind === "denied" || result.kind === "expired") return deny(result.kind);
      if (result.kind !== "confirmed") {
        if (result.kind === "unknown" && operation === "update") setUnconfirmed(true);
        setNotice({
          message: result.message,
          check: result.kind === "unknown" || result.conflict,
          past: result.kind === "refused" && result.field === "dueDate",
        });
        return;
      }
      if (operation === "discard") {
        router.replace(list);
      } else if (result.draft) {
        setInvoice({ ...result.draft, payments: null });
        setUnconfirmed(false);
        setEdits({});
        setRestore({});
        setDue(result.draft.dueDate ?? "");
        setNotice({ message: "Draft saved." });
      } else {
        window.location.reload();
      }
    } finally {
      setAction(null);
      setPending(false);
      busy.current = false;
    }
  }
  if (invoice.number)
    return (
      <>
        <InvoiceHeading invoice={invoice} zone={zone} />
        <noscript className="print:hidden">{SAVE_NO_SCRIPT}</noscript>
        <InvoicePayments
          ready={ready}
          initial={invoice}
          endpoint={endpoint}
          zone={zone}
          today={today}
        />
        <InvoiceLines invoice={invoice} zone={zone} />
      </>
    );
  const blocked = !ready || pending;
  return (
    <>
      <InvoiceHeading invoice={invoice} zone={zone} />
      <noscript className="print:hidden">{SAVE_NO_SCRIPT}</noscript>
      <div className="grid gap-2 print:hidden">
        <p>
          This draft has no invoice number. It holds the work until you discard the draft. Finalized
          work stays on the invoice.
        </p>
        {notice && (
          <SavedNotice result={notice}>
            {notice.message}{" "}
            {notice.check && (
              <Button variant="outline" disabled={pending} onClick={() => run("check")}>
                Check again
              </Button>
            )}
            {notice.past && (
              <a className="underline" href="#due">
                Edit due date
              </a>
            )}
          </SavedNotice>
        )}
        {other && (
          <section className="grid gap-2 rounded-xl border p-4">
            <h3 className="font-semibold">Saved values</h3>
            <p>{other.dueDate ?? "No due date"}</p>
            <ol className="list-inside list-decimal">
              {other.lines.map((line) => (
                <li key={line.sourceEntryId}>
                  <bdi>{line.text ?? "No text"}</bdi>
                </li>
              ))}
            </ol>
            <Button className="w-fit" onClick={() => reset(other)}>
              Use saved version
            </Button>
          </section>
        )}
      </div>
      <form
        method="post"
        onChange={() => {
          if (notice && !notice.check) setNotice(null);
        }}
        className="grid grid-cols-1 gap-4 print:block"
        onSubmit={(event) => {
          event.preventDefault();
          const invalid = event.currentTarget.querySelector<HTMLInputElement>(
            'input[aria-invalid="true"]:enabled',
          );
          if (invalid) return invalid.focus();
          if (dirty && !other) void run("update");
        }}
      >
        <div className="flex flex-wrap items-end gap-3 print:hidden">
          <DraftDueDate disabled={blocked} due={due} setDue={setDue} />
          <Button type="submit" disabled={blocked || !dirty || !!other}>
            Save changes
          </Button>
          {dirty && (
            <Button variant="outline" disabled={pending} onClick={() => reset(invoice)}>
              Cancel
            </Button>
          )}
          <div className="flex grow flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              disabled={blocked || dirty || !!other}
              onClick={() => setAction("discard")}
            >
              Discard draft
            </Button>
            <Button disabled={blocked || dirty || !!other} onClick={() => setAction("finalize")}>
              Finalize invoice
            </Button>
          </div>
        </div>
        <p className="print:hidden">
          The client will read the line text. Use 1 to 200 characters on one line. Do not start or
          end with a space. If no task is available, the server uses the saved project name.
        </p>
        {dirty && (
          <p className="print:hidden">
            Save or cancel your changes before you finalize or discard the draft.
          </p>
        )}
        <InvoiceLines
          invoice={invoice}
          zone={zone}
          edit={(index) => {
            const { sourceEntryId: id, text } = invoice.lines[index]!;
            const value = edits[id] ?? text ?? "";
            const reset = !!restore[id];
            const count = [...value].length;
            const tooLong = !reset && count > PROJECT_NAME_MAX_LENGTH;
            const lineBreak = !reset && /[\u2028\u2029]/.test(value);
            const invalid = tooLong || lineBreak;
            const errorId = `line-${index}-error`;
            const changeText = (next: string) => setEdits({ ...edits, [id]: next });
            return (
              <div className="mt-2 grid gap-2 print:hidden">
                <label className="grid gap-1">
                  Line {index + 1} text
                  <Input
                    dir="auto"
                    disabled={blocked || reset}
                    required={text !== null}
                    aria-invalid={invalid || undefined}
                    aria-describedby={invalid ? errorId : undefined}
                    pattern="\S(?:.*\S)?"
                    value={value}
                    onPaste={pasteLine}
                    onChange={(event) => changeText(event.target.value)}
                  />
                </label>
                {invalid && (
                  <p id={errorId} role="alert" className="text-sm text-destructive">
                    {tooLong &&
                      `This line has ${count} characters. Use up to ${PROJECT_NAME_MAX_LENGTH}. `}
                    {lineBreak && "Use one line. Replace the line break with a space."}
                  </p>
                )}
                {reset && <p>The server will copy the task title when you save.</p>}
                <button
                  type="button"
                  className="w-fit text-left underline"
                  disabled={blocked}
                  onClick={() => {
                    if (notice && !notice.check) setNotice(null);
                    setRestore({ ...restore, [id]: !reset });
                  }}
                >
                  {reset ? "Undo reset" : "Use the task title again"}
                </button>
              </div>
            );
          }}
        />
      </form>
      {action && (
        <InvoiceDialog
          modal={modal}
          title={action === "discard" ? "Discard draft?" : "Finalize invoice?"}
          label={action === "discard" ? "Confirm discard" : "Confirm finalization"}
          pending={pending}
          dismiss={() => setAction(null)}
          submit={(e) => {
            e.preventDefault();
            void run(action);
          }}
        >
          <p>
            Draft {invoice.id.slice(-8)} · <bdi>{invoice.clientName}</bdi> ·{" "}
            <bdi>{invoice.projectName}</bdi>
          </p>
          <p>
            {invoice.total} {invoice.currency} · {invoice.lines.length}{" "}
            {invoice.lines.length === 1 ? "line" : "lines"} ·{" "}
            {invoice.dueDate ? "Due " + invoice.dueDate : "No due date"}
          </p>
          <p>
            {action === "discard"
              ? "This removes the draft. The work becomes available for another invoice."
              : "The invoice number, line texts and due date become final. You cannot undo this change."}
          </p>
        </InvoiceDialog>
      )}
    </>
  );
}
