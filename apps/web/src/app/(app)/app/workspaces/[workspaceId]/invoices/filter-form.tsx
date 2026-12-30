"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";

export function FilterForm({
  action,
  applied,
  summary,
  children,
}: {
  action: string;
  applied: Record<string, string>;
  summary: ReactNode;
  children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const element = form.current!;
    function check() {
      const values = new FormData(element);
      setPending(Object.entries(applied).some(([name, value]) => values.get(name) !== value));
    }
    // History navigation can restore form values without an input event.
    let frame = requestAnimationFrame(check);
    function restore() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(check);
    }
    element.addEventListener("input", check);
    element.addEventListener("change", check);
    window.addEventListener("pageshow", restore);
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener("input", check);
      element.removeEventListener("change", check);
      window.removeEventListener("pageshow", restore);
    };
  }, [applied]);
  return (
    <>
      <form
        ref={form}
        action={action}
        method="get"
        autoComplete="off"
        className="grid grid-cols-2 items-end gap-3 rounded-xl border bg-card p-4 md:grid-cols-4"
      >
        {children}
      </form>
      <div>
        <p>{summary}</p>
        <p role="status" className="font-medium">
          {pending && "Filter changes are not applied yet."}
        </p>
      </div>
    </>
  );
}
