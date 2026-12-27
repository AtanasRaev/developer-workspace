"use client";
import type { WorkspaceListItem, Pagination } from "@devws/contracts";
import { useRef, useState, useEffect, useLayoutEffect, type ReactNode } from "react";
import { Menu } from "@/components/ui/menu";
import { WORKSPACE_ROLE_LABELS } from "../workspace-role-labels";

type Choice = Pick<WorkspaceListItem, "id" | "name" | "role" | "type">;

export function WorkspaceSwitch({
  summary,
  children,
}: {
  summary: ReactNode;
  children: ReactNode;
}) {
  const request = useRef<AbortController | null>(null);
  const [items, setItems] = useState<Choice[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "end">("idle");
  const loading = status === "loading";
  const pressedWhileLoading = useRef(false);
  const focusTarget = useRef<string | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useLayoutEffect(() => {
    if (focusTarget.current) document.getElementById(focusTarget.current)?.focus();
    focusTarget.current = null;
  }, [items]);
  async function load(after: string | null, button?: HTMLButtonElement) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const active = document.activeElement;
    const top = button?.parentElement?.scrollTop;
    if (button) {
      const cancel = () => {
        button = undefined;
        focusTarget.current = null;
      };
      for (const type of ["pointerdown", "keydown", "focusin", "wheel"])
        window.addEventListener(type, cancel, { capture: true, signal: controller.signal });
    }
    setStatus("loading");
    try {
      const query = new URLSearchParams({ limit: "20" });
      if (after) query.set("cursor", after);
      const response = await fetch("/api/v1/workspaces?" + query, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (response.status === 401) {
        window.location.replace("/sign-in");
        return;
      }
      if (!response.ok) throw new Error();
      const { data, pagination }: { data: Choice[]; pagination: Pagination } =
        await response.json();
      if (controller.signal.aborted) return;
      const next = data.filter((item) => item.type === "TEAM");
      setItems(after ? [...items, ...next] : next);
      setCursor(pagination.nextCursor);
      setStatus(after && !pagination.nextCursor ? "end" : "idle");
      if (button && document.activeElement === active && button.parentElement?.scrollTop === top)
        focusTarget.current = next[0] ? "choice-" + next[0].id : "teams-end";
    } catch {
      if (!controller.signal.aborted) setStatus("error");
    }
  }
  return (
    <Menu
      onToggle={(open) => {
        request.current?.abort();
        setItems([]);
        setCursor(null);
        if (open) void load(null);
      }}
      summary={summary}
    >
      {children}
      {items.map((team) => (
        <a id={"choice-" + team.id} key={team.id} href={"/app/workspaces/" + team.id + "/projects"}>
          {team.name}{" "}
          <span className="block text-xs text-muted-foreground">
            Team · {WORKSPACE_ROLE_LABELS[team.role]}
          </span>
        </a>
      ))}
      {status === "end" ? (
        <p id="teams-end" tabIndex={-1} className="px-2 py-2">
          All Teams shown
        </p>
      ) : (
        (cursor || status !== "idle") && (
          <button
            className="text-left text-accent-foreground"
            type="button"
            aria-disabled={loading}
            onKeyDown={(event) => {
              if ((loading || event.repeat) && (event.key === " " || event.key === "Enter"))
                event.preventDefault();
            }}
            onMouseDown={() => {
              // Mouse and pen can release on this same button after an error.
              pressedWhileLoading.current = loading;
            }}
            onClick={(event) =>
              !loading &&
              (!event.detail || !pressedWhileLoading.current) &&
              void load(cursor, event.detail === 0 ? event.currentTarget : undefined)
            }
          >
            {loading ? "Loading…" : cursor ? "More Teams" : "Retry"}
          </button>
        )
      )}
      {status === "error" && <p role="alert">Could not load Teams. Try again.</p>}
    </Menu>
  );
}
