import type { ProjectItem } from "@devws/contracts";
import { useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { MarkPicker } from "./mark-picker";

type Details = Pick<ProjectItem, "name" | "color" | "icon">;
export function useDraft<T>(saved: T, equal: (a: T, b: T) => boolean = Object.is) {
  // Equivalent text belongs to this saved value only. A draft follows later changes.
  const [input, set] = useState<{ value: T; start: T } | { value: T; equivalent: T }>();
  const draft = input && "start" in input ? input : undefined;
  if (input && "equivalent" in input && !equal(input.equivalent, saved)) set(undefined);
  if (draft && equal(draft.value, saved)) set({ value: draft.value, equivalent: saved });
  return {
    value: input ? input.value : saved,
    changed: !!draft && !equal(draft.start, saved),
    dirty: !!draft,
    against(next: T) {
      if (!draft || equal(draft.value, next)) return;
      return equal(saved, next) ? "save" : "conflict";
    },
    edit: (value: T) =>
      set(
        equal(value, saved)
          ? { value, equivalent: saved }
          : { start: draft ? draft.start : saved, value },
      ),
    reset: () => set(undefined),
  };
}

export function useProjectFields(saved: Details = { name: "", color: null, icon: null }) {
  const name = useDraft(saved.name, (a, b) => a.trim() === b.trim());
  const icon = useDraft(saved.icon);
  const color = useDraft(saved.color);
  const value = { name: name.value, icon: icon.value, color: color.value };
  function changes(next: Details) {
    const status = {
      name: name.against(next.name),
      icon: icon.against(next.icon),
      color: color.against(next.color),
    };
    const key = (Object.keys(status) as (keyof Details)[]).find(
      (key) => status[key] === "conflict",
    );
    const patch = {
      ...(status.name && { name: value.name.trim() }),
      ...(status.icon && { icon: value.icon }),
      ...(status.color && { color: value.color }),
    };
    return { key, patch };
  }
  return {
    value,
    changes,
    patch: changes(saved).patch,
    saved,
    changed: { name: name.changed, icon: icon.changed, color: color.changed },
    edit(change: Partial<Details>) {
      if (change.name !== undefined) name.edit(change.name);
      if (change.icon !== undefined) icon.edit(change.icon);
      if (change.color !== undefined) color.edit(change.color);
    },
    dirty: name.dirty || icon.dirty || color.dirty,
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
