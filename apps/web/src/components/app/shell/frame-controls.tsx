"use client";
import { usePathname } from "next/navigation";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
    () => null,
  );
  const panel = useRef<HTMLDialogElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (mobile && wasOpen.current) panel.current?.showModal();
    wasOpen.current = false;
  }, [mobile]);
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
        <button
          type="button"
          popoverTarget={mobile === null ? "server-menu" : undefined}
          popoverTargetAction="hide"
          className="rounded-md p-2 hover:bg-muted lg:hidden"
          aria-label="Close menu"
          onClick={() => panel.current?.close()}
        >
          {close}
        </button>
        <div className="hidden lg:flex">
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
        </div>
      </div>
      {children}
    </div>
  );
  const trigger = (
    <button
      type="button"
      id="open-menu"
      aria-label="Open menu"
      aria-haspopup="dialog"
      popoverTarget={mobile === null ? "server-menu" : undefined}
      className="absolute top-4 left-2 rounded-md p-2 hover:bg-muted lg:hidden print:hidden"
      onClick={() => panel.current?.showModal()}
    >
      {open}
    </button>
  );
  if (mobile)
    return (
      <>
        {trigger}
        <SidePanel
          aria-label="Navigation"
          ref={panel}
          closedby="any"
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
    <>
      {mobile === null && trigger}
      <aside
        id="server-menu"
        popover={mobile === null ? "auto" : undefined}
        ref={(element) => {
          if (element)
            return () => {
              wasOpen.current = element.matches(":popover-open");
            };
        }}
        className="fixed inset-0 m-0 h-dvh w-80 max-w-[90vw] shrink-0 overflow-auto border-r bg-sidebar text-foreground backdrop:bg-black/60 lg:sticky lg:block lg:w-sidebar print:hidden"
      >
        {content}
      </aside>
    </>
  );
}
