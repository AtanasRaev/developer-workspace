import { apiFetch } from "@/lib/api/client";
import type {
  ClientItem,
  ManualLinkItem,
  ProjectDetailItem,
  ProjectRateItem,
  TerminalTokenSummary,
} from "@devws/contracts";
import { projectCurrencyMinorUnitDigits, ProjectRevision } from "@devws/contracts/project-values";
import { sendChange } from "@/components/app/projects/send-change";
import { readIssueCode } from "@/components/app/resource-mutation";

export const conflict = "The project changed. Check the current values before you try again.";

type Rate = Omit<ProjectRateItem, "effectiveAt"> & { effectiveAt?: string };
export type Saved = {
  project: ProjectDetailItem;
  clients: ClientItem[];
  rates: { items: Rate[]; pagination: { nextCursor: string | null } };
  currentRate?: Rate;
  repositoryLinks?: ManualLinkItem[];
  terminalTokens?: TerminalTokenSummary[];
};

export async function readSettings(
  api: string,
  userId: string,
  saved: Saved,
  signal: AbortSignal,
  cursor?: string,
  full = false,
) {
  const options = {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    cache: "no-store" as const,
  };
  async function get<T>(
    path: string,
  ): Promise<{ data: T; pagination: Saved["rates"]["pagination"] }> {
    const response = await apiFetch(path, options);
    if (!response.ok) throw response;
    return response.json();
  }
  try {
    if ((await get<{ user: { id: string } }>("/api/v1/me")).data.user.id !== userId) return "lost";
    const { data: project } = await get<ProjectDetailItem>(api);
    if (!("clientId" in project && "budget" in project)) return "lost";
    if (project.id !== saved.project.id || project.revision < saved.project.revision)
      return "unknown";
    if (!!project.archivedAt !== !!saved.project.archivedAt) return "state";
    if (!full && project.revision === saved.project.revision) return saved;
    const ratesPath = api + "/rates";
    const [page, latest, clients, links, tokens] = await Promise.all([
      get<ProjectRateItem[]>(ratesPath + (cursor ? "?" + new URLSearchParams({ cursor }) : "")),
      cursor ? get<ProjectRateItem[]>(ratesPath + "?limit=1") : undefined,
      get<ClientItem[]>(api.split("/projects/")[0] + "/clients"),
      saved.repositoryLinks && get<ManualLinkItem[]>(api + "/repository-links"),
      saved.terminalTokens && get<TerminalTokenSummary[]>(api + "/terminal-tokens"),
    ]);
    if (
      !page.pagination ||
      !Array.isArray(page.data) ||
      !Array.isArray(clients.data) ||
      (latest && !Array.isArray(latest.data)) ||
      (links && !Array.isArray(links.data)) ||
      (tokens && !Array.isArray(tokens.data))
    )
      return "unknown";
    const currentRate = (latest ?? page).data[0];
    if (
      (currentRate?.revision ?? -1) > project.revision ||
      (currentRate?.revision ?? -1) < (saved.currentRate?.revision ?? -1)
    )
      return "unknown";
    return {
      project,
      clients: clients.data,
      rates: { items: page.data, pagination: page.pagination },
      currentRate,
      repositoryLinks: links?.data,
      terminalTokens: tokens?.data,
    } satisfies Saved;
  } catch (error) {
    if (!(error instanceof Response)) return "unknown";
    if (error.status === 401)
      return (await readIssueCode(error)) === "account_changed" ? "lost" : "expired";
    return error.status === 403 || error.status === 404 ? "lost" : "unknown";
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

export function confirmed(
  saved: Saved,
  part: "edit" | "client" | "rate" | "budget",
  body: object,
  revision: number,
  earlier: boolean,
): Saved {
  if (revision <= saved.project.revision) return saved;
  const project = { ...saved.project, revision };
  if (part === "edit" || part === "client") return { ...saved, project: { ...project, ...body } };
  const input = part === "rate" ? body : (body as { budget: object | null }).budget;
  if (!input) return { ...saved, project: { ...project, budget: null } };
  const { amount, currency } = input as Pick<ProjectRateItem, "amount" | "currency">;
  const [units, fraction = ""] = amount.split(".");
  const digits = part === "rate" ? 4 : projectCurrencyMinorUnitDigits(currency);
  const value = { currency, amount: digits ? units + "." + fraction.padEnd(digits, "0") : amount };
  if (part === "budget") return { ...saved, project: { ...project, budget: value } };
  const currentRate = { ...value, revision };
  return {
    ...saved,
    project,
    currentRate,
    rates: earlier ? saved.rates : { ...saved.rates, items: [currentRate, ...saved.rates.items] },
  };
}
