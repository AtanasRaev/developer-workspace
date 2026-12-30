"use client";
import type { ExportWorkspaceInvoicesInput, WorkspaceInvoices } from "@devws/contracts";
import { useContext, useEffect, useRef, useState } from "react";
import { DirectoryError, directoryReader, invalidSearch } from "@/components/app/directory-read";
import { DirectorySearch } from "@/components/app/directory-search";
import { useHydrated } from "@/components/app/use-hydrated";
import { AccessDenied } from "@/components/app/workspace-access";
import { Button } from "@/components/ui/button";
import { DownloadCsv } from "../download";
import { Figures } from "../finance-list";

type Props = {
  workspaceId: string;
  filters: ExportWorkspaceInvoicesInput;
  initial: WorkspaceInvoices;
};

export function InvoiceList({ workspaceId, filters, initial }: Props) {
  const ready = useHydrated();
  const deny = useContext(AccessDenied);
  const [text, setText] = useState("");
  const [page, setPage] = useState<WorkspaceInvoices | null>(initial);
  const [state, setState] = useState<"ready" | "loading" | "failed" | "expired">("ready");
  const cancelDownload = useRef<() => void>(null);
  const current = useRef<AbortController | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const path = "/app/workspaces/" + workspaceId;
  const query = text.trim() ? { ...filters, text: text.trim() } : filters;
  const filtered = Object.entries(query).some(([key, value]) => key !== "sort" && !!value);
  function cancel() {
    window.clearTimeout(timer.current);
    current.current?.abort();
  }
  useEffect(() => cancel, []);

  async function read(value: string, previous?: WorkspaceInvoices) {
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setState("loading");
    try {
      const response = await directoryReader(signal, deny)(
        `/api/v1/workspaces/${workspaceId}/invoices/search`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...filters,
            text: value.trim() || undefined,
            cursor: previous?.nextCursor,
          }),
        },
      );
      const { data }: { data: WorkspaceInvoices } = await response.json();
      if (signal.aborted) return;
      if (previous) {
        const ids = new Set(previous.items.map((i) => i.id));
        setPage({
          ...previous,
          items: [...previous.items, ...data.items.filter((i) => !ids.has(i.id))],
          nextCursor: data.nextCursor,
        });
      } else setPage(data);
      setState("ready");
    } catch (error) {
      if (signal.aborted) return;
      setState(
        previous && error instanceof DirectoryError && error.status === 400 ? "expired" : "failed",
      );
    }
  }

  function search(value: string) {
    cancelDownload.current?.();
    cancel();
    setText(value);
    setPage(null);
    if (invalidSearch(value)) {
      setState("ready");
      return;
    }
    setState("loading");
    timer.current = window.setTimeout(() => void read(value), 300);
  }
  function restart() {
    cancel();
    setPage(null);
    void read(text);
  }
  return (
    <section className="grid min-w-0 grid-cols-1 gap-4">
      <div className="flex flex-wrap items-start gap-3">
        <DirectorySearch label="Search invoices" ready={ready} text={text} search={search} />
        <DownloadCsv
          key={state === "expired" ? "expired" : "current"}
          cancelOnSearch={cancelDownload}
          workspaceId={workspaceId}
          timeZone={page?.timeZone ?? initial.timeZone}
          invoices={query}
          disabled={!page || state === "expired"}
          restart={restart}
        />
      </div>
      <p className="text-muted-foreground">
        Search by saved client or project name, or by invoice number (12 or INV-12). Applying
        filters clears the search.
      </p>
      {invalidSearch(text) && <p role="alert">Enter 2 to 100 characters or clear the search.</p>}
      {page && (
        <>
          <p>
            Dates use the finalization date or the draft creation date in {page.timeZone}.
            {page.timeZoneFallback && " The account time zone is unknown. Dates use UTC."}
          </p>
          {!!page.allTimeTotals?.length && <Totals totals={page.allTimeTotals} />}
          {page.items.length ? (
            <Rows page={page} path={path} />
          ) : filtered ? (
            <p>
              No invoices match these filters or search.{" "}
              <a className="underline" href={path + "/invoices"}>
                All invoices
              </a>
            </p>
          ) : (
            <p>
              No invoices yet. Open <strong>Prepare an invoice</strong> above to check for work
              ready to invoice.
            </p>
          )}
        </>
      )}
      <div role="status">
        {state === "loading"
          ? "Loading invoices…"
          : page?.items.length
            ? `${page.items.length} ${page.items.length === 1 ? "invoice" : "invoices"} shown`
            : ""}
      </div>
      {state === "expired" ? (
        <p role="alert">
          The server could not continue this list. The account time zone may have changed.{" "}
          <Button variant="outline" onClick={restart}>
            Start again
          </Button>
        </p>
      ) : state === "failed" ? (
        <p role="alert">
          Could not load {page ? "more invoices" : "invoices"}.{" "}
          <Button variant="outline" onClick={() => void read(text, page ?? undefined)}>
            Try again
          </Button>
        </p>
      ) : (
        page?.nextCursor && (
          <Button
            className="w-fit"
            variant="outline"
            disabled={!ready}
            aria-disabled={state === "loading"}
            onClick={() => {
              if (state !== "loading") void read(text, page);
            }}
          >
            More invoices
          </Button>
        )
      )}
    </section>
  );
}

