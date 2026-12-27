"use client";

import { useEffect } from "react";

// The stream can insert a heading in a hidden container before it shows the page.
export function focusHeading(id: "get-started" | "team-workspaces", link?: HTMLAnchorElement) {
  const events = new AbortController();
  const observer = new MutationObserver(move);
  function cancel() {
    observer.disconnect();
    events.abort();
  }
  function move() {
    const heading = document.getElementById(id);
    if (!heading?.offsetHeight || getComputedStyle(heading).visibility !== "visible") return;
    cancel();
    link?.closest<HTMLElement>("[popover]")?.hidePopover?.();
    heading.focus();
    if (document.activeElement !== heading) return;
    heading.scrollIntoView();
    if (link && id === "team-workspaces" && location.hash !== "#" + id)
      history.pushState(null, "", "#" + id);
  }
  for (const type of ["focusin", "pointerdown", "keydown", "popstate", "pagehide"])
    window.addEventListener(type, cancel, { capture: true, signal: events.signal });
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributeFilter: ["hidden", "style", "class"],
  });
  move();
  return cancel;
}

export function OverviewFocus() {
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    if (location.hash === "#team-workspaces") return focusHeading("team-workspaces");
    if (new URLSearchParams(location.search).get("help") === "get-started")
      return focusHeading("get-started");
  }, []);
  return null;
}
