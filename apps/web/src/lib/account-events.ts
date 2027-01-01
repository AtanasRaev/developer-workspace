// A message is only a reason to check the cookie again. Never trust a sender.
export function openChannel(name = "devaxis-session") {
  try {
    return new BroadcastChannel(name);
  } catch {
    return null;
  }
}

export function sessionChanged() {
  const channel = openChannel();
  channel?.postMessage(null);
  channel?.close();
}
