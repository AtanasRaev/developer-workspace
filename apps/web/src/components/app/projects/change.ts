import { ProjectId, ProjectRevision } from "@devws/contracts/project-values";
import { readIssueCode } from "../resource-mutation";

type Outcome =
  | { kind: "confirmed"; id: string; revision: number }
  | { kind: "refused"; message: string }
  | { kind: "expired" }
  | { kind: "unknown"; message: string };
const unknown = {
  kind: "unknown",
  message: "We could not confirm the change. Reload the projects to see the result.",
} as const;

export async function change(path: string, body: object, id?: string): Promise<Outcome> {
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
      const timer = (await readIssueCode(response)) === "timer_unfinished";
      return {
        kind: "refused",
        message: timer
          ? "Unfinished timer. Finish all running and paused timers on this project before archiving. Pausing a timer keeps the session open."
          : id
            ? "The project changed elsewhere or reached its revision limit. Reload the projects to check it."
            : "This request was already saved. Reload the projects to see the result.",
      };
    }
    if (response.status === 429)
      return { kind: "refused", message: "Request limit reached. Try again later." };
    if (response.status === 400)
      return { kind: "refused", message: "Check the values and try again." };
    if (response.status === 403 || response.status === 404)
      return { kind: "refused", message: "You cannot make this change." };
  } catch {
    return unknown;
  }
  return unknown;
}
