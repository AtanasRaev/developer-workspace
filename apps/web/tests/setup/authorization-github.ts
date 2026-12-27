import { randomUUID } from "node:crypto";
import { getDb } from "@/lib/db";
import { BASE_URL } from "./auth-request";
import { expect, vi } from "vitest";
import {
  date,
  operationRequest,
  writeHeaders,
  type WorkspaceFixture,
} from "./authorization-fixtures";
import {
  configureGitHubPilot,
  configureApp,
  installation,
  mockGitHub,
  repositoryUrl,
  token,
} from "./github-pilot";
import type { TestUser } from "./users";

export const commitSha = "1".repeat(40);

// The GitHub controls use the same local provider fixture as the domain tests.
export function configureRepositoryProvider(workspaceId: string) {
  configureGitHubPilot(workspaceId);
  const permissions = { metadata: "read", pull_requests: "read", contents: "read", issues: "read" };
  const baseFetch = mockGitHub({
    installation: () => Response.json({ ...installation, permissions }),
    branches: () => Response.json([{ name: "main" }]),
    commits: () =>
      Response.json([
        {
          sha: commitSha,
          commit: { message: "Matrix commit", committer: { date: `${date}T12:00:00Z` } },
        },
      ]),
    issues: () => Response.json([{ number: 42, title: "Matrix issue", state: "open" }]),
  });
  const pull = {
    number: 31,
    title: "Matrix pull request",
    state: "open",
    draft: false,
    base: { repo: { id: 44 } },
    html_url: `${repositoryUrl}/pull/31`,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === "/app/installations/22/access_tokens") {
        expect(new URL(url).origin).toBe("https://api.github.com");
        const { permissions } = JSON.parse(String(init?.body));
        return Response.json(
          { token, expires_at: new Date(Date.now() + 60_000).toISOString(), permissions },
          { status: 201 },
        );
      }
      if (path === "/repos/TestOwner/TestRepo/issues/42")
        return Response.json({
          number: 42,
          state: "open",
          node_id: "matrix-issue",
          repository_url: "https://api.github.com/repos/TestOwner/TestRepo",
        });
      if (path === `/repos/TestOwner/TestRepo/git/commits/${commitSha}`)
        return Response.json({ sha: commitSha });
      if (path === "/repos/TestOwner/TestRepo/pulls") return Response.json([pull]);
      if (path === "/repos/TestOwner/TestRepo/pulls/31") return Response.json(pull);
      return baseFetch(url, init);
    }),
  );
}

export async function connectRepository(fixture: WorkspaceFixture, owner: TestUser) {
  configureRepositoryProvider(fixture.id);
  const options = {
    cookie: owner.cookie,
    params: { id: fixture.id, projectId: fixture.projectId },
    headers: writeHeaders,
  };
  async function change(body: object) {
    const response = await operationRequest(
      "changeGitHubRepositoryConnection",
      {
        ...options,
        body: JSON.stringify(body),
      },
      false,
    );
    expect(response.status).toBe(200);
    return (await response.json()).data;
  }
  const preview = await change({ action: "preview", revision: 0 });
  await change({
    action: "connect",
    revision: 0,
    confirmation: preview.preview.confirmation,
  });
}

export async function expectGitHubRedirect(response: Response, operationId: string) {
  if (operationId === "finishGitHubAuthorization" || operationId === "returnFromGitHubSetup") {
    const url = new URL(response.headers.get("location")!);
    expect(url.origin).toBe(BASE_URL);
    if (operationId === "finishGitHubAuthorization") {
      expect(url.pathname).toMatch(/^\/app\/workspaces\/[a-f0-9-]+\/projects\/[a-f0-9-]+\/github$/);
      expect(url.search).toBe("?github=failed");
    } else expect(url.href).toBe(BASE_URL + "/app");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    return;
  }
  const path = operationId === "resolveCompletedSessionPullRequest" ? "pull/31" : "issues/42";
  expect(response.headers.get("location")).toBe(`${repositoryUrl}/${path}`);
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe("");
}

export async function prepareApp(operation: string, user?: TestUser) {
  if (
    ![
      "getGitHubFlow",
      "changeGitHubFlow",
      "finishGitHubAuthorization",
      "returnFromGitHubSetup",
    ].includes(operation)
  )
    return;
  configureApp();
  if (operation !== "finishGitHubAuthorization" || !user) return;
  // Each account can return only to its own Personal project.
  const db = getDb();
  const { id } = await db.workspace.findFirstOrThrow({
    where: { ownerId: user.userId, type: "PERSONAL" },
  });
  const project = await db.project.create({
    data: { workspaceId: id, name: "Authorization", creationKey: randomUUID() },
  });
  const response = await operationRequest(
    "changeGitHubFlow",
    {
      params: { id, projectId: project.id },
      cookie: user.cookie,
      headers: writeHeaders,
      body: JSON.stringify({ action: "start" }),
    },
    false,
  );
  expect(response.status).toBe(200);
  const state = new URL((await response.json()).data.authorizeUrl).searchParams.get("state");
  return `?error=access_denied&state=${state}`;
}
