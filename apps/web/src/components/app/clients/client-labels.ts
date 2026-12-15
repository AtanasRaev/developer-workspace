import type { ClientItem } from "@devws/contracts";

export const NO_CLIENT_LABEL = "No client";

export function labelClients(clients: ClientItem[]) {
  const namedClients = clients.map((client) => ({
    client,
    name: client.name.replace(/\s+/gu, " ").trim(),
  }));
  const counts = new Map<string, number>();
  for (const { name } of namedClients) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }

  // Reserve the clear label and names that already look like generated labels.
  const used = new Set([NO_CLIENT_LABEL, ...counts.keys()]);
  return namedClients.map(({ client, name }) => {
    if (name !== NO_CLIENT_LABEL && counts.get(name) === 1) {
      return { ...client, label: client.name };
    }

    let length = 8;
    let label: string;
    do {
      const suffix =
        length <= client.id.length
          ? client.id.slice(-length)
          : `${client.id}-${length - client.id.length}`;
      label = `${name} (${suffix})`;
      length++;
    } while (used.has(label));
    used.add(label);
    return { ...client, label };
  });
}
