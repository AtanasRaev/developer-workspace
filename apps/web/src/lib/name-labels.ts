// Lookalike characters from different scripts are out of scope.
function labelKey(label: string) {
  return label
    .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, "")
    .normalize("NFKC")
    .replace(/[\s\p{Z}]+/gu, " ")
    .trim();
}

export function labelByName<T extends { id: string; name: string }>(
  items: readonly T[],
  reservedLabels: readonly string[] = [],
) {
  const namedItems = items.map((item) => ({ item, key: labelKey(item.name) }));
  const counts = new Map<string, number>();
  for (const { key } of namedItems) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  // Reserve names that already look like generated labels.
  const reserved = new Set(reservedLabels.map(labelKey));
  const used = new Set([...reserved, ...counts.keys()]);
  return namedItems.map(({ item, key }) => {
    if (!reserved.has(key) && counts.get(key) === 1) {
      return { ...item, label: item.name };
    }

    const name = item.name.replace(/\s+/gu, " ").trim();
    let length = 8;
    let label: string;
    let keyForLabel: string;
    do {
      const suffix =
        length <= item.id.length ? item.id.slice(-length) : `${item.id}-${length - item.id.length}`;
      label = `${name} (${suffix})`;
      keyForLabel = labelKey(label);
      length++;
    } while (used.has(keyForLabel));
    used.add(keyForLabel);
    return { ...item, label };
  });
}
