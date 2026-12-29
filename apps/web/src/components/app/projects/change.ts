import { ProjectId, ProjectRevision } from "@devws/contracts/project-values";
import { workspaceDenied } from "./workspace-denied";
import { readIssueCode } from "../resource-mutation";

type Outcome =
  | { kind: "confirmed"; id: string; revision: number }
  | { kind: "refused"; message: string; saved?: true }
  | { kind: "expired" }
  | { kind: "denied" }
  | { kind: "unknown"; message: string };

export async function change(path: string, body: object, id?: string): Promise<Outcome> {
  const unknown = {
    kind: "unknown",
    message: id
      ? "We could not confirm the change. Reload the projects to see the result."
      : "We could not confirm that the project was created. Reload the projects. If it was saved, it is first in the list.",
  } as const;
  try {
    const response = await fetch(id ? path + "/" + id : path, {
      method: id ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    if (response.status === 401) return { kind: "expired" };
    if (response.ok) {
      const { data } = await response.json();
      if (id && data.id !== id) return unknown;
      return {
        kind: "confirmed",
        id: ProjectId.parse(data.id),
        revision: ProjectRevision.parse(data.revision),
      };
    }
    if (response.status === 409) {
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
    }
    if (response.status === 429)
      return { kind: "refused", message: "Request limit reached. Try again later." };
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
