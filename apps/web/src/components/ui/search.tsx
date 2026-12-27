import { Input } from "./input";
import { Icon } from "./icon";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Search({
  label,
  ...props
}: Omit<ComponentProps<"input">, "type"> & { label: string }) {
  return (
    <label className="relative block">
      <span className="sr-only">{label}</span>
      <Icon name="search" className="absolute top-2.5 left-3 text-muted-foreground" />
      <Input {...props} type="search" className={cn("pl-10", props.className)} />
    </label>
  );
}
