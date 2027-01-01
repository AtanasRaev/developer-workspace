"use client";

import { createContext, type ReactNode, useRef, useState } from "react";

type Status = { refusal: number } | "restored";
export const ProjectArchive = createContext<{
  status?: Status;
  refuse: () => void;
  clear: () => void;
  keepPage: () => boolean;
} | null>(null);

export function ProjectEntry({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const [status, setStatus] = useState<Status>();
  // A timer read can start before the form reports the first refusal.
  const refusals = useRef(0);
  function refuse() {
    setStatus({ refusal: ++refusals.current });
  }
  function keepPage() {
    return refusals.current > 0;
  }
  function clear() {
    if (keepPage()) setStatus("restored");
  }
  return (
    <ProjectArchive value={enabled ? { status, refuse, clear, keepPage } : null}>
      {children}
    </ProjectArchive>
  );
}
