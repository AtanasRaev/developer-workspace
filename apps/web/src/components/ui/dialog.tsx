import type { ComponentProps } from "react";
import "./dialog.css";

export function Dialog(props: ComponentProps<"dialog">) {
  return <dialog data-slot="dialog" {...props} />;
}
