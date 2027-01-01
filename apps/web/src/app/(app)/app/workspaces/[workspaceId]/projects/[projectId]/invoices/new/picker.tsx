"use client";
import { apiFetch } from "@/lib/api/client";
import type { InvoicePickerItem } from "@devws/contracts";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import { SavedNotice, useFinanceDenial } from "@/components/app/finance-feedback";
import { createDraft } from "@/components/app/invoices/invoice-change";
import { SAVE_NO_SCRIPT } from "@/components/app/resource-mutation";
import { formatDuration } from "@/components/app/time-entries/duration";
import { useHydrated } from "@/components/app/use-hydrated";
import { useLeaveWarning } from "@/components/app/work-history/use-leave-warning";
import { Button } from "@/components/ui/button";
import { invoicePricing } from "@/modules/invoices/pricing";
import { WorkTime, workTimeFormatter } from "../[invoiceId]/invoice-document";
import { DraftDueDate } from "../draft-due-date";

type Picker = {
  projectName: string;
  client: { id: string; name: string } | null;
  entries: InvoicePickerItem[];
};

// Two intervals can have identical local times when the clocks change.
function duplicateEntries(entries: InvoicePickerItem[], zone: string) {
  const format = workTimeFormatter(zone);
  const seen = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const entry of entries) {
    const key = JSON.stringify([
      entry.text.replace(/\s+/g, " "),
      format.format(new Date(entry.startsAt)),
      format.format(new Date(entry.endsAt)),
    ]);
    const previous = seen.get(key);
    if (previous) {
      duplicates.add(previous);
      duplicates.add(entry.id);
    } else seen.set(key, entry.id);
  }
  return duplicates;
}

function totals(selected: InvoicePickerItem[]) {
  const currency = selected[0]?.currency;
  if (!currency) return null;
  const pricing = invoicePricing(currency);
  let differs = false;
  let seconds = 0;
  // The picker shows newest first. The draft allocates rounding in the opposite order.
  for (const entry of [...selected].reverse()) {
    if (pricing.addLine(entry.rateParts).amount !== entry.amount) differs = true;
    seconds += entry.durationSeconds;
  }
  return { differs, seconds, amount: pricing.total(), currency };
}

function unchanged(entry: InvoicePickerItem, current: Picker) {
  const next = current.entries.find((item) => item.id === entry.id);
  return (
    next &&
    next.text === entry.text &&
    next.startsAt === entry.startsAt &&
    next.endsAt === entry.endsAt &&
    next.currency === entry.currency &&
    next.durationSeconds === entry.durationSeconds &&
    next.amount === entry.amount &&
    next.rateParts.length === entry.rateParts.length &&
    next.rateParts.every(
      (part, index) =>
        part.hourlyRate === entry.rateParts[index]?.hourlyRate &&
        part.billableSeconds === entry.rateParts[index]?.billableSeconds,
    )
  );
}

