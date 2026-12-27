"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";

async function setHidden(hidden: boolean) {
  const response = await fetch("/api/v1/account/onboarding", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hidden }),
  });
  const result = await response.json();
  if (!response.ok || result.data?.hidden !== hidden) throw new Error();
}

function subscribeToHydration() {
  return () => {};
}

export function DismissOnboarding({ restore }: { restore: boolean }) {
  const router = useRouter();
  const ready = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  const [pending, setPending] = useState(restore);
  const [restoreFailed, setRestoreFailed] = useState(false);
  useEffect(() => {
    if (restore)
      void setHidden(false)
        .catch(() => setRestoreFailed(true))
        .finally(() => setPending(false));
  }, [restore]);
  const [error, setError] = useState(false);

  async function dismiss() {
    setPending(true);
    setError(false);
    try {
      await setHidden(true);
      const url = new URL(window.location.href);
      url.searchParams.delete("help");
      url.hash = "";
      window.history.replaceState(null, "", url);
      const trigger = document.getElementById("open-menu");
      (trigger?.offsetHeight ? trigger : document.getElementById("menu-get-started"))?.focus();
      router.refresh();
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid gap-1">
      <Button
        type="button"
        className="w-fit"
        variant="outline"
        disabled={!ready}
        aria-disabled={pending}
        onClick={() => {
          if (!pending) void dismiss();
        }}
      >
        Hide checklist
      </Button>
      {restoreFailed && <p role="alert">Could not save your checklist preference.</p>}
      {error && <p role="alert">Could not hide Get started. Try again.</p>}
    </div>
  );
}
