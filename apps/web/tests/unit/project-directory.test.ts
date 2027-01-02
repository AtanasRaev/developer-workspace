import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Grid } from "@/components/app/projects/results";
import {
  address,
  directoryControls,
  query,
  type Project,
} from "@/components/app/projects/directory";
import { beforeEach, expect, it, vi } from "vitest";
import { workspaceDenied } from "@/components/app/projects/workspace-denied";
import { ApiError } from "@/lib/api/errors";
import { loadProjectPage } from "@/app/(app)/app/workspaces/[workspaceId]/projects/page-data";
import { details } from "@/app/(app)/app/workspaces/[workspaceId]/projects/directory-data";

const { figures, budgets, statuses } = vi.hoisted(() => ({
  figures: vi.fn(),
  budgets: vi.fn(),
  statuses: vi.fn(),
}));
vi.mock("@/modules/time-tracking/project-figures", () => ({ getProjectFigures: figures }));
vi.mock("@/modules/finance/project-budgets", () => ({ getProjectBudgets: budgets }));
vi.mock("@/modules/workspaces/work-status", () => ({ listSharedWorkStatuses: statuses }));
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
] as const)("handles lost access during %s on initial reads", async (_, read, code) => {
  const error = new ApiError(code);
  error.message = "Report unavailable";
  read.mockRejectedValue(error);
  const expired = code === "UNAUTHENTICATED";
  const digest = expired ? expect.stringContaining(";/sign-in;") : "NEXT_HTTP_ERROR_FALLBACK;404";
  await expect(loadProjectPage(() => details(workspace, ["a"]))).rejects.toMatchObject({ digest });
});

it.each([
  [401, "UNAUTHENTICATED", true],
  [403, "FORBIDDEN", true],
  [404, "WORKSPACE_NOT_FOUND", true],
  [404, "NOT_FOUND", false],
  [503, "UNAVAILABLE", false],
] as const)("checks browser report access for %i %s", async (status, code, denied) => {
  const response = Response.json({ error: { code } }, { status });
  expect(await workspaceDenied(response)).toBe(denied);
});

it("keeps the selected period and filter in the address, without the search text", () => {
  expect(directoryControls({}, true).period).toBe("month");
  for (const filter of ["budget", "repository", "no-repository", "open-tasks"]) {
    const params = { filter, period: "week", archived: "true", sort: "-completion", view: "list" };
    const controls = directoryControls(params, true);
    expect(query(controls, " Map ")).toMatchObject({
      text: "Map",
      filter,
      sort: "-completion",
      archived: "only",
    });
    expect(
      Object.fromEntries(
        new URL(address("/projects", controls), "https://example.test").searchParams,
      ),
    ).toEqual(params);
    expect(directoryControls(params, false).filter).toBe(filter === "budget" ? undefined : filter);
  }
  expect(directoryControls({ filter: "private" }, true).filter).toBeUndefined();
});

it("shows exact values with short figures and distinguishes incomplete budget data", () => {
  const budget = {
    used: "5573.75",
    budget: { amount: "6800.00", currency: "EUR" as const },
    otherCurrencies: [],
    unratedSeconds: 0,
    usagePercent: "81.97",
  };
  function tile(values: Partial<Project>) {
    const item: Project = {
      id: "00000000-0000-4000-8000-000000000001",
      revision: 0,
      createdAt: "",
      updatedAt: "",
      name: "Studio",
      color: "purple",
      icon: "layers",
      repository: null,
      archivedAt: null,
      taskStatusCounts: { TODO: 6, IN_PROGRESS: 4, DONE: 14 },
      ...values,
    };
    return renderToStaticMarkup(
      createElement(Grid, {
        items: [item],
        team: false,
        path: "/projects",
        period: "month",
        open: () => {},
      }),
    );
  }
  const html = tile({ budget, tracked: { month: 141310, allTime: 141310, week: 0, today: 0 } });
  for (const label of [
    "39h 15m",
    "39 h 15 min 10 s",
    "€5,573.75 / €6,800",
    "Lifetime budget · 82.0%",
    "5573.75 / 6800.00 EUR · 81.97%",
  ])
    expect(html).toContain(label);
  expect(tile({ budget: { ...budget, usagePercent: null } })).toContain("Usage unavailable");
  expect(tile({ budget: { ...budget, unratedSeconds: 15 } })).toContain("Unpriced time: 15 s");
  expect(
    tile({ budget: { ...budget, otherCurrencies: [{ currency: "USD", amount: "2.00" }] } }),
  ).toContain("Excluded from usage: 2.00 USD");
  expect(tile({ budget: null })).toContain("No budget");
  expect(tile({ budget: "loading", tracked: "loading" }).match(/Loading…/g)).toHaveLength(2);
  expect(tile({}).match(/Unavailable/g)).toHaveLength(2);
});
