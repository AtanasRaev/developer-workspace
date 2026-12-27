"use client";
import type { WorkspaceListItem, Pagination } from "@devws/contracts";
import { useRef, useState, useEffect, useLayoutEffect, type ReactNode } from "react";
import { Menu } from "@/components/ui/menu";
import { WORKSPACE_ROLE_LABELS } from "../workspace-role-labels";

type Choice = Pick<WorkspaceListItem, "id" | "name" | "role" | "type">;
const link = "block rounded-md px-2 py-2 wrap-anywhere hover:bg-muted focus-visible:bg-muted";

export function WorkspaceSwitch({ name, children }: { name?: string; children: ReactNode }) {
  const request = useRef<AbortController | null>(null);
  const [items, setItems] = useState<Choice[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
  const release = useRef<Promise<void> | undefined>(undefined);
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
      await release.current;
      if (controller.signal.aborted) return;
      const next = data.filter((item) => item.type === "TEAM");
      setItems(after ? [...items, ...next] : next);
      setCursor(pagination.nextCursor);
      setStatus("idle");
      if (
        button &&
        document.activeElement === button &&
        button.parentElement?.scrollTop === top &&
        next[0]
      )
        focusTarget.current = "choice-" + next[0].id;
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
      label={"Switch workspace" + (name ? " · " + name : "")}
      summary={children}
    >
      <a className={link} href="/app">
        Personal
      </a>
      <a className={link} href="/app/invitations">
        Team invitations
      </a>
      <a className={link} href="/app?help=team-workspaces">
        Create Team
      </a>
      <hr />
      {items.map((team) => (
        <a
          id={"choice-" + team.id}
          key={team.id}
          href={"/app/workspaces/" + team.id + "/projects"}
          className={link}
        >
          {team.name}{" "}
          <span className="block text-xs text-muted-foreground">
            Team · {WORKSPACE_ROLE_LABELS[team.role]}
          </span>
        </a>
      ))}
      {(cursor || status !== "idle") && (
        <button
          className={link + " text-left text-accent-foreground"}
          type="button"
          aria-disabled={status === "loading"}
          onPointerDown={(event) => {
            // Keep the loading row under a second press until the browser finishes the tap.
            if (status !== "loading") return;
            const row = event.currentTarget;
            row.setPointerCapture(event.pointerId);
            release.current = new Promise((resolve) => {
              row.addEventListener(
                "lostpointercapture",
                () => requestAnimationFrame(() => resolve()),
                { once: true },
              );
            });
          }}
          onClick={(event) =>
            status !== "loading" &&
            void load(cursor, event.detail === 0 ? event.currentTarget : undefined)
          }
        >
          {status === "loading" ? "Loading…" : cursor ? "More Teams" : "Retry"}
        </button>
      )}
      {status === "error" && <p role="alert">Could not load Teams. Try again.</p>}
    </Menu>
  );
}
