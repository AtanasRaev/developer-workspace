import { ProjectId, ProjectRevision } from "@devws/contracts/project-values";
import { sendChange } from "./send-change";
import { readIssueCode } from "../resource-mutation";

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
      if ("budget" in body)
        return {
          kind: "refused",
          conflict: true,
          message: "The project changed elsewhere, was archived, or reached its revision limit.",
        };
      const timer = (await readIssueCode(response)) === "timer_unfinished";
      return {
        kind: "refused",
        ...(("name" in body || "icon" in body || "color" in body) && { conflict: true as const }),
        message: timer
          ? "Unfinished timer. Finish all running and paused timers on this project before archiving. Pausing a timer keeps the session open."
          : "The project changed elsewhere or reached its revision limit. Reload the projects to check it.",
      };
    },
  );
}
