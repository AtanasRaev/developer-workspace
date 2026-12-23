import { randomBytes } from "node:crypto";
import { vi } from "vitest";
import { configureApp, installation, repository, token } from "./github-pilot";

const random = () => randomBytes(24).toString("base64url");
export const code = random();
export const oauth = { access_token: random(), refresh_token: random() };
export const githubUser = { id: 55, login: "connector_org" };
export const repo = repository("owner_org/Example", {
  visibility: "private",
  permissions: { push: true, admin: false, pull: true },
});
export const role = { permission: "write", role_name: "custom", user: githubUser };
export const listing = { total_count: 1, repositories: [repo] };
const answers = {
  "/login/oauth/access_token": oauth,
  "/user": githubUser,
  "/user/installations": { total_count: 1, installations: [installation] },
  "/user/installations/22/repositories": listing,
  "/applications/SyntheticClientID/token": null,
  "/app/installations/22": installation,
  "/app/installations/22/access_tokens": {
    token,
    permissions: { metadata: "read" },
    expires_at: new Date(Date.now() + 3600000).toISOString(),
  },
  "/installation/repositories": listing,
  "/user/55": githubUser,
  "/repos/owner_org/Example/collaborators/connector_org/permission": role,
  "/installation/token": null,
};
export const lookup = Object.keys(answers).slice(5, 10);
export const authorization = Object.keys(answers).slice(0, 4);
export function fakeApp() {
  configureApp();
  const handlers: Record<string, (url: URL) => Response | Promise<Response>> = {};
  const calls = vi.fn(async (input: string, init: RequestInit) => {
    init.signal?.throwIfAborted();
    const url = new URL(input);
    const path = url.pathname;
    if (handlers[path]) return handlers[path](url);
    const answer = answers[path as keyof typeof answers];
    if (answer === undefined) throw new Error("Unexpected request");
    if (answer === null) return new Response(null, { status: 204 });
    return Response.json(answer, { status: path.endsWith("/access_tokens") ? 201 : 200 });
  });
  vi.stubGlobal("fetch", calls);
  return { calls, handlers };
}
