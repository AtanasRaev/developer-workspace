import type { ClientItem } from "@devws/contracts";
import { labelByName } from "@/lib/name-labels";

export const NO_CLIENT_LABEL = "No client";

export function labelClients(clients: ClientItem[]) {
  return labelByName(clients, [NO_CLIENT_LABEL]);
}
