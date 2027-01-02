"use client";

import { type ReactNode, useContext, useEffect, useRef } from "react";
import { AccessDenied } from "./workspace-access";

export function useFinanceDenial(resource: "budget" | "client" | "invoice") {
  const deny = useContext(AccessDenied);
  return (kind: "expired" | "denied") => {
    const expired = kind === "expired";
    if (expired && resource === "client") return deny?.("Your session ended. Sign in again.");
    const message = expired
      ? "Your session ended."
      : resource === "invoice"
        ? "You no longer have permission to view this invoice."
        : resource === "budget"
          ? "You no longer have permission to change this budget."
          : "You no longer have permission to manage clients.";
    deny?.(
      message,
      <main id="main-content">
        <h1>Access changed</h1>
        <p
          role="alert"
          tabIndex={-1}
          ref={(node) => {
            node?.focus();
          }}
        >
          {message}
        </p>
        <a className="underline" href={expired ? "/sign-in" : "/app"}>
          {expired ? "Sign in" : "Back to overview"}
        </a>
      </main>,
    );
  };
}

export function SavedNotice({ result, children }: { result: object; children: ReactNode }) {
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    status.current?.focus();
  }, [result]);
  return (
    <p role="status" tabIndex={-1} ref={status}>
      {children}
    </p>
  );
}
