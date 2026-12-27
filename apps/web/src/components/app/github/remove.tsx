"use client";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { message, request } from "./request";

export function Remove({
  path,
  body,
  confirm,
  label = "Remove attachment",
  onRemoved,
}: {
  path: string;
  body?: { associationId: string } | { revision: number };
  confirm: boolean;
  label?: string;
  onRemoved?: () => void;
}) {
  const router = useRouter();
  const [asking, ask] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const lock = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  function remove() {
    if (lock.current) return;
    if (confirm && !asking) {
      ask(true);
      return;
    }
    lock.current = true;
    start(async () => {
      try {
        await request(path, { method: "DELETE", body });
        if (onRemoved) onRemoved();
        else router.refresh();
      } catch (e) {
        setError(message(e, "The server did not confirm removal. Try again."));
      } finally {
        lock.current = false;
      }
    });
  }
  return (
    <div className="grid gap-2">
      {asking && <p>You might not be able to link this item again.</p>}
      <div className="flex flex-wrap gap-2">
        <Button ref={trigger} variant="outline" disabled={pending} onClick={remove}>
          {pending ? "Removing…" : asking ? "Confirm remove" : label}
        </Button>
        {asking && (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => {
              ask(false);
              trigger.current?.focus();
            }}
          >
            Cancel
          </Button>
        )}
      </div>
      {error && (
        <p
          role="alert"
          tabIndex={-1}
          ref={(node) => {
            node?.focus();
          }}
        >
          {error}
        </p>
      )}
    </div>
  );
}
