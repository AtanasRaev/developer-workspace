"use client";

import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { apiFetch } from "@/lib/api/client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";

async function setHidden(hidden: boolean) {
  const response = await apiFetch("/api/v1/account/onboarding", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hidden }),
  });
  if (response.status === 401) {
    if (hidden) changeDocument("replace", "/sign-in");
    return false;
  }
  const result = await response.json();
  if (!response.ok || result.data?.hidden !== hidden) throw new Error();
  return true;
}

function subscribeToHydration() {
  return () => {};
}

export function DismissOnboarding({
  restore,
  dismiss: onHide,
}: {
  restore: boolean;
  dismiss: () => void;
}) {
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
      if (!(await setHidden(true))) return;
      const url = new URL(window.location.href);
      url.searchParams.delete("help");
      url.hash = "";
      window.history.replaceState(null, "", url);
      const trigger = document.getElementById("open-menu");
      (trigger?.offsetHeight ? trigger : document.getElementById("menu-get-started"))?.focus();
      onHide();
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
        className="min-h-7 w-fit rounded-md text-xs"
        variant="outline"
        disabled={!ready}
        aria-disabled={pending}
        onClick={() => {
          if (!pending) void dismiss();
        }}
      >
        Hide checklist
      </Button>
      {restoreFailed && (
        <p role="alert">Could not confirm your checklist preference. Reload to try again.</p>
      )}
      {error && <p role="alert">Could not confirm the checklist change. Try again.</p>}
    </div>
  );
}
