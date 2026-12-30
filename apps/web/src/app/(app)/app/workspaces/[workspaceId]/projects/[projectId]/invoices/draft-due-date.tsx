import { Input } from "@/components/ui/input";

export function DraftDueDate({
  due,
  setDue,
  disabled,
}: {
  due: string;
  setDue: (date: string) => void;
  disabled: boolean;
}) {
  return (
    <label className="grid gap-1">
      Draft due date
      <Input
        id="due"
        type="date"
        min="0001-01-01"
        max="9999-12-31"
        disabled={disabled}
        value={due}
        onChange={(event) => setDue(event.target.value)}
      />
    </label>
  );
}
