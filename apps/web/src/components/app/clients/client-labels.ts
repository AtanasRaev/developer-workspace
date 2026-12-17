import type { ClientItem } from "@devws/contracts";

export const NO_CLIENT_LABEL = "No client";

export function clientLabel({ id, name }: ClientItem) {
  // Encode the whole UUID so the reference stays unique across directory pages.
  const bytes = id
    .replaceAll("-", "")
    .replace(/../g, (pair) => String.fromCharCode(Number.parseInt(pair, 16)));
  const reference = btoa(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return `${name.replace(/\s+/gu, " ").trim()} (${reference})`;
}
