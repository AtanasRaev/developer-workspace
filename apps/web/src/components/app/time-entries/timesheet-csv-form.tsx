"use client";

import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { useHydrated } from "@/components/app/use-hydrated";
import { apiFetch } from "@/lib/api/client";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const DOWNLOAD_ERROR = "The download failed. Try again.";

export function TimesheetCsvForm({ action }: { action: string }) {
  const ready = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  // The streamed heading can still be hidden when the browser follows the fragment.
  useEffect(() => {
    if (
      location.hash !== "#timesheet-export" ||
      (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)
        ?.type !== "navigate" ||
      document.activeElement !== document.body
    )
      return;
    const fields = document.querySelectorAll<HTMLInputElement>("main input");
    if (Array.from(fields).some((field) => field.value !== field.defaultValue)) return;
    const heading = document.getElementById("timesheet-export");
    if (!heading) return;
    const { top, bottom } = heading.getBoundingClientRect();
    const visible = top >= 0 && bottom <= window.innerHeight;
    if (visible || window.scrollY === 0) heading.focus({ preventScroll: visible });
  }, []);

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    const query = new URLSearchParams({
      start: String(form.get("start")),
      end: String(form.get("end")),
    });
    setPending(true);
    setError("");

    try {
      const response = await apiFetch(`${action}?${query}`);
      if (response.status === 401) return changeDocument("replace", "/sign-in");
      if (!response.ok) {
        const body = (await response.json()) as { error?: { code?: string; message?: string } };
        setError(
          body.error?.code === "VALIDATION_ERROR"
            ? "Enter valid dates. The end date must be on or after the start date."
            : (body.error?.message ?? DOWNLOAD_ERROR),
        );
        return;
      }
      const disposition = response.headers.get("content-disposition");
      const filename = disposition?.match(/^attachment; filename="([^"]+)"$/)?.[1];
      if (!filename) throw new Error("Missing download filename.");

      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch {
      setError(DOWNLOAD_ERROR);
    } finally {
      setPending(false);
    }
  }

  return (
    <form action={action} method="get" onSubmit={download} className="grid gap-2">
      <p className="text-sm text-muted-foreground">The export includes both dates in UTC.</p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1">
          <label htmlFor="timesheet-start" className="text-sm font-medium">
            Start date (UTC)
          </label>
          <Input id="timesheet-start" name="start" type="date" max="9999-12-31" required />
        </div>
        <div className="grid gap-1">
          <label htmlFor="timesheet-end" className="text-sm font-medium">
            End date (UTC)
          </label>
          <Input id="timesheet-end" name="end" type="date" max="9999-12-31" required />
        </div>
        <Button type="submit" variant="outline" disabled={!ready || pending}>
          {pending ? "Preparing CSV…" : "Download CSV"}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}
