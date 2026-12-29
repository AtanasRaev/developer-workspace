import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { it, expect, vi } from "vitest";
import TimeOverviewPage from "@/app/(app)/app/workspaces/[workspaceId]/time/page";
import { getTimeSummary } from "@/modules/time-tracking/summary";
import { searchWorkHistory } from "@/modules/time-tracking/work-history";
import type { WorkHistory } from "@devws/contracts";
import { invalidSearch } from "@/components/app/directory-read";
import { Rows } from "@/components/app/work-history/results";
import {
  address,
  append,
  parse,
  preset,
  step,
  validRange,
  query,
  matchesRole,
} from "@/components/app/work-history/query";

const today = "2024-03-31";
const id = "00000000-0000-4000-8000-000000000001";
const projectId = "00000000-0000-4000-8000-000000000002";

it("steps by whole months or by the inclusive number of calendar days", () => {
  const feb = step(preset("month", today), -1)!;
  expect(feb).toEqual({ from: "2024-02-01", to: "2024-02-29", period: "calendar" });
  const link = address("/time", feb);
  const restored = parse(
    Object.fromEntries(new URL(link, "https://example.test").searchParams),
    today,
    false,
  );
  expect(step(restored, 1)).toMatchObject({ from: "2024-03-01", to: today });
  expect(step({ from: "2023-12-30", to: "2024-01-01" }, 1)).toMatchObject({
    from: "2024-01-02",
    to: "2024-01-04",
  });
  expect(step(preset("today", "0001-01-01"), -1)).toBeUndefined();
  expect(validRange("2024-01-01", "2024-12-31")).toBe(true);
  expect(validRange("2024-01-01", "2025-01-01")).toBe(false);
  expect(validRange(today, "2024-02-29")).toBe(false);
  expect(validRange("2024-02-30", today)).toBe(false);
});

it("limits text by Unicode characters and keeps it out of addresses", () => {
  expect(invalidSearch(" 🐬 ")).toBe(true);
  expect(invalidSearch("🐬".repeat(100))).toBe(false);
  expect(invalidSearch("ab\0c")).toBe(true);
  const params = { period: "today", projectId, taskId: id, q: "private", billing: "nonbillable" };
  const owner = parse(params, today, true);
  expect(address("/time", owner)).toBe(
    "/time?period=today&projectId=" + projectId + "&taskId=" + id + "&billing=nonbillable",
  );
  expect(query(owner, "  private  ", "after")).toEqual({
    from: today,
    to: today,
    projectId,
    taskId: id,
    q: "private",
    cursor: "after",
    billable: false,
  });
  const member = parse(params, today, false);
  expect(address("/time", member)).not.toContain("billing");
  expect(query(member)).toEqual({ from: today, to: today, projectId, taskId: id });
  expect(query(parse({ ...params, billing: "missing" }, today, true))).toMatchObject({
    missingRate: true,
  });
  expect(parse({ projectId: "abc", taskId: [id], period: "constructor" }, today, false)).toEqual(
    preset("last30", today),
  );
});

const row: WorkHistory["items"][number] = {
  id,
  kind: "session",
  project: { id: projectId, name: "Map", archived: true, color: null, icon: null },
  task: null,
  description: null,
  startedAt: "2024-03-31T12:00:00Z",
  endedAt: "2024-03-31T12:30:00Z",
  workedSeconds: 1800,
  pausedSeconds: 0,
  inRangeSeconds: 1800,
  intervalCount: 1,
};
const first: WorkHistory = {
  from: today,
  to: today,
  timeZone: "UTC",
  timeZoneFallback: false,
  items: [row],
  totals: { rows: 2, inRangeSeconds: 3600 },
  nextCursor: "after",
};

it("keeps the first totals and distinguishes an entry and session with the same ID", () => {
  const next: WorkHistory = {
    ...first,
    items: [row, { ...row, kind: "entry" }],
    totals: undefined,
    nextCursor: null,
  };
  expect(append(first, next)).toEqual({ ...next, totals: first.totals });
  expect(() => append(first, { ...next, timeZone: "Europe/Sofia" })).toThrow();
  expect(() => append(first, { ...next, from: "2024-03-30" })).toThrow();
  expect(matchesRole(next, false)).toBe(true);
  expect(matchesRole(next, true)).toBe(false);
  expect(matchesRole({ ...next, items: [{ ...row, billable: null }] }, false)).toBe(false);
  expect(
    matchesRole({ ...first, items: [], totals: { ...first.totals!, amounts: [] } }, false),
  ).toBe(false);
});

it("shows only confirmed invoice claims and keeps the Member row free of links", () => {
  function markup(invoice: typeof row.invoice, owner = true) {
    return renderToStaticMarkup(
      createElement(Rows, {
        data: { ...first, items: [{ ...row, invoice, billable: false }] },
        workspaceId: "workspace",
        owner,
        names: new Map(),
      }),
    );
  }
  const draft = { id, state: "draft", number: null, changed: true } as const;
  expect(markup(draft)).toContain("Draft invoice · Changed");
  expect(markup(draft)).toContain("/projects/" + projectId + "/invoices/" + id);
  expect(markup({ ...draft, state: "finalized", number: "007", changed: false })).toContain(
    "Invoice 007",
  );
  expect(markup(null)).not.toMatch(/invoice/i);
  expect(markup(null)).toContain("Non-billable");
  expect(markup(draft, false)).toContain("Map (archived)");
  expect(markup(draft, false)).not.toMatch(/href=|billable|invoice|Manual|Paused|In period/i);
});

vi.mock("@/lib/page-session", () => ({ requirePageSession: async () => ({ userId: "member" }) }));
vi.mock("@/modules/identity/me", () => ({
  getPageMe: async () => ({ preferences: { timezone: "UTC" } }),
}));
vi.mock("@/modules/workspaces/authorization", () => ({
  requireWorkspaceMember: async () => ({ role: "MEMBER" }),
}));
vi.mock("@/modules/workspaces/queries", () => ({
  getWorkspaceSummary: async () => ({ role: "MEMBER", type: "TEAM", ownerId: "owner" }),
}));
vi.mock("@/components/app/project-choices", () => ({ projectChoices: async () => [] }));
vi.mock("@/modules/time-tracking/summary", () => ({ getTimeSummary: vi.fn() }));
vi.mock("@/modules/time-tracking/work-history", () => ({ searchWorkHistory: vi.fn() }));

it.each([{ view: "week" }, { date: today }, { projectCursor: "next" }, { entryCursor: "next" }])(
  "reads only history for a Member with %o",
  async (params) => {
    vi.mocked(searchWorkHistory).mockResolvedValue(first);
    const page = await TimeOverviewPage({
      params: Promise.resolve({ workspaceId: id }),
      searchParams: Promise.resolve({ ...params, billing: "missing" }),
    });
    const html = renderToStaticMarkup(page);
    expect(html).toContain("Only your own work.");
    expect(html).toContain("Map (archived)");
    expect(html).not.toMatch(/Timesheet|billable|invoice|Week total/i);
    expect(searchWorkHistory).toHaveBeenLastCalledWith(
      { userId: "member" },
      id,
      expect.not.objectContaining({ missingRate: true }),
    );
    expect(getTimeSummary).not.toHaveBeenCalled();
  },
);
