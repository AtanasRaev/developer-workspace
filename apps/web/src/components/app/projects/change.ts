import { ProjectId, ProjectRevision } from "@devws/contracts/project-values";
import { workspaceDenied } from "./workspace-denied";
import { readIssueCode } from "../resource-mutation";

export type Outcome<T> =
  | ({ kind: "confirmed" } & T)
  | { kind: "refused"; message: string; saved?: true; field?: string }
  | { kind: "expired" }
  | { kind: "denied" }
  | { kind: "unknown"; message: string };

export async function sendChange<T>(
  path: string,
  method: "PATCH" | "POST",
  body: object,
  unknownMessage: string,
  interpret: (response: Response, signal: AbortSignal) => Promise<Outcome<T> | undefined>,
): Promise<Outcome<T>> {
  const unknown = { kind: "unknown", message: unknownMessage } as const;
  const signal = AbortSignal.timeout(30_000);
  try {
    const response = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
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

export function change(path: string, body: object, id?: string) {
  return sendChange<{ id: string; revision: number }>(
    id ? path + "/" + id : path,
    id ? "PATCH" : "POST",
    body,
    id
      ? "We could not confirm the change. Reload the projects to see the result."
      : "We could not confirm that the project was created. Reload the projects. If it was saved, it is first in the list.",
    async (response) => {
      if (response.ok) {
        const { data } = await response.json();
        if (id && data.id !== id) return;
        return {
          kind: "confirmed",
          id: ProjectId.parse(data.id),
          revision: ProjectRevision.parse(data.revision),
        };
      }
      if (response.status !== 409) return;
      if (!id)
        return {
          kind: "refused",
          saved: true,
          message: "This request was already saved. Reload the projects to see the result.",
        };
      const timer = (await readIssueCode(response)) === "timer_unfinished";
      return {
        kind: "refused",
        message: timer
          ? "Unfinished timer. Finish all running and paused timers on this project before archiving. Pausing a timer keeps the session open."
          : "The project changed elsewhere or reached its revision limit. Reload the projects to check it.",
      };
    },
  );
}
