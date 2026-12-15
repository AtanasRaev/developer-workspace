import type { ClientItem } from "@devws/contracts";

export const NO_CLIENT_LABEL = "No client";

export function labelClients(clients: ClientItem[]) {
  const counts = new Map<string, number>();
  for (const { name } of clients) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return clients.map((client) => ({
    ...client,
    label:
      client.name === NO_CLIENT_LABEL || (counts.get(client.name) ?? 0) > 1
        ? `${client.name} (${client.id.slice(-8)})`
        : client.name,
  }));
}
