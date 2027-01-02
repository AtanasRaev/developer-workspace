"use client";
import { PageHead } from "@/components/app/shell/page-head";

import { FinanceHeader } from "../finance-header";
import { buttonVariants } from "@/components/ui/button";
import { clientLabels } from "@/components/app/clients/client-labels";
import type { ClientItem, ClientTotals } from "@devws/contracts";
import { useCallback, useState, useContext, useLayoutEffect, useRef, useMemo } from "react";
import { ClientNameForm } from "@/components/app/clients/client-name-form";
import { nameKey } from "@/components/app/name-key";
import { directoryReader } from "@/components/app/directory-read";
import { AccessDenied } from "@/components/app/workspace-access";
import { Figures, Filters } from "../finance-list";

type Props = {
  userId: string;
  workspaceId: string;
  clients: ClientItem[];
  allClients?: ClientItem[];
  rows?: ClientTotals["rows"];
  currency?: string;
  cursor?: string;
  next?: string | null;
  clientId?: string;
};
const amounts = ["estimated", "invoiced", "received", "outstanding", "overdue"] as const;

export function Directory({
  userId,
  workspaceId,
  clients,
  allClients,
  rows,
  currency,
  cursor,
  next,
  clientId,
}: Props) {
  const [saved, setSaved] = useState<ClientItem[]>([]);
  const [notice, setNotice] = useState<ClientItem & { announceOnly?: boolean }>();
  const searched = useRef(false);
  const clearNotice = () => {
    searched.current = false;
    setNotice(undefined);
  };
  const [search, setSearch] = useState("");
  const changeSearch = useCallback((value: string) => {
    searched.current = true;
    setSearch(value);
  }, []);
  const [createdRows, setCreatedRows] = useState<ClientTotals["rows"]>([]);
  const deny = useContext(AccessDenied);
  const items = [...saved, ...clients.filter((c) => !saved.some((item) => item.id === c.id))];
  const detail = items.find((c) => c.id === clientId);
  const path = "/app/workspaces/" + workspaceId + "/clients";
  const limited = !rows || items.length > 500;
  const labels = useMemo(
    () => clientLabels([...(allClients ?? []), ...clients, ...saved]),
    [allClients, clients, saved],
  );
  const label = (c: ClientItem) => labels.get(c.id)!;
  const updated = useRef<HTMLAnchorElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (notice && !notice.announceOnly) (title.current ?? updated.current)?.focus();
  }, [notice]);
  function link(c: ClientItem) {
    return (
      <a
        ref={notice?.id === c.id ? updated : undefined}
        className="underline underline-offset-4"
        href={path + "/" + c.id}
      >
        <bdi>{label(c)}</bdi>
      </a>
    );
  }
  const matches = (text: string) => nameKey(text).includes(nameKey(search));
  const visible = items.filter((c) => matches(label(c)));
  async function created(item: ClientItem) {
    setNotice({ ...item, announceOnly: searched.current });
    if (!searched.current) setSearch("");
    setSaved([item, ...saved]);
    if (limited || items.length === 500) return;
    try {
      const url =
        "/api/v1/workspaces/" +
        workspaceId +
        "/client-totals" +
        (currency ? "?currency=" + currency : "");
      const response = await directoryReader(AbortSignal.timeout(15000), deny)(url);
      const data: ClientTotals = (await response.json()).data;
      const fresh = data.rows.filter((r) => r.client?.id === item.id);
      setCreatedRows((current) => [...fresh, ...current]);
    } catch {
      // Keep the confirmed name. Only a successful report can supply the figures.
    }
  }
  const display = [...createdRows, ...(rows ?? [])].filter(
    (r) => detail || matches(r.client ? label(r.client) : "No client"),
  );
  const table = display.map(({ client, currency, projectCount, invoiceCount, amounts: money }) => ({
    key: (client?.id ?? "none") + (currency ?? ""),
    heading: (
      <>
        {client ? detail ? <bdi>{label(detail)}</bdi> : link(client) : "No client"}
        <p className="mt-1 text-xs font-medium text-muted-foreground">
          {currency ?? "No currency"}
        </p>
      </>
    ),
    values: [projectCount, ...amounts.map((key) => money?.[key] ?? "No amount"), invoiceCount],
  }));
  if (!detail)
    for (const client of saved) {
      if (matches(label(client)) && !createdRows.some((r) => r.client?.id === client.id))
        table.unshift({
          key: client.id,
          heading: <>{link(client)}</>,
          values: Array<string>(7).fill("Unknown"),
        });
    }
  return (
    <>
      <FinanceHeader
        workspaceId={workspaceId}
        userId={userId}
        current="clients"
        heading={
          detail ? (
            <PageHead title="Client" parent={{ href: path, label: "Clients", icon: "clients" }} />
          ) : undefined
        }
        actions={
          !detail && (
            <details id="client-toggle">
              <summary
                className={buttonVariants({
                  className: "cursor-pointer list-none [&::-webkit-details-marker]:hidden",
                })}
                aria-controls="add-client"
              >
                New client
              </summary>
            </details>
          )
        }
      />
      <noscript>Turn on JavaScript to save changes and search.</noscript>
      {detail ? (
        <section className="grid gap-3">
          <h1 ref={title} tabIndex={-1} className="text-xl font-semibold">
            <bdi>{label(detail)}</bdi>
          </h1>
          <ClientNameForm
            key={detail.name}
            client={detail}
            label={label(detail)}
            workspaceId={workspaceId}
            pagePath={path + "/" + detail.id}
            clearNotice={clearNotice}
            onSaved={(item) => {
              setSaved([item]);
              setNotice(item);
            }}
          />
        </section>
      ) : (
        <>
          <div id="add-client" className="rounded-xl border bg-card p-4">
            <div className="mt-4">
              <ClientNameForm
                workspaceId={workspaceId}
                pagePath={path}
                clearNotice={clearNotice}
                onSaved={created}
              />
            </div>
          </div>
          <Filters
            label="Search clients"
            path={limited ? undefined : path}
            currency={currency}
            search={search}
            setSearch={changeSearch}
          />
        </>
      )}
      {notice && (
        <p role="status">
          {detail ? "Client name saved." : "Client created."}{" "}
          {notice.announceOnly && (
            <>
              <bdi>{label(notice)}</bdi>{" "}
            </>
          )}
          {!limited && (
            <a
              className="underline"
              href={
                detail ? path + "/" + detail.id : path + (currency ? "?currency=" + currency : "")
              }
            >
              Refresh figures
            </a>
          )}
        </p>
      )}
      <div>
        <h2 className="text-base font-semibold">
          {detail ? "Client totals" : "Clients"} · All time
        </h2>
        <p className="text-muted-foreground">
          Estimates use the current client of each project, and invoices use the client saved on
          each invoice.
        </p>
      </div>
      {!detail && !items.length && (
        <p>
          {cursor
            ? "No clients on this page."
            : "No clients. Create a client to assign it to a project."}
        </p>
      )}
      {limited ? (
        <>
          <p>Figures are unavailable because this workspace has more than 500 clients.</p>
          {!detail && (
            <>
              <ul aria-label="Client directory" className="divide-y rounded-xl border bg-card">
                {visible.map((c) => (
                  <li className="p-4" key={c.id}>
                    {link(c)}
                  </li>
                ))}
              </ul>
              {!visible.length && search && <p>No matching clients on this page.</p>}
              <nav aria-label="Client pages" className="flex flex-wrap gap-3 underline">
                {(cursor || rows) && <a href={path}>First client page</a>}
                {next && <a href={path + "?cursor=" + next}>Next client page</a>}
              </nav>
            </>
          )}
        </>
      ) : table.length ? (
        <Figures
          label="Client directory"
          columns={[
            "Client and currency",
            "Projects",
            "Estimated",
            "Invoiced",
            "Received",
            "Outstanding",
            "Overdue",
            "Finalized invoices",
          ]}
          rows={table}
        />
      ) : search ? (
        <p>No matching clients.</p>
      ) : null}
    </>
  );
}
