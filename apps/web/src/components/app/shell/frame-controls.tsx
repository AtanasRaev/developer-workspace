"use client";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SidePanel } from "@/components/ui/surfaces";
import { Tooltip } from "@/components/ui/tooltip";

const titles: Record<string, string> = {
  clients: "Clients",
  "development-cost-report": "Development cost report",
  "herdr-devices": "Herdr devices",
  "herdr-monitoring": "Herdr monitoring",
  members: "Team members",
  presence: "Online presence",
  projects: "Projects",
  settings: "Workspace settings",
  time: "Time overview",
  "work-status": "Work status",
  tasks: "Tasks",
  "time-entries": "Time",
  reports: "Received reports",
  invoices: "Invoices",
  new: "Prepare invoice",
  print: "Print invoice",
};

function pageTitle(path: string) {
  if (path.startsWith("/admin/feedback/")) return "Feedback details";
  if (path === "/admin/feedback") return "Feedback";
  if (path.startsWith("/admin/users/")) return "User details";
  if (path === "/admin") return "Platform administration";
  if (path === "/app") return "Overview";
  if (path === "/app/settings") return "Account settings";
  if (path === "/app/settings/feedback") return "My feedback";
  if (path === "/app/invitations") return "Team invitations";
  const parts = path.split("/");
  const detail: Record<string, string> = {
    projects: "Project",
    tasks: "Task",
    "time-entries": "Time entry",
    invoices: "Invoice",
  };
  return titles[parts.at(-1)!] ?? detail[parts.at(-2)!] ?? "Workspace";
}

export function HeaderTitle() {
  return (
    <span className="text-lg font-semibold tracking-tight sm:text-title">
      {pageTitle(usePathname())}
    </span>
  );
}

export function NavigationLink({ href, children }: { href: string; children: ReactNode }) {
  const path = usePathname();
  const current = path === href || (href !== "/app" && path.startsWith(href + "/"));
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

const narrow = "(width < 64rem)";
function subscribe(notify: () => void) {
  const media = matchMedia(narrow);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

export function Sidebar({
  children,
  brand,
  toggle,
  open,
  close,
}: {
  children: ReactNode;
  brand: ReactNode;
  toggle: ReactNode;
  open: ReactNode;
  close: ReactNode;
}) {
  const mobile = useSyncExternalStore(
    subscribe,
    () => matchMedia(narrow).matches,
    () => false,
  );
  const panel = useRef<HTMLDialogElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const expand = useRef<HTMLButtonElement>(null);
  const collapse = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) (collapsed ? expand : collapse).current?.focus();
    moved.current = false;
  }, [collapsed]);
  function change() {
    moved.current = true;
    setCollapsed(!collapsed);
  }
  const content = (
    <div className="flex min-h-full flex-col px-3.5 pb-2">
      <div className="flex min-h-bar items-center justify-between gap-2 pl-2">
        {brand}
        {mobile ? (
          <button
            type="button"
            className="rounded-md p-2 hover:bg-muted"
            aria-label="Close menu"
            onClick={() => panel.current?.close()}
          >
            {close}
          </button>
        ) : (
          <Tooltip text="Collapse sidebar">
            <button
              type="button"
              className="rounded-md p-2 text-muted-foreground hover:bg-muted"
              ref={collapse}
              aria-label="Collapse sidebar"
              onClick={change}
            >
              {toggle}
            </button>
          </Tooltip>
        )}
      </div>
      {children}
    </div>
  );
  if (mobile)
    return (
      <>
        <button
          type="button"
          id="open-menu"
          aria-label="Open menu"
          aria-haspopup="dialog"
          className="absolute top-4 left-2 rounded-md p-2 hover:bg-muted print:hidden"
          onClick={() => panel.current?.showModal()}
        >
          {open}
        </button>
        <SidePanel
          aria-label="Navigation"
          ref={panel}
          onClick={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("a[href]") &&
              !event.defaultPrevented
            )
              panel.current?.close();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Tab") return;
            const controls = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>("a[href],summary,button:enabled"),
            ).filter((control) => control.checkVisibility());
            const first = controls[0];
            const last = controls.at(-1);
            if (event.target === (event.shiftKey ? first : last)) {
              event.preventDefault();
              (event.shiftKey ? last : first)?.focus();
            }
          }}
        >
          {content}
        </SidePanel>
      </>
    );
  if (collapsed)
    return (
      <button
        type="button"
        id="open-menu"
        ref={expand}
        className="absolute top-4 left-2 rounded-md p-2 hover:bg-muted print:hidden"
        aria-label="Expand sidebar"
        onClick={change}
      >
        {toggle}
      </button>
    );
  return (
    <aside className="sticky top-0 hidden h-dvh w-sidebar shrink-0 overflow-auto border-r bg-sidebar lg:block print:hidden">
      {content}
    </aside>
  );
}
