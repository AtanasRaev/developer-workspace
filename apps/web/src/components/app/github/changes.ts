import { useRef, useState } from "react";
import { Failure, invalidatesConnection, message, request } from "./request";

export type Change = {
  path: string;
  method: "POST" | "DELETE";
  body?: object;
  description: string;
  retryLabel: string;
};
type Outcome = { text: string; error: boolean; retry?: Change };

export function refreshAfterChange(error: unknown) {
  return error instanceof Failure && [401, 403, 404, 409].includes(error.status);
}

// The list outlives the dialog. Keep the exact request, including its creation
// key or removal revision, until the server confirms the result.
export function useChanges(reload: () => void, recheck: () => void) {
  const lock = useRef(false);
  const [pending, setPending] = useState<Change>();
  const [outcome, setOutcome] = useState<Outcome>();
  async function send(change: Change) {
    if (lock.current) return;
    lock.current = true;
    setPending(change);
    setOutcome(undefined);
    const { path, method, body } = change;
    let result: Outcome;
    try {
      const { data } = await request<{ id: string }>(path, {
        method,
        body,
        signal: AbortSignal.timeout(30000),
      });
      if (!data.id) throw new Error();
      result = { error: false, text: method === "POST" ? "Saved." : "Link removed." };
      reload();
    } catch (e) {
      const uncertain = !(e instanceof Failure) || e.status >= 500;
      result = {
        error: true,
        retry: uncertain ? change : undefined,
        text: message(
          e,
          uncertain
            ? "The server did not confirm the change. Retry to check the result."
            : "The link could not be changed. Reload the page.",
        ),
      };
      if (invalidatesConnection(e)) recheck();
      else if (refreshAfterChange(e)) reload();
    } finally {
      lock.current = false;
      setPending(undefined);
    }
    setOutcome(result);
    return result;
  }
  return { send, pending, outcome, clear: () => setOutcome(undefined) };
}
export type Changes = ReturnType<typeof useChanges>;
