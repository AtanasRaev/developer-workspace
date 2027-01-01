"use client";
import { usePathname } from "next/navigation";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useHydrated } from "../use-hydrated";
import { SESSION_EXPIRED, PAGE_READY } from "../session-keep-alive";
import { Tooltip } from "@/components/ui/tooltip";

const titles: Record<string, string> = {
  finances: "Finances",
  clients: "Finances",
  budgets: "Finances",
  "development-cost-report": "Finances",
  "herdr-devices": "AI agents",
  "herdr-monitoring": "AI agents",
  alerts: "AI agents",
  names: "AI agents",
  history: "AI agents",
  management: "Team",
  invitations: "Team",
  team: "Team",
  sharing: "Team",
  projects: "Projects",
  github: "GitHub",
  settings: "Workspace settings",
  time: "Time overview",

  tasks: "Tasks",
  "time-entries": "Time",
  reports: "Received reports",
  invoices: "Invoices",
  print: "Print invoice",
};

const workspaceInvoices =
  /^(\/app\/workspaces\/[^/]+)(?:\/projects\/[^/]+\/invoices\/[^/]+(?:\/print)?|\/invoices)$/;
const sessionPath = /^(\/app\/workspaces\/[^/]+)\/projects\/[^/]+\/sessions\/[^/]+$/;

function pageTitle(path: string) {
  if (workspaceInvoices.test(path)) return "Finances";
  if (/\/projects\/[^/]+\/settings$/.test(path)) return "Project settings";
  if (path.endsWith("/time/new")) return "Add time";
  if (path.includes("/herdr-monitoring/agents/")) return "Agent details";
  if (sessionPath.test(path)) return "Work session";
  if (path.startsWith("/admin/feedback/")) return "Feedback details";
  if (path === "/admin/feedback") return "Feedback";
  if (path.startsWith("/admin/users/")) return "User details";
  if (path === "/admin") return "Platform administration";
  if (path === "/app") return "Overview";
  if (path === "/app/settings") return "Account settings";
  if (path === "/app/settings/feedback") return "My feedback";
  if (path === "/app/teams" || path === "/app/teams/invitations") return "Teams";
  const parts = path.split("/");
  const detail: Record<string, string> = {
    clients: "Finances",
    projects: "Project",
    tasks: "Task",
    "time-entries": "Time entry",
    invoices: "Invoice",
  };
  return titles[parts.at(-1)!] ?? detail[parts.at(-2)!] ?? "Workspace";
}

export function HeaderTitle() {
  return (
    <span className="min-w-0 text-lg font-semibold tracking-tight wrap-anywhere sm:text-title">
      <span aria-hidden="true" className="in-[body:has(#page-not-found)]:hidden">
        {pageTitle(usePathname())}
      </span>
      <span aria-hidden="true" className="hidden in-[body:has(#page-not-found)]:inline">
        Page not found
      </span>
    </span>
  );
}

export function NavigationLink({ href, children }: { href: string; children: ReactNode }) {
  const path = usePathname();
  const section = path
    .replace(workspaceInvoices, "$1/finances")
    .replace(/\/members$/, "/team")
    .replace(sessionPath, "$1/time")
    .replace(/\/(clients(?:\/[^/]+)?|budgets|development-cost-report)$/, "/finances")
    .replace(/\/herdr-devices$/, "/herdr-monitoring");
  const current = section === href || (href !== "/app" && section.startsWith(href + "/"));
  return (
    <a
      href={href}
      aria-current={current ? (path === href ? "page" : "location") : undefined}
      className="flex min-h-10 items-center gap-3 rounded-lg px-3 py-2 text-nav hover:bg-muted aria-[current]:bg-accent aria-[current]:font-semibold aria-[current]:text-accent-foreground"
    >
      {children}
    </a>
  );
}

function useSidebarHints(panel: RefObject<HTMLDivElement | null>, collapsed: boolean) {
  const frame = useRef(0);

  const position = useCallback(
    function align() {
      const menu = panel.current;
      if (!menu) return;
      let visible = false;
      for (const hint of menu.querySelectorAll<HTMLElement>(
        ".sidebar-label, .sidebar-top button + span",
      )) {
        if (getComputedStyle(hint).position !== "fixed" || !hint.getClientRects().length) continue;
        const control = hint.closest("a, summary, button") ?? hint.previousElementSibling!;
        const { top, height } = control.getBoundingClientRect();
        const size = hint.getBoundingClientRect().height;
        const centered = top + (height - size) / 2;
        const y = Math.max(0, Math.min(centered, document.documentElement.clientHeight - size));
        hint.style.setProperty("--hint-top", y + "px");
        visible = true;
      }
      if (visible) {
        window.addEventListener("scroll", align, true);
        window.addEventListener("resize", align);
      } else {
        window.removeEventListener("scroll", align, true);
        window.removeEventListener("resize", align);
      }
    },
    [panel],
  );

  // Wait for :hover, focus and Escape dismissal to take effect before measuring.
  function schedule() {
    if (!collapsed) return;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(position);
  }

  useLayoutEffect(() => {
    if (collapsed) position();
    return () => {
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      cancelAnimationFrame(frame.current);
    };
  }, [collapsed, position]);

  return schedule;
}

