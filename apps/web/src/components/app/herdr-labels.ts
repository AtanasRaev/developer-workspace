import { nameKey } from "./name-key";

export type HistoryChoice = { id: string; name: string; archived?: boolean; revoked?: boolean };
function baseLabel({ name, archived, revoked }: HistoryChoice) {
  return name + (revoked ? " · Revoked" : archived ? " · Archived" : "");
}

export function historyLabels(items: HistoryChoice[]) {
  // A project can move between pages while the choices load.
  const unique = new Map(items.map((item) => [item.id, item]));
  const entries = Array.from(unique.values(), (item) => ({
    item,
    label: baseLabel(item),
    width: 0,
  }));
  // A name can copy a generated label. Recheck the whole list after each
  // change. Distinct UUIDs of the same length guarantee a unique last step.
  for (;;) {
    const seen = new Set(["All", "Unassigned"].map(nameKey));
    const collisions = new Set<string>();
    for (const { item, label, width } of entries) {
      const key = nameKey(label);
      if (seen.has(key) || (!width && !nameKey(item.name))) collisions.add(key);
      seen.add(key);
    }
    if (!collisions.size) return new Map(entries.map(({ item, label }) => [item.id, label]));
    for (const entry of entries) {
      if (!collisions.has(nameKey(entry.label))) continue;
      entry.width = entry.width ? entry.width + 1 : 8;
      entry.label = baseLabel(entry.item) + " · " + entry.item.id.slice(-entry.width);
    }
  }
}

export function reportLabel(labels: Map<string, string>, item: HistoryChoice) {
  // The report can contain an entry created after the filter choices loaded.
  return labels.get(item.id) ?? baseLabel(item) + " · " + item.id.slice(-8);
}
