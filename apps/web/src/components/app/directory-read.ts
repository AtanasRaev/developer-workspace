import { apiFetch } from "@/lib/api/client";
import { workspaceDenied } from "./projects/workspace-denied";

export class DirectoryError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Directory request failed");
    this.status = status;
  }
}

export function directoryReader(signal: AbortSignal, deny: ((notice: string) => void) | null, onExpired?: () => void) {
  return async function read(url: string, init?: RequestInit) {
    const response = await apiFetch(url, { ...init, cache: "no-store", signal });
    if (!response.ok) {
      if (response.status === 401 && onExpired) onExpired();
      else if ((await workspaceDenied(response)) && !signal.aborted)
        deny?.(response.status === 401 ? "You are signed out. Sign in again." : "Checking access…");
      throw new DirectoryError(response.status);
    }
    return response;
  };
}

export function invalidSearch(text: string) {
  const length = [...text.trim()].length;
  return length === 1 || length > 100 || text.includes("\0");
}
export function isId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i.test(
      value,
    )
  );
}
