import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex rounded-md bg-accent px-2 py-1 text-xs font-semibold text-accent-foreground">
      {children}
    </span>
  );
}

export function Avatar({ name }: { name: string }) {
  const words = name.trim().split(/\s+/);
  const initials = [words[0], words.length > 1 ? words.at(-1) : undefined]
    .map((word) => Array.from(word ?? "")[0])
    .join("");
  return (
    <span
      aria-hidden="true"
      className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-accent text-sm font-semibold text-accent-foreground uppercase"
    >
      {initials}
    </span>
  );
}

export function Dialog({ className, ...props }: ComponentProps<"dialog">) {
  return (
    <dialog
      className={cn(
        "m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-auto rounded-xl border bg-popover p-5 text-foreground shadow-xl backdrop:bg-black/60",
        className,
      )}
      {...props}
    />
  );
}

export function SidePanel({
  side = "left",
  className,
  ...props
}: ComponentProps<"dialog"> & { side?: "left" | "right" }) {
  return (
    <Dialog
      {...props}
      className={cn(
        "side-panel m-0 h-dvh max-h-dvh w-80 max-w-[90vw] overscroll-contain rounded-none border-0 bg-sidebar p-0",
        side === "right" && "ml-auto",
        className,
      )}
    />
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{children}</p>
  );
}

export function Table({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      className="min-w-0 overflow-x-auto rounded-xl border bg-card"
    >
      <table className="w-full border-collapse text-left text-sm wrap-normal whitespace-nowrap [&_td]:px-4 [&_td]:py-3 [&_th]:bg-muted [&_th]:px-4 [&_th]:py-2 [&_th]:text-xs [&_th]:font-medium [&_th]:text-muted-foreground [&_tr+tr]:border-t">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

// Use links for page tabs. The destination sets aria-current="page".
export function Tabs({ label, children }: { label: string; children: ReactNode }) {
  return (
    <nav
      aria-label={label}
      className="flex flex-wrap gap-x-6 border-b text-nav text-muted-foreground [&_a]:border-b-2 [&_a]:border-transparent [&_a]:py-3 [&_a:hover]:text-foreground [&_a[aria-current]]:border-primary [&_a[aria-current]]:font-semibold [&_a[aria-current]]:text-accent-foreground"
    >
      {children}
    </nav>
  );
}
