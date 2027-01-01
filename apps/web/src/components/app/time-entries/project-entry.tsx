"use client";

import { createContext, type ReactNode, useState } from "react";

// A successful Start clears the notice. This document still has the old project data.
type Status = "archived" | "restored";
export const ProjectArchive = createContext<{
  status?: Status;
  setStatus: (value: Status) => void;
} | null>(null);

export function ProjectEntry({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>();
  return <ProjectArchive value={{ status, setStatus }}>{children}</ProjectArchive>;
}
