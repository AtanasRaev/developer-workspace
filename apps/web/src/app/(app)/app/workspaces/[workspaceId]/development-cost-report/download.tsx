"use client";

import { useState } from "react";
import { useHydrated } from "@/components/app/use-hydrated";
import { Button } from "@/components/ui/button";

export function DownloadCsv({
  workspaceId,
  reportPath,
  timeZone,
  start,
  end,
}: {
  workspaceId: string;
  reportPath: string;
  timeZone: string;
  start: string;
  end: string;
}) {
  const ready = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"failed" | "changed">();
  async function download() {
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      const query = new URLSearchParams({ start, end, dates: "local" });
      const response = await fetch(
        `/api/v1/workspaces/${workspaceId}/development-cost-report.csv?${query}`,
        { cache: "no-store", redirect: "error" },
      );
      const filename = response.headers
        .get("content-disposition")
        ?.match(/^attachment; filename="([^"]+\.csv)"$/)?.[1];
      if (!response.ok || !filename) throw new Error();
      if (
        response.headers.get("X-Time-Zone") !== timeZone ||
        response.headers.get("X-Range-Start") !== start ||
        response.headers.get("X-Range-End") !== end
      ) {
        setError("changed");
        return;
      }
      const link = document.createElement("a");
      link.download = filename;
      link.href = URL.createObjectURL(await response.blob());
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      setError("failed");
    } finally {
      setPending(false);
    }
  }
  return (
    <div>
      <Button type="button" disabled={!ready} aria-disabled={pending} onClick={download}>
        Download CSV
      </Button>
      {error === "changed" && (
        <p role="alert">
          Your account time zone changed since this page loaded.{" "}
          <a className="underline" href={reportPath + "?" + new URLSearchParams({ start, end })}>
            Reload report
          </a>
        </p>
      )}
      {error === "failed" && (
        <p role="alert">The download failed. Refresh the report and try again.</p>
      )}
    </div>
  );
}
