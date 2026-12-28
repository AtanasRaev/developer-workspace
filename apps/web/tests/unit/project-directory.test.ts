import { beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { ApiError } from "@/lib/api/errors";
import { loadProjectPage } from "@/app/(app)/app/workspaces/[workspaceId]/projects/page-data";
import {
  details,
  readDetails,
} from "@/app/(app)/app/workspaces/[workspaceId]/projects/directory-data";

const { figures, budgets, statuses } = vi.hoisted(() => ({
  figures: vi.fn(),
  budgets: vi.fn(),
  statuses: vi.fn(),
}));
vi.mock("@/modules/time-tracking/project-figures", () => ({ getProjectFigures: figures }));
vi.mock("@/modules/finance/project-budgets", () => ({ getProjectBudgets: budgets }));
vi.mock("@/modules/workspaces/work-status", () => ({ listSharedWorkStatuses: statuses }));
vi.mock("@/lib/page-session", () => ({ requirePageSession: async () => workspace.principal }));
vi.mock("@/modules/workspaces/authorization", () => ({
  requireWorkspaceMember: async () => ({ role: "OWNER", workspaceId: workspace.id }),
}));
vi.mock("@/modules/workspaces/queries", () => ({
  getWorkspaceSummary: async () => ({
    type: "TEAM",
    ownerId: workspace.principal.userId,
    name: workspace.name,
  }),
}));

const workspace = {
  id: "workspace",
  name: "Team",
  owner: true,
  team: true,
  principal: { authMethod: "session", userId: "owner", sessionId: "session" },
} as const;
beforeEach(() => {
  vi.resetAllMocks();
  figures.mockResolvedValue({ projects: [] });
  budgets.mockResolvedValue({ projects: [] });
  statuses.mockResolvedValue([
    { name: "Private", state: "Working", project: null },
    { name: "Visible", state: "Paused", project: { id: "a" } },
  ]);
});

it("selects only visible budgets and asks for figures for those projects", async () => {
  figures.mockResolvedValue({ projects: [{ projectId: "a", trackedSeconds: { today: 3600 } }] });
  budgets.mockResolvedValue({
    projects: [
      { projectId: "a", used: "8.00", private: "omit" },
      { projectId: "c", used: "29.00" },
    ],
  });
  const result = await details(workspace, ["a", "b"]);
  expect(figures).toHaveBeenCalledWith(workspace.principal, workspace.id, {
    projectId: ["a", "b"],
  });
  expect(budgets).toHaveBeenCalledTimes(1);
  expect(budgets).toHaveBeenCalledWith(workspace.principal, workspace.id, {});
  expect(result).toEqual({
    a: {
      tracked: { today: 3600 },
      budget: { used: "8.00" },
      shared: [{ name: "Visible", state: "Paused" }],
    },
    b: { budget: null, shared: [] },
  });
});

it("omits failed reads and retains independent results", async () => {
  figures.mockRejectedValue(new Error("Limit"));
  budgets.mockRejectedValue(new Error("Limit"));
  expect(await details(workspace, ["a"])).toEqual({
    a: { shared: [{ name: "Visible", state: "Paused" }] },
  });
  budgets.mockResolvedValue({ projects: [] });
  statuses.mockRejectedValue(new Error("Unavailable"));
  expect(await details(workspace, ["a"])).toEqual({ a: { budget: null } });
});

it("skips private reports for Members and all reports for an empty page", async () => {
  expect(await details(workspace, [])).toEqual({});
  expect(statuses).not.toHaveBeenCalled();
  expect(await details({ ...workspace, owner: false }, ["a"])).toStrictEqual({
    a: { shared: [{ name: "Visible", state: "Paused" }] },
  });
  expect(figures).not.toHaveBeenCalled();
  expect(budgets).not.toHaveBeenCalled();
});

it.each([
  ["figures", figures, "UNAUTHENTICATED"],
  ["budgets", budgets, "FORBIDDEN"],
  ["statuses", statuses, "WORKSPACE_NOT_FOUND"],
] as const)("handles lost access during %s on initial and later reads", async (_, read, code) => {
  const error = new ApiError(code);
  error.message = "Report unavailable";
  read.mockRejectedValue(error);
  const expired = code === "UNAUTHENTICATED";
  const digest = expired ? expect.stringContaining(";/sign-in;") : "NEXT_HTTP_ERROR_FALLBACK;404";
  await expect(loadProjectPage(() => details(workspace, ["a"]))).rejects.toMatchObject({ digest });
  const later = readDetails(randomUUID(), [randomUUID()]);
  if (expired) await expect(later).rejects.toMatchObject({ digest });
  else await expect(later).resolves.toBeNull();
});
