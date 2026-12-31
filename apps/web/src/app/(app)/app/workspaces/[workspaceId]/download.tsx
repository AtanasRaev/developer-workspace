"use client";

import { apiFetch } from "@/lib/api/client";
import type { ExportWorkspaceInvoicesInput } from "@devws/contracts";
import { type Ref, useContext, useEffect, useImperativeHandle, useRef, useState } from "react";
import { workspaceDenied } from "@/components/app/projects/workspace-denied";
import { useHydrated } from "@/components/app/use-hydrated";
import { AccessDenied } from "@/components/app/workspace-access";
import { Button } from "@/components/ui/button";

type Props = { workspaceId: string; timeZone: string } & (
  | { reportPath: string; start: string; end: string }
  | {
      invoices: ExportWorkspaceInvoicesInput;
      restart: () => void;
      disabled: boolean;
      cancelOnSearch: Ref<() => void>;
    }
);

export function DownloadCsv(props: Props) {
  const { workspaceId, timeZone } = props;
  const report = "reportPath" in props;
  const start = report ? props.start : props.invoices.from;
  const end = report ? props.end : props.invoices.to;
  const ready = useHydrated();
  const deny = useContext(AccessDenied);
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"failed" | "changed" | "limit" | "canceled">();
  useEffect(() => () => request.current?.abort(), []);
  useImperativeHandle(
    report ? null : props.cancelOnSearch,
    () => () => {
      const active = request.current;
      setError(active && !active.signal.aborted ? "canceled" : undefined);
      active?.abort();
    },
    [],
  );
  async function download() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setPending(true);
    setError(undefined);
    try {
      const path = report
        ? "development-cost-report.csv?" +
          new URLSearchParams({ start: props.start, end: props.end, dates: "local" })
        : "invoices/search.csv";
      const response = await apiFetch(`/api/v1/workspaces/${workspaceId}/${path}`, {
        cache: "no-store",
        redirect: "error",
        signal,
        ...(!report && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(props.invoices),
        }),
      });
      if (!response.ok) {
        if (await workspaceDenied(response)) {
          if (!signal.aborted)
            deny?.(
              response.status === 401 ? "You are signed out. Sign in again." : "Checking access…",
            );
          return;
        }
        if (
          !report &&
          response.status === 400 &&
          (await response.json()).error?.code === "INVOICE_EXPORT_LIMIT"
        ) {
          if (!signal.aborted) setError("limit");
          return;
        }
        throw new Error();
      }
      const filename = response.headers
        .get("content-disposition")
        ?.match(/^attachment; filename="([^"]+\.csv)"$/)?.[1];
      if (!filename) throw new Error();
      if (
        response.headers.get("X-Time-Zone") !== timeZone ||
        response.headers.get("X-Range-Start") !== (start ?? null) ||
        response.headers.get("X-Range-End") !== (end ?? null)
      ) {
        if (!signal.aborted) setError("changed");
        return;
      }
      const blob = await response.blob();
      if (signal.aborted) return;
      const link = document.createElement("a");
      link.download = filename;
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      if (!signal.aborted) setError("failed");
    } finally {
      request.current = null;
      setPending(false);
    }
  }
  return (
    <div>
      <Button
        type="button"
        disabled={!ready || (!report && props.disabled)}
        aria-disabled={pending}
        onClick={download}
      >
        Download CSV
      </Button>
      {error === "canceled" && <p role="status">Download canceled. The search changed.</p>}
      {error === "changed" && (
        <p role="alert">
          {report ? (
            <>
              Your account time zone changed since this page loaded.{" "}
              <a
                className="underline"
                href={
                  props.reportPath +
                  "?" +
                  new URLSearchParams({ start: props.start, end: props.end })
                }
              >
                Reload report
              </a>
            </>
          ) : (
            <>
              The time zone or date range does not match the list.{" "}
              <button
                type="button"
                className="underline"
                onClick={() => {
                  setError(undefined);
                  props.restart();
                }}
              >
                Start again
              </button>
            </>
          )}
        </p>
      )}
      {error === "limit" && (
        <p role="alert">
          The file is too large or contains more than 10,000 invoices. Select fewer invoices.
        </p>
      )}
      {error === "failed" && (
        <p role="alert">
          {report
            ? "The download failed. Refresh the report and try again."
            : "The download failed. Try again."}
        </p>
      )}
    </div>
  );
}
