"use client";

import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { apiFetch } from "@/lib/api/client";
import type { BillingSession } from "@devws/contracts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { billingErrorMessage } from "@/modules/billing/presentation";

type BillingAction = "checkout" | "portal";
const subscribeToHydration = () => () => {};

export function BillingActions({
  showUpgrade,
  showManage,
}: {
  showUpgrade: boolean;
  showManage: boolean;
}) {
  const ready = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  const inFlight = useRef(false);
  const [pending, setPending] = useState<BillingAction | null>(null);
  const [message, setMessage] = useState("");
  const alert = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (message) alert.current?.focus();
  }, [message]);

  async function openBilling(action: BillingAction) {
    if (!ready || inFlight.current) return;
    inFlight.current = true;
    setPending(action);
    setMessage("");
    try {
      const response = await apiFetch(`/api/v1/account/billing/${action}`, { method: "POST" });
      if (response.status === 401) return changeDocument("replace", "/sign-in");
      if (response.ok) {
        const { data } = (await response.json()) as { data?: Partial<BillingSession> };
        if (typeof data?.url === "string" && new URL(data.url).protocol === "https:") {
          changeDocument("assign", data.url);
          return;
        }
      } else {
        await response.text();
      }
      setMessage(billingErrorMessage(response.status));
    } catch {
      setMessage(billingErrorMessage(0));
    }
    inFlight.current = false;
    setPending(null);
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        {showUpgrade && (
          <Button
            disabled={!ready || pending !== null}
            onClick={() => void openBilling("checkout")}
          >
            {pending === "checkout" ? "Opening Checkout…" : "Upgrade to Pro"}
          </Button>
        )}
        {showManage && (
          <Button
            variant="outline"
            disabled={!ready || pending !== null}
            onClick={() => void openBilling("portal")}
          >
            {pending === "portal" ? "Opening billing…" : "Manage billing"}
          </Button>
        )}
      </div>
      <noscript>
        <p>Enable JavaScript to open billing.</p>
      </noscript>
      {message && (
        <p role="alert" ref={alert} tabIndex={-1}>
          {message}
        </p>
      )}
    </div>
  );
}
