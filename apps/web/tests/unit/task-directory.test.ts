import { distinctNames, teamChoices } from "@/components/app/task-directory/choices";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TaskDirectory } from "@/components/app/task-directory/task-directory";
import { expect, it } from "vitest";
import { SearchTasksInput } from "@devws/contracts";
import {
  address,
  uncheckedFilters,
  nextAddress,
  parse,
  query,
  taskPage,
  total,
  type Scope,
} from "@/components/app/task-directory/query";

const team = "00000000-0000-4000-8000-000000000001";
const project = "00000000-0000-4000-8000-000000000002";
const member = "00000000-0000-4000-8000-000000000003";
const scope: Scope = {
  userId: "00000000-0000-4000-8000-000000000005",
  personal: "00000000-0000-4000-8000-000000000004",
  teams: [{ id: team, name: "Atlas" }],
  members: [{ id: member, name: "Alex" }],
  projects: [{ id: project, name: "Signal" }],
};

it("limits Archived to a selected Team and accepts only known projects", () => {
  const tab = "archived";
  expect(
    query(parse({ tab, team, project, assignee: member }, scope), scope.personal),
  ).toMatchObject({
    workspaceId: team,
    projectId: project,
    archived: "only",
    assignee: undefined,
  });
  for (const id of [undefined, member]) {
    expect(query(parse({ tab, team: id, project: member }, scope), scope.personal)).toMatchObject({
      workspaceId: undefined,
      projectId: undefined,
      archived: "only",
    });
  }
});

it("only accepts known values in the selected workspace", () => {
  expect(
    address(
      parse(
        {
          tab: "team",
          team: member,
          project,
          assignee: member,
          view: "unknown",
          type: "constructor",
          priority: "urgent",
          sort: "toString",
          text: "private",
        },
        scope,
      ),
    ),
  ).toBe("/app/tasks");
  expect(address(parse({ tab: "team", team, project: member, assignee: project }, scope))).toBe(
    "/app/tasks?tab=team&team=" + team,
  );
  expect(
    address(parse({ tab: "team", team, assignee: member }, { ...scope, members: undefined })),
  ).toBe("/app/tasks?tab=team&team=" + team);
  expect(address(parse({ tab: "all", assignee: "none", project, team }, scope))).toBe(
    "/app/tasks?tab=all",
  );
  expect(address(parse({ tab: "team", assignee: "none" }, { ...scope, teams: [] }))).toBe(
    "/app/tasks",
  );
  expect(
    address(
      parse(
        { tab: "personal", assignee: "me", team, view: "board", sort: "status", status: "done" },
        scope,
      ),
    ),
  ).toBe("/app/tasks?tab=personal&view=board");
});

it("keeps the first page cursor scope identical to the API filters", () => {
  const controls = parse(
    {
      tab: "team",
      team,
      project,
      assignee: member,
      type: "feature",
      priority: "low",
      status: "todo",
      sort: "priority",
    },
    scope,
  );
  expect(
    parse(
      Object.fromEntries(new URL(address(controls), "https://example.test").searchParams),
      scope,
    ),
  ).toEqual(controls);
  const input = query(controls, scope.personal, undefined, "  field map  ");
  expect(input).toMatchObject({
    workspaceId: team,
    projectId: project,
    assignee: member,
    status: ["TODO"],
    type: ["FEATURE"],
    priority: ["LOW"],
    text: "field map",
    sort: "priority",
    archived: "exclude",
    limit: 20,
  });
  expect(JSON.stringify(input)).toBe(JSON.stringify(SearchTasksInput.parse(input)));
  expect(query(controls, scope.personal, "DONE", "field map", "next")).toEqual({
    ...input,
    status: ["DONE"],
    cursor: "next",
  });
  expect(address(controls)).not.toContain("field");
});

it("uses the filtered count for paging and the full count for the tab", () => {
  const countsByStatus = { TODO: 24, IN_PROGRESS: 5, DONE: 8 };
  const page = { items: [], nextCursor: null };
  const input = query(parse({}, scope), scope.personal);
  expect(taskPage({ ...page, countsByStatus }, input).total).toBe(37);
  const filtered = taskPage({ ...page, countsByStatus }, { ...input, status: ["TODO"] });
  expect(filtered.total).toBe(24);
  expect(total(filtered.countsByStatus!)).toBe(37);
  expect(taskPage(page, { ...input, status: ["TODO"] }, filtered)).toEqual(filtered);
  expect(() => taskPage(page, input)).toThrow("Missing task counts");
});

