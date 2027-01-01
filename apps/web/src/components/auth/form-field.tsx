import { type ComponentProps, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface FormFieldProps extends ComponentProps<"input"> {
  id: string;
  label: string;
  hint?: string;
  invalid: boolean;
  errorId: string | undefined;
}

/** A labelled input. The hint and the form error are linked with `aria-describedby`. */
export function FormField({ id, label, hint, invalid, errorId, ...props }: FormFieldProps) {
  const [validation, setValidation] = useState("");
  const validationId = `${id}-error`;
  const hintId = hint ? `${id}-hint` : undefined;
  const describedBy =
    [hintId, errorId, validation && validationId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={id}
        aria-invalid={invalid || Boolean(validation) || undefined}
        onInvalid={(event) => {
          const field = event.currentTarget;
          event.preventDefault();
          setValidation(field.validationMessage);
          if (field.form?.querySelector("input:invalid") === field) field.focus();
        }}
        onInput={() => setValidation("")}
        aria-describedby={describedBy}
        required
        {...props}
      />
      {validation && (
        <p id={validationId} role="alert" className="text-sm text-destructive">
          {validation}
        </p>
      )}
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
