import { expect, it } from "vitest";
import { SearchTasksInput } from "@devws/contracts";
import {
  address,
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
  personal: "00000000-0000-4000-8000-000000000004",
  teams: [{ id: team, name: "Atlas" }],
  members: [{ id: member, name: "Alex" }],
  projects: [{ id: project, name: "Signal" }],
};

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