function emptyDirectory(params: Record<string, string>, choices: Scope) {
  const initial = parse(params, choices);
  const empty = {
    items: [],
    nextCursor: null,
    total: 0,
    countsByStatus: { TODO: 0, IN_PROGRESS: 0, DONE: 0 },
  };
  return renderToStaticMarkup(
    createElement(TaskDirectory, {
      scope: choices,
      initial,
      memberships: [],
      userId: choices.userId,
      first: initial.view === "board" ? [empty, empty, empty] : [empty],
    }),
  );
}

it("uses Me for the viewer's own Team assignment link", () => {
  const params = { tab: "team", team, assignee: member };
  const own = { ...scope, userId: member, members: [] };
  expect(parse(params, own)).toEqual(parse({ ...params, assignee: "me" }, own));
  expect(parse(params, { ...own, members: null }).assignee).toBe("me");
  expect(parse({ ...params, tab: "all" }, own).assignee).toBeUndefined();
});

it("distinguishes an unavailable Team assignee from unavailable choices", () => {
  const params = { tab: "team", team, assignee: member };
  const notice =
    "This person is no longer available in this Team, so the assignee filter was not applied.";
  const missing = { ...scope, members: [] };
  expect(emptyDirectory(params, missing)).toContain(notice);
  const failed = emptyDirectory(params, { ...scope, members: null });
  expect(failed).toContain("Some filter choices are unavailable.");
  expect(failed).not.toContain(notice);
  expect(emptyDirectory(params, scope)).not.toContain(notice);
  expect(emptyDirectory({ ...params, tab: "personal" }, missing)).not.toContain(notice);
  expect(emptyDirectory({ ...params, assignee: "me" }, missing)).not.toContain(notice);
  expect(emptyDirectory({ tab: "team", team }, missing)).not.toContain(notice);
});

it.each(["projects", "members"] as const)(
  "retries the original address when %s fail without using an unchecked ID",
  (field) => {
    const params = {
      tab: "team",
      team,
      view: "board",
      sort: "priority",
      type: "feature",
      priority: "low",
      project,
      assignee: member,
    };
    const failed = { ...scope, [field]: null };
    const html = emptyDirectory(params, failed);
    const href = html.match(/href="([^"]*)">Try again<\/a>/)?.[1];
    expect(href).toBeDefined();
    const requested = "https://example.test/app/tasks?" + new URLSearchParams(params);
    const retry = new URL(href!.replaceAll("&amp;", "&"), requested);
    expect(retry.href).toBe(requested);
    const unchecked = field === "projects" ? project : member;
    expect(html).not.toContain(unchecked);
    expect(JSON.stringify(query(parse(params, failed), scope.personal))).not.toContain(unchecked);
    const restored = Object.fromEntries(retry.searchParams);
    expect(query(parse(restored, scope), scope.personal)).toMatchObject({
      projectId: project,
      assignee: member,
    });
    expect(
      JSON.stringify(
        query(parse(restored, { ...scope, projects: [], members: [] }), scope.personal),
      ),
    ).not.toContain(unchecked);
  },
);

it.each([
  ["my", "You have no active Personal tasks and no active Team tasks assigned to you."],
  ["personal", "You have no active Personal tasks."],
  ["team", "This Team has no active tasks."],
  ["all", "There are no active tasks in your workspaces."],
])("describes only active tasks on %s when archived tasks can exist", (tab, message) => {
  expect(emptyDirectory({ tab }, scope)).toContain(message);
});

