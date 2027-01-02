import type { ClientItem } from "@devws/contracts";
import { historyLabels } from "../herdr-labels";

export const NO_CLIENT_LABEL = "No client";

export function clientLabels(clients: ClientItem[]) {
  return historyLabels(clients, "client");
}