export function InvoicePickerForm({
  project,
  list,
  zone,
  picker,
  after,
}: {
  project: string;
  list: string;
  zone: string;
  picker: Picker;
  after?: string;
}) {
  const { client, entries } = picker;
  const duplicates = useMemo(() => duplicateEntries(entries, zone), [entries, zone]);
  const router = useRouter();
  const ready = useHydrated();
  const deny = useFinanceDenial("invoice");
  const [refreshing, refresh] = useTransition();
  const [choices, setChoices] = useState<InvoicePickerItem[]>([]);
  const [due, setDue] = useState("");
  const [notice, setNotice] = useState<{ message: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const lock = useRef(false);
  const blocked = !ready || pending || refreshing || leaving;
  const selected = entries.filter((entry) =>
    choices.some((item) => item.id === entry.id && item.currency === entry.currency),
  );
  const ids = selected.map((entry) => entry.id);
  const summary = totals(selected);
  const currency = summary?.currency;
  const currencies = [...new Set(entries.map((entry) => entry.currency))];
  const path = project + "/invoices";
  const endpoint = path.replace(/^\/app/, "/api/v1");
  useLeaveWarning(
    !leaving && (!!selected.length || !!due),
    "You will lose your invoice selection or draft due date.",
  );

  function navigate(url: string) {
    flushSync(() => setLeaving(true));
    location.replace(url);
  }
  function recheck(message: string) {
    setNotice({ message });
    refresh(() => router.refresh());
  }
  async function save() {
    if (blocked || !client || !selected.length || lock.current) return;
    lock.current = true;
    setPending(true);
    setNotice(null);
    try {
      // Creation accepts IDs only. Check the displayed values before submitting those IDs.
      const response = await apiFetch(
        endpoint + "/eligible-entries" + (after ? "?after=" + after : ""),
        {
          cache: "no-store",
          signal: AbortSignal.timeout(15000),
        },
      );
      if (response.status === 401) return deny("expired");
      if (response.status === 403 || response.status === 404) return deny("denied");
      if (!response.ok) throw new Error("Cannot check entries");
      const current: Picker = (await response.json()).data;
      const valid = selected.filter((entry) =>
        current.entries.some((item) => item.id === entry.id && item.currency === entry.currency),
      );
      if (
        current.client?.id !== client.id ||
        current.client.name !== client.name ||
        current.projectName !== picker.projectName ||
        !selected.every((entry) => unchanged(entry, current))
      ) {
        setChoices(valid);
        return recheck(
          "The project, client or entries changed. Check the selection before you try again.",
        );
      }
      const result = await createDraft(endpoint, {
        clientId: client.id,
        entryIds: ids,
        dueDate: due || null,
      });
      switch (result.kind) {
        case "expired":
        case "denied":
          return deny(result.kind);
        case "confirmed":
          return navigate(path + "/" + result.id);
        case "unknown":
          return navigate(list + "&status=draft#check-drafts");
        case "refused":
          if (result.conflict) return recheck(result.message);
          setNotice(result);
      }
    } catch {
      setNotice({ message: "Could not check the entries. Try again." });
    } finally {
      lock.current = false;
      setPending(false);
    }
  }

  return (
    <>
      {notice && !refreshing && (
        <SavedNotice result={notice}>
          {client ? notice.message : "The project no longer has a client. No draft was created."}
        </SavedNotice>
      )}
      {client && !!entries.length && (
        <form
          method="post"
          className="grid min-w-0 grid-cols-1 gap-4"
          aria-busy={pending || refreshing}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <noscript>{SAVE_NO_SCRIPT}</noscript>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold">Select entries in one currency</h3>
              <p>Work time ({zone}) · Newest first on this page</p>
              <p className="text-muted-foreground">
                Your selection applies only to this page of up to 100 entries.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {currencies.map((code) => {
                const group = entries.filter((entry) => entry.currency === code);
                const all = group.every((entry) => ids.includes(entry.id));
                return (
                  <Button
                    key={code}
                    variant="outline"
                    disabled={blocked || (!!currency && currency !== code)}
                    onClick={() => setChoices(all ? [] : group)}
                  >
                    {all ? "Clear selection" : "Select all"} {code}
                  </Button>
                );
              })}
            </div>
          </div>
          {currencies.length > 1 && (
            <p>Each draft can use only one currency. Clear the selection to change currency.</p>
          )}
          <table
            role="table"
            aria-label="Eligible entries"
            className="invoice-lines w-full table-fixed text-left tabular-nums"
          >
            <thead role="rowgroup" className="bg-muted">
              <tr role="row">
                {["Work session", "Duration", "Hourly rate", "Amount"].map((label) => (
                  <th key={label} role="columnheader" scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody role="rowgroup">
              {entries.map((entry, index) => {
                const checked = ids.includes(entry.id);
                const unavailable = !!currency && currency !== entry.currency;
                return (
                  <tr
                    role="row"
                    key={entry.id}
                    className={
                      checked ? "border-b bg-accent text-accent-foreground" : "border-b bg-card"
                    }
                  >
                    <td role="cell">
                      <label className="flex items-start gap-3">
                        <input
                          type="checkbox"
                          className="mt-1 size-4 shrink-0"
                          value={entry.id}
                          checked={checked}
                          disabled={blocked || unavailable}
                          onChange={() =>
                            setChoices(
                              checked
                                ? selected.filter((item) => item.id !== entry.id)
                                : [...selected, entry],
                            )
                          }
                        />
                        <span className="min-w-0">
                          <bdi className="block font-medium">{entry.text}</bdi>
                          <span className="text-xs">
                            <WorkTime value={entry.startsAt} zone={zone} /> –{" "}
                            <WorkTime value={entry.endsAt} zone={zone} />
                          </span>
                          {duplicates.has(entry.id) && (
                            <span className="block text-xs">
                              Entry {entry.id.slice(-8)}
                              <span className="sr-only"> · Row {index + 1}</span>
                            </span>
                          )}
                        </span>
                      </label>
                    </td>
                    <td role="cell" data-label="Duration">
                      {formatDuration(entry.durationSeconds)}
                    </td>
                    <td role="cell" data-label="Hourly rate">
                      <ul>
                        {entry.rateParts.map((part, index) => (
                          <li key={index}>
                            {part.hourlyRate} {entry.currency}
                            {entry.rateParts.length > 1 && (
                              <> · {formatDuration(part.billableSeconds)}</>
                            )}
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td role="cell" data-label="Amount">
                      {entry.amount} {entry.currency}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="grid gap-3 rounded-xl border bg-card p-4">
            <div aria-live="polite" aria-atomic="true">
              <div className="flex flex-wrap justify-between gap-2 font-semibold tabular-nums">
                <span>
                  {selected.length} selected · {summary ? formatDuration(summary.seconds) : "0 s"}
                </span>
                <span>Total · {summary ? summary.amount + " " + summary.currency : "—"}</span>
              </div>
              {summary?.differs && (
                <p>
                  Rounding can change individual line amounts slightly on the draft, but the total
                  is exact.
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <DraftDueDate disabled={blocked} due={due} setDue={setDue} />
              <Button
                type="submit"
                disabled={blocked || !summary}
                onClick={(event) => {
                  if (event.detail > 1) event.preventDefault();
                }}
              >
                {pending ? "Checking…" : "Create draft"}
              </Button>
            </div>
            <p className="text-muted-foreground">
              The due date is optional. A draft can have a past due date. You cannot finalize an
              invoice if the due date is before the day of finalization in {zone}.
            </p>
          </div>
        </form>
      )}
    </>
  );
}
