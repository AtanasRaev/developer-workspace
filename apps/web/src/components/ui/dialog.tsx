import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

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
