"use client";

import { createContext, type ReactNode, useRef, useState } from "react";

export const EntryDraft = createContext<{
  hasDraft: () => boolean;
  edit: (dirty: boolean) => void;
  archived: boolean;
  setArchived: (value: boolean) => void;
} | null>(null);

export function ProjectEntry({ children }: { children: ReactNode }) {
  // Read the latest edit state even if the form changed during a timer request.
  const dirty = useRef(false);
  const [archived, setArchived] = useState(false);
  function edit(value: boolean) {
    dirty.current = value;
  }
  return (
    <EntryDraft value={{ hasDraft: () => dirty.current, edit, archived, setArchived }}>
      {children}
    </EntryDraft>
  );
}