export function Sidebar({
  children,
  brand,
  defaultCollapsed,
  secure,
  toggle,
}: {
  children: ReactNode;
  brand: ReactNode;
  defaultCollapsed: boolean;
  secure: boolean;
  toggle: ReactNode;
}) {
  const ready = useHydrated();
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const panel = useRef<HTMLDivElement>(null);
  const schedule = useSidebarHints(panel, collapsed);
  // Repeat after hydration to include the Next.js route announcer.
  useLayoutEffect(() => {
    const menu = panel.current!;
    if (!menu.showPopover || !CSS.supports("selector(:popover-open)")) return;
    const narrow = matchMedia("(width < 64rem)");
    function reset(event?: Event) {
      // A resize notification can arrive after the first press on Open menu.
      if (event?.type === "change" && narrow.matches && menu.matches(":popover-open")) return;
      menu.hidePopover();
      menu.querySelector("details")?.removeAttribute("open");
    }
    const trigger = document.getElementById("open-menu")!;
    const first = menu.querySelector("a")!;
    // Native popovers use autofocus as soon as the panel becomes visible.
    first.autofocus = true;
    function modal(open: boolean) {
      for (const element of document.querySelectorAll<HTMLElement>(
        "body > a, next-route-announcer, #open-menu, #server-menu + div",
      ))
        element.inert = open;
      menu.role = open ? "dialog" : null;
      menu.ariaLabel = open ? "Navigation" : null;
      menu.ariaModal = open ? "true" : null;
    }
    function toggle(event: ToggleEvent) {
      const open = event.newState === "open";
      modal(open);
      if (!open) {
        menu.querySelector("details")?.removeAttribute("open");
        const focus = () => trigger.focus({ preventScroll: true });
        if (document.body.hidden)
          window.addEventListener(PAGE_READY, focus, { ...options, once: true });
        else focus();
      }
    }
    function containFocus(event: KeyboardEvent) {
      if (event.key !== "Tab" || !menu.matches(":popover-open")) return;
      const last =
        Array.from(menu.querySelectorAll<HTMLButtonElement>(".sidebar-profile button:enabled")).at(
          -1,
        ) ?? menu.querySelector("#menu-get-started");
      if (
        !menu.contains(document.activeElement) ||
        event.target === (event.shiftKey ? first : last)
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
    // The viewport can change while the scripts load.
    if (!narrow.matches && menu.matches(":popover-open")) reset();
    if (menu.matches(":popover-open")) {
      modal(true);
      if (!menu.contains(document.activeElement)) first.focus();
    }
    const events = new AbortController();
    const options = { signal: events.signal };
    document.addEventListener("keydown", containFocus, options);
    menu.addEventListener("beforetoggle", toggle, options);
    narrow.addEventListener("change", reset, options);
    window.addEventListener("pagehide", reset, options);
    window.addEventListener(SESSION_EXPIRED, reset, options);
    window.addEventListener(
      "pageshow",
      (event) => {
        if (event.persisted) reset();
      },
      options,
    );
    window.addEventListener("popstate", reset, options);
    return () => {
      events.abort();
      modal(false);
      first.autofocus = false;
    };
  }, [ready]);
  const toggleLabel = collapsed ? "Expand sidebar" : "Collapse sidebar";
  function change() {
    const value = collapsed ? "expanded" : "collapsed";
    document.cookie = `devaxis-sidebar=${value}; Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;
    setCollapsed(!collapsed);
  }
  return (
    <div
      id="server-menu"
      popover="auto"
      ref={panel}
      onFocus={schedule}
      onBlur={schedule}
      onMouseOver={schedule}
      onMouseOut={schedule}
      onKeyDown={schedule}
      className="static m-0 block w-full max-w-none shrink-0 border-0 bg-transparent p-0 text-foreground lg:sticky lg:top-0 lg:z-10 lg:h-dvh lg:w-auto lg:overflow-clip"
      onClick={(event) => {
        if (
          !event.defaultPrevented &&
          event.target instanceof Element &&
          event.target.closest("a[href]")
        )
          event.currentTarget.hidePopover?.();
      }}
    >
      <aside
        data-collapsed={collapsed}
        className="min-w-0 overflow-auto overscroll-contain border-r bg-sidebar wrap-anywhere lg:h-full lg:w-sidebar"
      >
        <div className="sidebar-content flex min-h-full flex-col px-3.5 pb-2">
          <div className="sidebar-top flex min-h-bar items-center justify-between gap-2 pl-2">
            {brand}
            <div className="hidden lg:flex">
              <Tooltip text={toggleLabel}>
                <button
                  type="button"
                  className="rounded-md p-2 text-muted-foreground hover:bg-muted"
                  aria-label={toggleLabel}
                  disabled={!ready}
                  onClick={change}
                >
                  {toggle}
                </button>
              </Tooltip>
            </div>
          </div>
          {children}
        </div>
      </aside>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Dismiss navigation"
        popoverTarget="server-menu"
        popoverTargetAction="hide"
        className="menu-control hidden flex-1 bg-black/60"
      />
    </div>
  );
}
