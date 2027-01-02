"use client";
import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { apiFetch } from "@/lib/api/client";
import { useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { useHydrated } from "../use-hydrated";

export function Download({ workspaceId }: { workspaceId?: string }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const scope = workspaceId ? "workspace" : "personal";
  const path = workspaceId
    ? `/api/v1/workspaces/${workspaceId}/export.zip`
    : "/api/v1/account/export.zip";
  if (!useHydrated()) return null;

  async function download() {
    if (pending) return;
    setPending(true);
    setMessage("Preparing export…");
    try {
      const response = await apiFetch(path, { cache: "no-store", redirect: "error" });
      if (response.status === 401) return changeDocument("replace", "/sign-in");
      if (response.status === 400 && (await response.json()).error?.code === "DATA_EXPORT_LIMIT")
        return setMessage("The export exceeds 4 MB or 20,000 records.");
      if (!response.ok || response.headers.get("content-type") !== "application/zip")
        throw new Error();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = `devws-${scope}-export.zip`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      setMessage("Download started.");
    } catch {
      setMessage("Could not download the export. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-2">
      <a
        className={buttonVariants({ variant: "outline" })}
        href={path}
        aria-disabled={pending}
        onClick={(event) => {
          event.preventDefault();
          void download();
        }}
      >
        Download {scope} export
      </a>
      <p role="status" className="max-w-60 empty:hidden">
        {message}
      </p>
    </div>
  );
}
