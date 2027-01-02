import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  ConnectionStatus,
  ConnectionStatusQuery,
  GitHubActivity,
  GitHubActivityQuery,
  buildOpenApiDocument,
} from "@devws/contracts";
import { activityQuery } from "@/modules/github-repositories/activity-query";
import { hasPermission } from "@/modules/github-repositories/app-provider";
import type { VerifiedRepository } from "@/modules/github-repositories/provider";

const range = { from: "2026-03-28T23:00:00Z", to: "2026-03-29T22:00:00Z" };
const projectId = randomUUID();
const empty = { nodes: [], pageInfo: { hasNextPage: false } };
const repo = {
  databaseId: 44,
  open: { totalCount: 0 },
  pulls: empty,
  refs: empty,
  defaultBranchRef: null,
};
async function read(repository: object, errors?: object[]) {
  const calls: object[] = [];
  const source: VerifiedRepository = {
    name: "Example/Project",
    repositoryId: 44,
    get() {
      throw new Error("unexpected REST read");
    },
    async details(stage, body, parse) {
      calls.push({ stage, body });
      return parse({ data: { repository }, errors });
    },
  };
  const { activity } = await activityQuery(source, 55, range);
  expect(calls).toEqual([
    {
      stage: "activity",
      body: {
        query: expect.stringContaining("refs/heads/"),
        variables: { ...range, owner: "Example", name: "Project" },
      },
    },
  ]);
  return activity;
}
it("requires both repository permissions and rejects partial or inconsistent answers", async () => {
  expect(hasPermission(1, "activity")).toBe(false);
  expect(hasPermission(2, "activity")).toBe(false);
  expect(hasPermission(3, "activity")).toBe(true);
  expect(await read(repo)).toEqual({ events: [], incomplete: [], openPullRequests: 0 });
  expect(await read(repo, [{ message: "hidden" }])).toBeNull();
  expect(await read({ ...repo, databaseId: 22 })).toBeNull();
  expect(await read({ ...repo, open: { totalCount: -1 } })).toBeNull();
});
it("reads commits outside the default branch and filters both PR times separately", async () => {
  const author = { __typename: "User", databaseId: 55 };
  const history = {
    ...empty,
    nodes: [
      {
        oid: "a".repeat(40),
        message: "😀".repeat(300),
        committedDate: range.from,
        author: { user: author },
      },
    ],
  };
  const pull = { author, number: 1, title: "Title", createdAt: range.from, mergedAt: range.to };
  const activity = await read({
    ...repo,
    refs: { ...empty, nodes: [{ target: { history } }, { target: null }] },
    pulls: {
      ...empty,
      nodes: [
        pull,
        { ...pull, createdAt: "2026-01-01T00:00:00Z", mergedAt: range.from, number: 2 },
      ],
    },
  });
  expect(activity?.events.map((event) => event.type)).toEqual(["commit", "opened", "merged"]);
  expect(activity?.incomplete).toEqual(["history"]);
  GitHubActivity.parse({ projects: [{ projectId, status: "read", ...activity }] });
});
it("publishes session GETs and rejects invalid intervals, extra parameters and false counts", () => {
  const { paths } = buildOpenApiDocument("session");
  for (const path of [
    "/api/v1/connection-status",
    "/api/v1/workspaces/{id}/github-activity",
  ] as const) {
    expect(paths[path].get.security).toEqual([{ sessionCookie: [] }]);
  }
  expect(GitHubActivityQuery.parse(range)).toEqual(range);
  for (const invalid of [
    { ...range, to: range.from },
    { from: range.to, to: range.from },
    { ...range, from: "2026-03-28T20:59:59Z" },
    { ...range, from: "2026-03-29T00:00:00+01:00" },
    { ...range, page: 1 },
  ])
    expect(GitHubActivityQuery.safeParse(invalid).success).toBe(false);
  expect(ConnectionStatusQuery.safeParse({ workspaceId: "x" }).success).toBe(false);
  expect(ConnectionStatusQuery.safeParse({ userId: randomUUID() }).success).toBe(false);
  for (const status of ["not_read", "unavailable", "no_permission", "needs_attention"]) {
    expect(
      GitHubActivity.safeParse({ projects: [{ projectId, status, openPullRequests: 0 }] }).success,
    ).toBe(false);
  }
});

it("requires the check action and the count of checkable unknown connections in both contracts", () => {
  const connection = {
    workspaceId: randomUUID(),
    projectId,
    name: "Example",
    repositoryName: "Example/Repo",
    color: null,
    icon: null,
    state: "unknown",
    reason: null,
    verifiedAt: null,
    canCheck: false,
  };
  const github = {
    total: 1,
    unknown: 1,
    checkableUnknown: 0,
    problems: 0,
    oldestCheckAt: null,
    connections: [connection],
  };
  const herdr = { total: 0, online: 0, devices: [] };
  expect(ConnectionStatus.parse({ github, herdr })).toEqual({ github, herdr });
  for (const invalid of [
    { ...github, connections: [{ ...connection, workspaceId: undefined }] },
    { ...github, connections: [{ ...connection, repositoryName: "invalid" }] },
    { ...github, checkableUnknown: -1 },
    { ...github, checkableUnknown: undefined },
    { ...github, connections: [{ ...connection, canCheck: undefined }] },
    { ...github, connections: [{ ...connection, canCheck: "false" }] },
  ])
    expect(ConnectionStatus.safeParse({ github: invalid, herdr }).success).toBe(false);
  const { schemas } = buildOpenApiDocument("session").components;
  expect(schemas.ConnectionStatusEnvelope).toMatchObject({
    properties: {
      data: {
        properties: {
          github: {
            required: expect.arrayContaining(["checkableUnknown"]),
            properties: {
              checkableUnknown: { type: "integer", minimum: 0 },
              connections: {
                items: {
                  required: expect.arrayContaining(["workspaceId", "canCheck"]),
                  properties: { canCheck: { type: "boolean" }, repositoryName: { type: "string" } },
                },
              },
            },
          },
        },
      },
    },
  });
});
