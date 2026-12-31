import { useLayoutEffect, type FormEvent, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogWorking } from "@/components/ui/dialog";

export function ChangeDialog({
  modal,
  title,
  pending,
  dismiss,
  submit,
  label,
  children,
  noValidate,
  disabled,
}: {
  modal: RefObject<HTMLDialogElement | null>;
  title: string;
  pending: boolean;
  dismiss: () => void;
  submit: (event: FormEvent<HTMLFormElement>) => void;
  label: string;
  children: ReactNode;
  noValidate?: boolean;
  disabled?: boolean;
}) {
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, [modal]);

  return (
    <Dialog
      ref={modal}
      aria-labelledby="change-title"
      onKeyDownCapture={(e) => {
        if (e.key === "Tab") {
          const controls = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>(
              "a[href],button,input,select,textarea,[tabindex],summary",
            ),
          ).filter(
            (node) =>
              node.tabIndex >= 0 && !node.matches(":disabled") && node.getClientRects().length,
          );
          const edge = e.shiftKey ? controls[0] : controls.at(-1);
          if (!controls.length || document.activeElement === edge) {
            e.preventDefault();
            (e.shiftKey ? controls.at(-1) : controls[0])?.focus();
          }
        }
        if (e.key !== "Escape") return;
        // Handle Escape before a date field can send multiple cancel events.
        e.preventDefault();
        if (!pending && !e.repeat) dismiss();
      }}
      onClose={(e) => {
        // The parent unmounts the dialog when it accepts dismissal.
        const dialog = e.currentTarget;
        if (dialog.isConnected && !dialog.open) dialog.showModal();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) dismiss();
      }}
    >
      <form
        className="grid gap-4 text-sm wrap-anywhere"
        method="post"
        noValidate={noValidate}
        onSubmit={submit}
      >
        <h2 className="text-lg font-semibold" id="change-title">
          {title}
        </h2>
        {children}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={pending} onClick={dismiss}>
            Cancel
          </Button>
          {pending ? (
            <DialogWorking />
          ) : (
            <Button type="submit" disabled={disabled}>
              {label}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
