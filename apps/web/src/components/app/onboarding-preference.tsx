"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";

async function setHidden(hidden: boolean) {
  const response = await fetch("/api/v1/account/onboarding", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hidden }),
  });
  const result = await response.json();
  if (!response.ok || result.data?.hidden !== hidden) throw new Error();
}

export function GetStartedLink({ children }: { children: React.ReactNode }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const href = "/app?help=get-started#get-started";

  return (
    <div className="shrink-0 text-sm">
      <a
        id="menu-get-started"
        href={href}
        aria-disabled={pending || undefined}
        className="flex min-h-10 items-center gap-3 rounded-lg px-3 text-nav hover:bg-muted"
        onClick={async (event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          if (pending) return;
          const heading = document.getElementById("get-started");
          if (heading) {
            event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover?.();
            heading.focus();
            return;
          }
          setPending(true);
          setError(false);
          try {
            await setHidden(false);
            // Read the saved preference on a fresh page, including after a browser history change.
            const target = new URL(href, window.location.origin);
            if (
              window.location.pathname === target.pathname &&
              window.location.search === target.search
            ) {
              window.location.hash = target.hash;
              window.location.reload();
            } else {
              window.location.assign(target);
            }
          } catch {
            setError(true);
            setPending(false);
          }
        }}
      >
        {children}
        <span className="sidebar-label">Help / Get started</span>
      </a>
      {error && <p role="alert">Could not show Get started. Try again.</p>}
    </div>
  );
}

export function GetStartedHeading({ focus }: { focus: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);

  return (
    <h2 ref={heading} id="get-started" tabIndex={-1} className="text-xl font-semibold">
      Get started
    </h2>
  );
}

function subscribeToHydration() {
  return () => {};
}

export function DismissOnboarding() {
  const router = useRouter();
  const ready = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);

  async function dismiss() {
    setPending(true);
    setError(false);
    try {
      await setHidden(true);
      const url = new URL(window.location.href);
      url.searchParams.delete("help");
      url.hash = "";
      window.history.replaceState(null, "", url);
      (
        document.getElementById("open-menu") ?? document.getElementById("menu-get-started")
      )?.focus();
      router.refresh();
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="grid gap-1">
      <Button
        type="button"
        className="w-fit"
        variant="outline"
        disabled={!ready}
        aria-disabled={pending}
        onClick={() => {
          if (!pending) void dismiss();
        }}
      >
        Hide checklist
      </Button>
      {error && <p role="alert">Could not hide Get started. Try again.</p>}
    </div>
  );
}