it.each(["personal", "team", "archived"] as const)(
  "keeps pending %s IDs only in compatible addresses",
  (tab) => {
    const failed = { ...scope, projects: null, members: null };
    const params = new URLSearchParams({ tab, team, project, assignee: member });
    const current = parse(Object.fromEntries(params), failed);
    for (const change of [{ view: "board" }, { sort: "priority" }] as const) {
      const next = { ...current, ...change };
      const url = nextAddress(current, next, failed, params);
      expect(url).toContain("project=" + project);
      expect(url.includes("assignee=" + member)).toBe(tab === "team");
      expect(
        query(
          parse(Object.fromEntries(new URL(url, "https://example.test").searchParams), failed),
          scope.personal,
        ),
      ).toMatchObject({ projectId: undefined, assignee: undefined });
    }
    for (const next of [
      { ...current, tab: "all" as const },
      { ...current, team: member },
    ]) {
      expect(nextAddress(current, next, failed, params)).toBe(address(next));
    }
    expect(nextAddress(current, { ...current, view: "board" }, scope, params)).not.toContain(
      project,
    );
  },
);

it.each(["me", "none"])(
  "does not restore a removed %s filter after a failed member lookup",
  (assignee) => {
    const failed = { ...scope, members: null };
    const params = new URLSearchParams({ tab: "team", team, assignee });
    const current = parse(Object.fromEntries(params), failed);
    expect(current.assignee).toBe(assignee);
    expect(nextAddress(current, { ...current, assignee: undefined }, failed, params)).toBe(
      "/app/tasks?tab=team&team=" + team,
    );
    params.set("assignee", "invalid");
    expect(
      nextAddress(
        parse(Object.fromEntries(params), failed),
        { ...current, assignee: undefined },
        failed,
        params,
      ),
    ).not.toContain("assignee");
  },
);

it.each(["list", "board"])(
  "renders the same %s link as a normal click with unchecked filters",
  (view) => {
    const params = {
      tab: "team",
      team,
      project,
      assignee: member,
      view: view === "board" ? "list" : "board",
    };
    const failed = { ...scope, projects: null, members: null };
    const html = emptyDirectory(params, { ...failed, unchecked: uncheckedFilters(params, failed) });
    const current = parse(params, failed);
    const target = parse({ ...params, view }, failed);
    const href = nextAddress(current, target, failed, new URLSearchParams(params));
    expect(href).toContain("project=" + project);
    expect(href).toContain("assignee=" + member);
    const nav = html.match(/<nav aria-label="View"[^>]*>(.*?)<\/nav>/)?.[1];
    expect(nav).toContain('href="' + href.replaceAll("&", "&amp;") + '"');
    expect(query(current, scope.personal)).toMatchObject({
      projectId: undefined,
      assignee: undefined,
    });
  },
);

it("uses UTC dates, roles and distinct ID suffixes only for duplicate names", () => {
  const names = (entries: Parameters<typeof distinctNames>[0]) =>
    distinctNames(entries).map((item) => item.name);
  const first = { id: "100000001", name: "Atlas" };
  const second = { id: "200000001", name: "Atlas" };
  const unique = { id: team, name: "River" };
  expect(names([first, second, unique])).toEqual([
    "Atlas · 100000001",
    "Atlas · 200000001",
    "River",
  ]);
  expect(
    names([
      { ...first, createdAt: "2026-04-01T23:59:59Z" },
      { ...second, createdAt: "2026-04-02T00:00:00Z" },
    ]),
  ).toEqual(["Atlas · 2026-04-01 UTC", "Atlas · 2026-04-02 UTC"]);
  expect(
    names([
      { ...first, role: "MEMBER" },
      { ...second, role: "MEMBER" },
    ]),
  ).toEqual(["Atlas · Member · 100000001", "Atlas · Member · 200000001"]);
});

it("labels equal names with each Team role", () => {
  const people = (["ADMIN", "OWNER", "MEMBER", "VIEWER"] as const).map((role) => ({
    id: role,
    role,
    name: "Robin",
  }));
  expect(distinctNames(people).map((item) => item.name)).toEqual([
    "Robin · Admin",
    "Robin · Owner",
    "Robin · Member",
    "Robin · Viewer",
  ]);
});

it("distinguishes a Team called Personal from the Personal workspace", () => {
  expect(teamChoices(scope.personal, [{ id: team, name: "Personal" }])).toEqual([
    { id: team, name: "Personal · " + team.slice(-8) },
  ]);
});
