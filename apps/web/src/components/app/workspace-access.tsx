"use client";

import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

export const AccessDenied = createContext<((notice: string, recovery?: ReactNode) => void) | null>(
  null,
);

export function useWorkspaceDenial() {
  const deny = useContext(AccessDenied);
  return useCallback(
    async (response: Response, signal: AbortSignal) => {
      if (!deny || signal.aborted) return false;
      if (response.status === 401) {
        deny("You are signed out. Sign in again.");
        return true;
      }
      if (response.status !== 404) return false;
      const body = await response.json().catch(() => null);
      if (signal.aborted || body?.error?.code !== "WORKSPACE_NOT_FOUND") return false;
      deny("Checking access…");
      return true;
    },
    [deny],
  );
}

export function clearPrivatePage(reload: boolean, changed = false) {
  // Inline scripts from the initial server render can still contain private labels.
  for (const script of document.querySelectorAll("body script:not([src])")) script.remove();
  if (!reload) return;
  if (changed) {
    // React unmounts the frame. Only remove pending server fragments and
    // their placeholders. The router can still update its own nodes.
    for (const node of document.querySelectorAll(
      'body > div[hidden][id^="S:"], template[id^="P:"], template[id^="B:"]',
    ))
      node.remove();
    // Drop filters, fragments and one-use notices with the previous account.
    // The router's replaceState would copy its tree and render the cleared page again.
    History.prototype.replaceState.call(
      history,
      { workspaceAccessReloaded: true },
      "",
      location.pathname,
    );
    changeDocument("reload");
    return;
  }
  // Keep the reload limit on this history entry, even if the API still denies access.
  if (history.state?.workspaceAccessReloaded) return "retry";
  history.replaceState({ ...history.state, workspaceAccessReloaded: true }, "");
  changeDocument("reload");
}

// The frame also holds private data, including the workspace and account names.
export function WorkspaceAccess({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<ReactNode>();
  const [retry, setRetry] = useState(false);
  const deny = useCallback((text: string, recovery?: ReactNode) => {
    // Unmount the frame and cancel its requests before navigation. A document
    // reload also discards the router's saved responses for Back and Forward.
    flushSync(() => setNotice(recovery ?? text));
    if (clearPrivatePage(!recovery) === "retry") setRetry(true);
  }, []);
  if (notice && typeof notice !== "string") return notice;
  if (notice)
    return (
      <main id="main-content">
        <h1>Access changed</h1>
        <p role="alert" tabIndex={-1} ref={(node) => node?.focus()}>
          {notice}
        </p>
        {retry && (
          <button type="button" onClick={() => changeDocument("reload")}>
            Retry
          </button>
        )}
      </main>
    );
  return <AccessDenied value={deny}>{children}</AccessDenied>;
}
