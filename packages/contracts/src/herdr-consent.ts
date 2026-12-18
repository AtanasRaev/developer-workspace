export const herdrConsent = [
  "The connector reads the agent list and state changes in your selected Herdr session. It filters observations to your approved scope. It sends agent types, states, random identifiers, observation times and order, and connection status to your selected Devaxis server. It sends no prompts, terminal content, source code, or local paths.",
  "The connector discards queued observations aged 24 hours or more at its next queue check. Files can stay on the device longer while the connector is not running. After the connector stops, delete queue.json and any temp-* files in the private directory specified by --state to remove local queued observations. The server keeps accepted observations and links. Automatic deletion of observation history is not yet available.",
  "Press Ctrl+C on the device to stop collection and clear unsent observations. Revoke the device on Herdr devices to stop new uploads. Revocation does not delete saved history.",
].join("\n\n");
