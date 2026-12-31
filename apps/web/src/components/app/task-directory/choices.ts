import type { WorkspaceRole } from "@devws/contracts";
import { WORKSPACE_ROLE_LABELS } from "../workspace-role-labels";
import type { Option } from "./query";

type Choice = Option & { createdAt?: string; role?: WorkspaceRole };

// Use only the fields available to the person who requested this list.
export function distinctNames(items: Choice[]): Option[] {
  const count = (names: string[]) => {
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    return counts;
  };
  const names = count(items.map((item) => item.name));
  const labels = items.map(({ name, createdAt, role }) => {
    if (names.get(name) === 1) return name;
    if (createdAt) return name + " · " + createdAt.slice(0, 10) + " UTC";
    if (role) return name + " · " + WORKSPACE_ROLE_LABELS[role];
    return name;
  });
  const duplicates = count(labels);
  return items.map(({ id }, index) => {
    const label = labels[index]!;
    if (duplicates.get(label) === 1) return { id, name: label };
    let length = 8;
    while (
      length < id.length &&
      items.some(
        (other, i) =>
          labels[i] === label && other.id !== id && other.id.endsWith(id.slice(-length)),
      )
    )
      length++;
    return { id, name: label + " · " + id.slice(-length) };
  });
}

export function teamChoices(personal: string, teams: Option[]) {
  // The dialog adds Personal first and always uses its original label.
  return distinctNames([{ id: personal, name: "Personal" }, ...teams]).slice(1);
}
