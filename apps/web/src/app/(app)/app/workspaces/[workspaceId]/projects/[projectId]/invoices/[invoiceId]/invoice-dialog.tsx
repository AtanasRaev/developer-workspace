import type { ComponentProps } from "react";
import { ChangeDialog } from "@/components/app/projects/change-dialog";

export function InvoiceDialog(props: ComponentProps<typeof ChangeDialog>) {
  return (
    <div
      className="print:hidden"
      onKeyDown={(event) => {
        if (event.key !== "Tab" || props.pending) return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>(
          "input:enabled, button:enabled",
        );
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}
    >
      <ChangeDialog {...props} />
    </div>
  );
}
