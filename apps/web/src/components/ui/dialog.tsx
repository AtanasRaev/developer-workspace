import { Button } from "./button";
import type { ComponentProps } from "react";
import "./dialog.css";

export function Dialog(props: ComponentProps<"dialog">) {
  return <dialog data-slot="dialog" {...props} />;
}

// Keep a tab stop in the modal while every control is disabled.
export function DialogWorking() {
  return (
    <span
      role="status"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Tab") event.preventDefault();
      }}
      ref={(node) => {
        node?.focus();
      }}
      className="rounded-lg"
    >
      <Button disabled>Working…</Button>
    </span>
  );
}
