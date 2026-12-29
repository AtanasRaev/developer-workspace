import { Input } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
export function DirectorySearch({
  label,
  ready,
  text,
  search,
}: {
  label: string;
  ready: boolean;
  text: string;
  search: (value: string) => void;
}) {
  return (
    <label className="relative min-w-0 grow basis-60">
      <Icon name="search" className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
      <Input
        disabled={!ready}
        type="search"
        autoComplete="off"
        className="pl-9"
        placeholder={label}
        aria-label={label}
        value={text}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
        onChange={(event) => search(event.target.value)}
      />
    </label>
  );
}
