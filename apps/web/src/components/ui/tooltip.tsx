"use client";
import { type ReactNode, useState } from "react";

// The control has its own accessible name. This hint also appears on keyboard focus.
export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  const [dismissed, setDismissed] = useState(false);
  return (
    <span
      className="group relative inline-flex"
      onMouseEnter={() => setDismissed(false)}
      onFocus={() => setDismissed(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setDismissed(true);
      }}
    >
      {children}
      {!dismissed && (
        <span
          aria-hidden="true"
          className="absolute top-full right-0 z-10 hidden w-max rounded-md bg-foreground px-2 py-1 text-xs text-background group-focus-within:block group-hover:block"
        >
          {text}
        </span>
      )}
    </span>
  );
}
