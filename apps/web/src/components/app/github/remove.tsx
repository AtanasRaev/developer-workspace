"use client";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { refreshAfterChange, type Changes } from "./changes";
import { message, request } from "./request";

export function Remove({
  path,
  body,
  confirm,
  label = "Remove attachment",
  onRemoved,
  description,
  changes,
}: {
  path: string;
  body?: { associationId: string } | { revision: number };
  confirm: boolean;
  label?: string;
  description: string;
  changes?: Changes;
  onRemoved?: () => void;
}) {
  const router = useRouter();
  const [asking, ask] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const lock = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  function remove() {
    if (lock.current || changes?.pending) return;
    if (confirm && !asking) {
      ask(true);
      return;
    }
    lock.current = true;
    setError("");
    start(async () => {
      try {
        if (changes) {
          const outcome = await changes.send({
            path,
            body,
            method: "DELETE",
            description,
            retryLabel: "Retry removal",
          });
          if (!outcome || outcome.error) {
            setError(outcome?.text ?? "");
            return;
          }
        } else await request(path, { method: "DELETE", body });
        const button = trigger.current;
        const group = button?.closest("[data-links]");
        if (button && group) {
          const actions = Array.from(group.querySelectorAll<HTMLButtonElement>("[data-remove]"));
          const next = actions[actions.indexOf(button) + 1];
          (next ?? group.querySelector<HTMLElement>("h2,h3,[data-heading]"))?.focus();
        }
        if (onRemoved) onRemoved();
        else router.refresh();
      } catch (e) {
        if (refreshAfterChange(e)) router.refresh();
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
        <Button
          data-remove
          aria-description={description}
          ref={trigger}
          variant="outline"
          disabled={pending || (!!changes?.outcome?.retry && changes.outcome.retry.path !== path)}
          onClick={remove}
        >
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
