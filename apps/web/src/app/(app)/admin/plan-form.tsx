"use client";

import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { useHydrated } from "@/components/app/use-hydrated";
import { apiFetch } from "@/lib/api/client";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PLAN_CATALOG } from "@/modules/plans/catalog";

type PlanFormProps =
  | { userId: string; grantId?: undefined; maxReasonLength: number }
  | { userId: string; grantId: string; maxReasonLength?: undefined };

export function PlanForm({ userId, grantId, maxReasonLength }: PlanFormProps) {
  const ready = useHydrated();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const alert = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (message) alert.current?.focus();
  }, [message]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const endsAt = data.get("endsAt");
    const path = `/api/v1/admin/users/${userId}/grants`;
    setPending(true);
    setMessage("");
    try {
      const result = grantId
        ? await apiFetch(`${path}/${grantId}`, { method: "DELETE" })
        : await apiFetch(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              plan: data.get("plan"),
              reason: data.get("reason"),
              ...(endsAt ? { endsAt: `${endsAt}:00Z` } : {}),
            }),
          });
      if (result.status === 401) return changeDocument("replace", "/sign-in");
      await result.text();
      if (result.ok) {
        form.reset();
        if (grantId) document.getElementById("history-heading")?.focus();
        router.refresh();
      } else if (result.status === 409) {
        setMessage(
          "The user already has an active grant. Revoke it before you add a different grant.",
        );
      } else if (result.status === 400) {
        setMessage("Enter a reason and check that the end time, if set, is in the future.");
      } else {
        setMessage("The request failed. Refresh the page and try again.");
      }
    } catch {
      setMessage("The server did not confirm the change. Check the plan before you try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      method="post"
      action={`/admin/users/${userId}`}
      onSubmit={submit}
      className="grid justify-items-start gap-2"
    >
      {!grantId && (
        <>
          <Label htmlFor="grant-plan">Plan</Label>
          <select
            id="grant-plan"
            name="plan"
            defaultValue="PRO"
            className="h-8 rounded-md border border-input bg-background px-2"
          >
            {Object.values(PLAN_CATALOG).map(({ name, label }) => (
              <option key={name} value={name}>
                {label}
              </option>
            ))}
          </select>
          <Label htmlFor="grant-end">End date and time (UTC, optional)</Label>
          <Input id="grant-end" name="endsAt" type="datetime-local" />
          <Label htmlFor="grant-reason">Reason</Label>
          <Input id="grant-reason" name="reason" maxLength={maxReasonLength} required />
        </>
      )}
      <Button type="submit" variant={grantId ? "outline" : "default"} disabled={!ready || pending}>
        {grantId ? (pending ? "Revoking…" : "Revoke grant") : pending ? "Granting…" : "Grant plan"}
      </Button>
      {message && (
        <p role="alert" ref={alert} tabIndex={-1}>
          {message}
        </p>
      )}
    </form>
  );
}
