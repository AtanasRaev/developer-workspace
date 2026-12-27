import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Select({ className, ...props }: ComponentProps<"select">) {
  return (
    <select
      {...props}
      className={cn(
        "min-h-9 min-w-0 rounded-lg border border-input bg-card px-2 text-sm",
        className,
      )}
    />
  );
}