function Totals({ totals }: { totals: NonNullable<WorkspaceInvoices["allTimeTotals"]> }) {
  return (
    <div className="grid gap-2">
      <h2 className="text-base font-semibold">All time</h2>
      <p className="text-muted-foreground">Status, dates and search do not change these totals.</p>
      {totals.map((row) => (
        <dl key={row.currency} className="grid grid-cols-1 gap-3 tabular-nums sm:grid-cols-3">
          {(["outstanding", "overdue", "drafts"] as const).map((key) => {
            const { count, amount } = row[key];
            return (
              <div key={key} className="rounded-xl border bg-card p-4">
                <dt className="font-medium">
                  {{ outstanding: "Outstanding", overdue: "Overdue", drafts: "Drafts" }[key]}
                </dt>
                <dd className="text-lg font-semibold">
                  {amount} {row.currency}
                </dd>
                <dd className="text-muted-foreground">
                  {count} {count === 1 ? "invoice" : "invoices"}
                </dd>
              </div>
            );
          })}
        </dl>
      ))}
    </div>
  );
}

function Rows({ page, path }: { page: WorkspaceInvoices; path: string }) {
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: page.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (
    <Figures
      label="Invoices"
      equalWidths
      columns={[
        "Invoice",
        "Client",
        "Project",
        "Date",
        "Due date",
        "Total",
        "Paid",
        "Open balance",
        "Status",
      ]}
      rows={page.items.map((item, index) => {
        const { payments, clientName, projectName, currency } = item;
        const number = item.number ? "INV-" + item.number : "Draft";
        const issued = date.format(new Date(item.finalizedAt ?? item.createdAt));
        return {
          key: item.id,
          heading: (
            <a
              className="text-primary underline"
              href={path + "/projects/" + item.projectId + "/invoices/" + item.id}
            >
              {number}
              {!item.number && (
                <span className="block text-xs font-normal text-muted-foreground">
                  {item.id.slice(-8)}
                </span>
              )}
              <span className="sr-only">
                {" "}
                · {clientName} · {projectName} · {issued} · Row {index + 1}
              </span>
            </a>
          ),
          values: [
            <bdi key="client">{clientName}</bdi>,
            <bdi key="project">{projectName}</bdi>,
            issued,
            item.dueDate ?? "No due date",
            item.total + " " + currency,
            payments ? payments.netPaid + " " + currency : "—",
            payments ? payments.outstanding + " " + currency : "Not finalized",
            payments ? (
              <span key="status">
                {
                  { unpaid: "Unpaid", paid: "Paid", partially_paid: "Partially paid" }[
                    payments.status
                  ]
                }
                {payments.overdue && <strong className="block text-destructive">Overdue</strong>}
              </span>
            ) : (
              "Draft"
            ),
          ],
        };
      })}
    />
  );
}
