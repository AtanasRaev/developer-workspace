"use client";
import { createContext, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";

type Notice = { path: string; message: string };
export const CreationNotice = createContext<(notice: Notice) => void>(() => {});

// Keep the result through the transition to the project, without putting it in the URL.
export function ProjectLayout({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [notice, setNotice] = useState<Notice>();
  const [previous, setPrevious] = useState(path);
  if (previous !== path) {
    setPrevious(path);
    if (path !== notice?.path) setNotice(undefined);
  }
  return (
    <CreationNotice value={setNotice}>
      {notice?.path === path && (
        <p role="alert" className="mb-4 rounded-xl border p-4 text-warning">
          {notice.message}
        </p>
      )}
      {children}
    </CreationNotice>
  );
}
