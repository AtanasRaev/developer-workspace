"use client";

import { useState } from "react";
import { useHydrated } from "@/components/app/use-hydrated";
import { buttonVariants } from "@/components/ui/button";

export function DownloadCsv({
  href,
  reportPath,
  timeZone,
  start,
  end,
}: {
  href: string;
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
      const response = await fetch(href, { cache: "no-store", redirect: "error" });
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
      <a
        className={buttonVariants()}
        href={ready ? href : undefined}
        download
        aria-disabled={!ready || pending}
        onAuxClick={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault();
          void download();
        }}
      >
        Download CSV
      </a>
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
