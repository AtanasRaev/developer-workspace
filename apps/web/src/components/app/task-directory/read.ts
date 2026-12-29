import { workspaceDenied } from "../projects/workspace-denied";

export function taskReader(signal: AbortSignal, deny: ((notice: string) => void) | null) {
  return async function read(url: string, init?: RequestInit) {
    const response = await fetch(url, { ...init, cache: "no-store", signal });
    if (!response.ok) {
      if ((await workspaceDenied(response)) && !signal.aborted)
        deny?.(response.status === 401 ? "You are signed out. Sign in again." : "Checking access…");
      throw new Error("Task request failed");
    }
    return response;
  };
}
