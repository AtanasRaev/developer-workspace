import type { ProjectItem } from "@devws/contracts";
import { useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { MarkPicker } from "./mark-picker";

type Details = Pick<ProjectItem, "name" | "color" | "icon">;
export function useDraft<T>(saved: T, equal: (a: T, b: T) => boolean = Object.is) {
  const [draft, set] = useState<{ start: T; value: T }>();
  if (draft && equal(draft.value, saved)) set(undefined);
  return {
    value: draft ? draft.value : saved,
    changed: !!draft && !equal(draft.start, saved),
    dirty: !!draft,
    edit: (value: T) =>
      set(equal(value, saved) ? undefined : { start: draft ? draft.start : saved, value }),
    reset: () => set(undefined),
  };
}

export function useProjectFields(saved: Details = { name: "", color: null, icon: null }) {
  const name = useDraft(saved.name);
  const icon = useDraft(saved.icon);
  const color = useDraft(saved.color);
  const value = { name: name.value, icon: icon.value, color: color.value };
  const patch = {
    ...(value.name.trim() !== saved.name && { name: value.name.trim() }),
    ...(icon.dirty && { icon: value.icon }),
    ...(color.dirty && { color: value.color }),
  };
  return {
    value,
    patch,
    saved,
    changed: { name: name.changed, icon: icon.changed, color: color.changed },
    edit(change: Partial<Details>) {
      if (change.name !== undefined) name.edit(change.name);
      if (change.icon !== undefined) icon.edit(change.icon);
      if (change.color !== undefined) color.edit(change.color);
    },
    dirty: Object.keys(patch).length > 0,
    reset() {
      name.reset();
      icon.reset();
      color.reset();
    },
  };
}

export function ProjectFields({
  fields: { value, edit, saved },
  disabled,
  compare,
}: {
  fields: ReturnType<typeof useProjectFields>;
  disabled: boolean;
  compare: (key: keyof Details, text: string) => ReactNode;
}) {
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-4">
      <label className="grid gap-2 font-medium">
        Project name
        <Input
          id="create-project-name"
          name="name"
          autoComplete="off"
          value={value.name}
          onChange={(event) => edit({ name: event.target.value })}
          required
          maxLength={200}
        />
      </label>
      {compare("name", saved.name)}
      <MarkPicker project={value} saved={saved} compare={compare} pick={edit} />
    </fieldset>
  );
}
