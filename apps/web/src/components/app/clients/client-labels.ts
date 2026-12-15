import type { ClientItem } from "@devws/contracts";

export const NO_CLIENT_LABEL = "No client";

// Lookalike characters from different scripts are out of scope.
function labelKey(label: string) {
  return label
    .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, "")
    .normalize("NFKC")
    .replace(/[\s\p{Z}]+/gu, " ")
    .trim();
}

export function labelClients(clients: ClientItem[]) {
  const namedClients = clients.map((client) => ({
    client,
    key: labelKey(client.name),
  }));
  const counts = new Map<string, number>();
  for (const { key } of namedClients) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  // Reserve the clear label and names that already look like generated labels.
  const clearKey = labelKey(NO_CLIENT_LABEL);
  const used = new Set([clearKey, ...counts.keys()]);
  return namedClients.map(({ client, key }) => {
    if (key !== clearKey && counts.get(key) === 1) {
      return { ...client, label: client.name };
    }

    const name = client.name.replace(/\s+/gu, " ").trim();
    let length = 8;
    let label: string;
    let keyForLabel: string;
    do {
      const suffix =
        length <= client.id.length
          ? client.id.slice(-length)
          : `${client.id}-${length - client.id.length}`;
      label = `${name} (${suffix})`;
      keyForLabel = labelKey(label);
      length++;
    } while (used.has(keyForLabel));
    used.add(keyForLabel);
    return { ...client, label };
  });
}
