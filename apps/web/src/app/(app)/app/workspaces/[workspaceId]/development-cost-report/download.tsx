"use client";

import { useState } from "react";
import { buttonVariants } from "@/components/ui/button";

export function DownloadCsv({ href }: { href: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function download() {
    if (pending) return;
    setPending(true);
    setError(false);
    try {
      const response = await fetch(href, { cache: "no-store", redirect: "error" });
      const filename = response.headers
        .get("content-disposition")
        ?.match(/^attachment; filename="([^"]+\.csv)"$/)?.[1];
      if (!response.ok || !filename) throw new Error();
      const link = document.createElement("a");
      link.download = filename;
      link.href = URL.createObjectURL(await response.blob());
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <div>
      <a
        className={buttonVariants()}
        href={href}
        download
        aria-disabled={pending}
        onClick={(event) => {
          event.preventDefault();
          void download();
        }}
      >
        Download CSV
      </a>
      {error && <p role="alert">The download failed. Refresh the report and try again.</p>}
    </div>
  );
}
