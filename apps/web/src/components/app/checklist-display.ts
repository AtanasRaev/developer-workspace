// The account preference has only two states. Remember automatic completion
// separately so that Show checklist can override it on this browser.
export function checklistDisplay(mode?: "complete" | "show" | "reset") {
  const account = document.getElementById("page-account")?.dataset.userId;
  if (!account) return;
  const key = "checklist:" + account;
  try {
    if (mode === "reset") localStorage.removeItem(key);
    else if (mode) localStorage.setItem(key, mode);
    return localStorage.getItem(key);
  } catch {
    // The Help link also works when the browser blocks storage.
    return undefined;
  }
}

export function showChecklist(
  hidden: boolean,
  complete: boolean,
  ready: boolean,
  requested = false,
) {
  return !hidden && (!complete || requested || (ready && checklistDisplay() === "show"));
}
