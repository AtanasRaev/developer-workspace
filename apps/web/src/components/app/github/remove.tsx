"use client";
import { useRouter } from "next/navigation";
import { ProjectArchive } from "../time-entries/project-entry";
import { lazy, Suspense, useContext, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Change } from "./change-dialog";

const ChangeDialog = lazy(() => import("./change-dialog"));

export function Remove({
  path,
  body,
  confirm,
  label = "Remove attachment",
  description,
  onRemove,
}: {
  path: string;
  body?: { associationId: string } | { revision: number };
  confirm: boolean;
  label?: string;
  description: string;
  onRemove?: (change: Change) => void;
}) {
  const router = useRouter();
  const archive = useContext(ProjectArchive);
  const [asking, ask] = useState(false);
  const [change, setChange] = useState<Change>();
  const trigger = useRef<HTMLButtonElement>(null);
  function close() {
    setChange(undefined);
    ask(false);
    const button = trigger.current!;
    const group = button.closest("[data-links]")!;
    const actions = Array.from(group.querySelectorAll<HTMLButtonElement>("[data-remove]"));
    const next = actions[actions.indexOf(button) + 1];
    (next ?? group.querySelector<HTMLElement>("h2,h3,[data-heading]"))?.focus();
    if (!archive?.status) router.refresh();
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
          disabled={!!change}
          onClick={() => {
            if (confirm && !asking) ask(true);
            else (onRemove ?? setChange)({ path, body, method: "DELETE", description });
          }}
        >
          {asking ? "Confirm remove" : label}
        </Button>
        {asking && (
          <Button
            variant="outline"
            disabled={!!change}
            onClick={() => {
              ask(false);
              trigger.current?.focus();
            }}
          >
            Cancel
          </Button>
        )}
      </div>
      {change && (
        <Suspense fallback={<p role="status">Opening…</p>}>
          <ChangeDialog change={change} close={close} />
        </Suspense>
      )}
    </div>
  );
}
