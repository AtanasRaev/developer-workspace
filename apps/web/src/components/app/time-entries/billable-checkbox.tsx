import { Label } from "@/components/ui/label";

export function BillableCheckbox({
  checked,
  disabled,
  onChange,
  describedBy,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  describedBy?: string;
}) {
  return (
    <Label className="flex w-fit items-center gap-2">
      <input
        type="checkbox"
        name="billable"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        aria-describedby={describedBy}
        className="size-4 accent-primary focus-visible:ring-3 focus-visible:ring-ring"
      />
      Billable
    </Label>
  );
}
