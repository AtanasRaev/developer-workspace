import { randomUUID } from "node:crypto";
import { getDb } from "@/lib/db";
import { savedConnection, sharingConfirmation } from "../fixtures/github-connection";
import { fakeApp, githubUser, installation, issued, lookup, role } from "./github-app";
import { repository, issueInstallationPermissions, repositoryUrl } from "./github-pilot";

const db = getDb();
export const prefix = "/repos/TestOwner/TestRepo/";
export const collaborator = prefix + "collaborators/" + githubUser.login + "/permission";
export function teamProvider() {
  const server = fakeApp();
  const { handlers } = server;
  handlers[lookup[0]!] = () =>
    Response.json({
      ...installation,
      permissions: issueInstallationPermissions,
      repository_selection: "all",
    });
  handlers[lookup[1]!] = (_, init) =>
    Response.json(
      { ...issued, permissions: JSON.parse(String(init.body)).permissions },
      { status: 201 },
    );
  handlers[lookup[2]!] = () => Response.json({ total_count: 1, repositories: [repository()] });
  handlers[collaborator] = () => Response.json({ ...role, permission: "admin" });
  for (let number = 1; number <= 45; number++) {
    handlers[prefix + "pulls/" + number] = () =>
      Response.json({
        number,
        state: "open",
        base: { repo: { id: 44 } },
        html_url: repositoryUrl + "/pull/" + number,
      });
    handlers[prefix + "issues/" + number] = () =>
      Response.json({
        number,
        state: "open",
        node_id: "matrix-issue",
        repository_url: "https://api.github.com" + prefix.slice(0, -1),
      });
  }
  const sha = "1".repeat(40);
  handlers[prefix + "git/commits/" + sha] = () => Response.json({ sha });
  return server;
}
export function teamConnection(workspaceId: string, projectId: string, owner: string) {
  return {
    ...savedConnection(workspaceId, projectId, owner),
    ...sharingConfirmation(owner),
    name: "TestOwner/TestRepo",
    url: repositoryUrl,
    verifiedAt: new Date(),
    listPermissions: 7,
    permissionsRevision: 1,
  };
}
export async function completed(
  workspaceId: string,
  projectId: string,
  timerUserId: string | null,
  stoppedAt = new Date(),
) {
  const startRequestKey = randomUUID();
  const scope = { workspaceId, projectId };
  await db.projectTimerRequest.create({
    data: {
      ...scope,
      timerUserId,
      memberRequestKey: timerUserId ? randomUUID() : null,
      requestKey: startRequestKey,
      action: "start",
      inputRevision: 0,
    },
  });
  return (await db.completedTimerSession.create({ data: { ...scope, startRequestKey, stoppedAt } }))
    .id;
}
