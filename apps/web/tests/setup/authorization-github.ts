import { expect, vi } from "vitest";
import {
  date,
  operationRequest,
  writeHeaders,
  type WorkspaceFixture,
} from "./authorization-fixtures";
import {
  configureGitHubPilot,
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
