import type { ProjectDetailItem } from "@devws/contracts";
import { ProjectRevision } from "@devws/contracts/project-values";
import { sendChange } from "@/components/app/projects/send-change";
import { readIssueCode } from "@/components/app/resource-mutation";

export const conflict = "The project changed. Check the current values before you try again.";

// A project revision covers the name, client, rate, budget and archive state.
// Check the account too. A new session can have a different Owner.
export async function checkProject(
  api: string,
  userId: string,
  project: ProjectDetailItem,
  signal: AbortSignal,
) {
  try {
    const options = {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      cache: "no-store" as const,
    };
    const account = await fetch("/api/v1/me", options);
    if (account.status === 401) return "expired";
    if (!account.ok) return "unknown";
    if ((await account.json()).data.user.id !== userId) return "lost";
    const response = await fetch(api, options);
    if ([401, 403, 404].includes(response.status)) return "lost";
    if (!response.ok) return "unknown";
    const { data }: { data: ProjectDetailItem } = await response.json();
    if (data.id !== project.id) return "unknown";
    if (!("clientId" in data && "budget" in data)) return "lost";
    if (!!data.archivedAt !== !!project.archivedAt) return "state";
    return data.revision === project.revision ? "ok" : data;
  } catch {
    return "unknown";
  }
}

export function saveProject(
  api: string,
  project: ProjectDetailItem,
  part: "archive" | "edit" | "client" | "rate" | "budget",
  body: object,
) {
  const rate = part === "rate";
  return sendChange<{ revision: number }>(
    api + (rate ? "/rates" : ""),
    rate ? "POST" : "PATCH",
    { revision: project.revision, ...body },
    "The server did not confirm the change. Check the current values before you try again.",
    async (response) => {
      if (response.ok) {
        const { data } = await response.json();
        if (data.id === project.id)
          return { kind: "confirmed", revision: ProjectRevision.parse(data.revision) };
      }
      if (response.status === 409)
        return {
          kind: "refused",
          message:
            (await readIssueCode(response)) === "timer_unfinished"
              ? "Stop this project's timer before you archive the project. Finish all running and paused sessions."
              : conflict,
        };
      if (response.status === 400 && part === "budget")
        return {
          kind: "refused",
          message: "Enter a positive budget amount with the correct number of decimal places.",
        };
    },
  );
}
