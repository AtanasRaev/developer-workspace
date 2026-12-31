import { jsonHeaders } from "@/lib/api/expected-user";
import { workspaceDenied } from "./workspace-denied";

export type Outcome<T> =
  | ({ kind: "confirmed" } & T)
  | { kind: "refused"; message: string; saved?: true; field?: string; conflict?: true }
  | { kind: "expired" }
  | { kind: "denied" }
  | { kind: "unknown"; message: string };

export async function sendChange<T>(
  path: string,
  method: "PATCH" | "POST" | "DELETE",
  body: object,
  unknownMessage: string,
  interpret: (response: Response, signal: AbortSignal) => Promise<Outcome<T> | undefined>,
  expectedUserId?: string,
): Promise<Outcome<T>> {
  const unknown = { kind: "unknown", message: unknownMessage } as const;
  const signal = AbortSignal.timeout(30_000);
  try {
    const response = await fetch(path, {
      method,
      headers: jsonHeaders(expectedUserId),
      body: JSON.stringify(body),
      signal,
    });
    if (response.status === 401) return { kind: "expired" };
    if (response.status === 429)
      return { kind: "refused", message: "Request limit reached. Try again later." };
    const result = await interpret(response, signal);
    if (result) return result;
    if (response.status === 400)
      return { kind: "refused", message: "Check the values and try again." };
    if (response.status === 403 || response.status === 404) {
      if (await workspaceDenied(response)) return { kind: "denied" };
      return { kind: "refused", message: "You cannot make this change." };
    }
  } catch {
    return unknown;
  }
  return unknown;
}
