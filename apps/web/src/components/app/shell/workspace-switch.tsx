"use client";
import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { apiFetch } from "@/lib/api/client";
import type { WorkspaceListItem, Pagination } from "@devws/contracts";
import { useRef, useState, useEffect, useLayoutEffect, type ReactNode } from "react";
import { shouldRedirectOnExpiry } from "../session-keep-alive";
import { Icon } from "@/components/ui/icon";
import { Menu } from "@/components/ui/menu";
import { WORKSPACE_ROLE_LABELS } from "../workspace-role-labels";

type Choice = Pick<WorkspaceListItem, "id" | "name" | "role" | "type">;

export function WorkspaceSwitch({
  summary,
  settings,
  teamId,
}: {
  settings?: ReactNode;
  summary: ReactNode;
  teamId?: string;
}) {
  const separator = useRef<HTMLHRElement>(null);
  const request = useRef<AbortController | null>(null);
  const [items, setItems] = useState<Choice[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "end">("idle");
  const loading = status === "loading";
  const pressedWhileLoading = useRef<MouseEvent | null>(null);
  const focusTarget = useRef<string | null>(null);
  useEffect(() => {
    function release(event: MouseEvent) {
      const press = pressedWhileLoading.current;
      if (!press || event.button !== 0) return;
      // Only a release on the same button can still send a click to it.
      if (event.target !== press.target) pressedWhileLoading.current = null;
      else
        setTimeout(() => {
          if (pressedWhileLoading.current === press) pressedWhileLoading.current = null;
        }, 0);
    }
    window.addEventListener("mouseup", release, true);
    return () => {
      window.removeEventListener("mouseup", release, true);
      request.current?.abort();
    };
  }, []);
  useLayoutEffect(() => {
    if (focusTarget.current) document.querySelector<HTMLElement>(focusTarget.current)?.focus();
    focusTarget.current = null;
    const list = separator.current?.parentElement;
    if (list?.querySelector("hr ~ a:focus")) list.scrollTop = list.scrollHeight;
    else if (list) list.style.height = "";
  }, [items, status]);
  async function load(after: string | null, keyboard = false) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    let active = keyboard ? document.activeElement : null;
    if (active) {
      const cancel = () => {
        active = null;
        focusTarget.current = null;
      };
      for (const type of ["pointerdown", "keydown", "focusin", "wheel"])
        window.addEventListener(type, cancel, {
          capture: true,
          passive: true,
          signal: controller.signal,
        });
    }
    setStatus("loading");
    try {
      const query = new URLSearchParams({ limit: "20" });
      if (after) query.set("cursor", after);
      const response = await apiFetch("/api/v1/workspaces?" + query, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (response.status === 401) {
        if (shouldRedirectOnExpiry()) changeDocument("replace", "/sign-in");
        else setStatus("idle");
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
      if (active && document.activeElement === active)
        focusTarget.current = next[0]
          ? "#choice-" + next[0].id
          : after
            ? "#teams-end"
            : '.workspace-list > a[href="/app"]';
    } catch {
      if (!controller.signal.aborted) setStatus("error");
    }
  }
  return (
    <Menu
      onToggle={(open) => {
        request.current?.abort();
        // A footer link can already have focus or a press before hydration.
        // Keep it under the pointer while the Teams appear above it.
        const list = separator.current!.parentElement!;
        list.style.height =
          open && list.querySelector("hr ~ a:focus") ? list.offsetHeight + "px" : "";
        setItems([]);
        setCursor(null);
        if (open) void load(null);
      }}
      summary={summary}
    >
      <a href="/app" aria-current={!teamId || undefined}>
        <Icon name="person" />
        Personal
        {!teamId && <Icon name="check" className="ml-auto" />}
      </a>
      {items.map((team) => (
        <a
          id={"choice-" + team.id}
          key={team.id}
          aria-current={team.id === teamId || undefined}
          href={"/app/workspaces/" + team.id + "/projects"}
        >
          <Icon name="team" />
          <span className="pointer-events-none">
            {team.name}{" "}
            <span className="pointer-events-auto block text-xs text-muted-foreground">
              Team · {WORKSPACE_ROLE_LABELS[team.role]}
            </span>
          </span>
          {team.id === teamId && <Icon name="check" className="ml-auto" />}
        </a>
      ))}
      {status === "end" ? (
        <p id="teams-end" tabIndex={-1} className="px-2 py-2">
          All Teams shown
        </p>
      ) : (
        (cursor || status !== "idle") && (
          <button
            type="button"
            aria-disabled={loading}
            onKeyDown={(event) => {
              if ((loading || event.repeat) && (event.key === " " || event.key === "Enter"))
                event.preventDefault();
            }}
            onMouseDown={(event) => {
              // Mouse and pen can release on this same button after an error.
              if (event.button === 0)
                pressedWhileLoading.current = loading ? event.nativeEvent : null;
            }}
            onClick={(event) => {
              if (event.detail && pressedWhileLoading.current) {
                pressedWhileLoading.current = null;
                return;
              }
              if (!loading) void load(cursor, event.detail === 0);
            }}
          >
            <Icon name="down" />
            {loading ? "Loading…" : cursor ? "More Teams" : "Retry"}
          </button>
        )
      )}
      {status === "error" && <p role="alert">Could not load Teams. Try again.</p>}
      <hr ref={separator} />
      <a href="/app/teams/invitations">
        <Icon name="bell" />
        Team invitations
      </a>
      <a href="/app/teams?help=team-workspaces">
        <Icon name="plus" />
        Create Team
      </a>
      {settings}
    </Menu>
  );
}
