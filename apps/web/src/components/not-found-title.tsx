"use client";

import { useLayoutEffect } from "react";

export function NotFoundTitle() {
  useLayoutEffect(() => {
    // The server can send the requested title before it knows the result.
    const correct = () => {
      if (document.title !== "Page not found · DevAxis")
        document.title = "Page not found · DevAxis";
    };
    correct();
    const observer = new MutationObserver(correct);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);
  return <span hidden id="page-not-found" />;
}
