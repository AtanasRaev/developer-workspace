"use client";

import { createContext, useCallback, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

export const AccessDenied = createContext<(notice: string) => void>(() => {
  throw new Error("Missing workspace frame");
});

// The frame also holds private data, including the workspace and account names.
export function WorkspaceAccess({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState("");
  const deny = useCallback((text: string) => {
    // Unmount the frame and cancel its requests before navigation. A document
    // reload also discards the router's saved responses for Back and Forward.
    flushSync(() => setNotice(text));
    // Inline scripts from the initial server render can still contain private labels.
    for (const script of document.querySelectorAll("body script:not([src])")) script.remove();
    location.reload();
  }, []);
  if (notice)
    return (
      <main id="main-content">
        <p role="alert" tabIndex={-1} ref={(node) => node?.focus()}>
          {notice}
        </p>
      </main>
    );
  return <AccessDenied value={deny}>{children}</AccessDenied>;
}
