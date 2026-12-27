import { Icon } from "./icon";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return (
    <input
      data-slot="input"
      className={cn(
        "h-9 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-muted aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm",
        className,
      )}
      {...props}
    />
  );
}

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

export function SegmentedControl({
  label,
  name,
  options,
  defaultValue,
  onChange,
}: {
  label: string;
  name: string;
  options: readonly { label: string; value: string }[];
  defaultValue: string;
  onChange?: ComponentProps<"input">["onChange"];
}) {
  return (
    <fieldset className="flex min-w-0 flex-wrap gap-1 rounded-lg border border-input bg-card p-1">
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className="cursor-pointer rounded-md px-3 py-1 text-sm has-checked:bg-accent has-checked:text-accent-foreground has-focus-visible:outline-2 has-focus-visible:outline-ring"
        >
          <input
            className="sr-only"
            type="radio"
            name={name}
            value={option.value}
            defaultChecked={option.value === defaultValue}
            onChange={onChange}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}
