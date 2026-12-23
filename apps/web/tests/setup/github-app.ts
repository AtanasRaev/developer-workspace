import { randomBytes } from "node:crypto";
import { vi } from "vitest";
import { configureApp, installation as pilotInstallation, repository, token } from "./github-pilot";

const random = () => randomBytes(24).toString("base64url");
export const code = random();
export const oauth = {
  access_token: ["ghu", random()].join("_"),
  refresh_token: ["ghr", random()].join("_"),
  expires_in: 28800,
  refresh_token_expires_in: 15897600,
  scope: "",
  token_type: "bearer",
};
export const installation = {
  ...pilotInstallation,
  account: { ...pilotInstallation.account, login: "owner_org" },
};
export const githubUser = {
  id: 55,
  login: "connector_org",
  type: "User",
  site_admin: false,
  html_url: "https://github.com/connector_org",
  url: "https://api.github.com/users/connector_org",
};
export const repo = repository("owner_org/Example", {
  visibility: "private",
  permissions: { push: true, admin: false, pull: true },
});
export const role = { permission: "write", role_name: "custom", user: githubUser };
export const listing = { total_count: 1, repositories: [repo] };
const scoped = repository("owner_org/Example");
export const issued = {
  token,
  permissions: { metadata: "read" },
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  repository_selection: "selected",
  repositories: [scoped],
};
export const answers = {
  "/login/oauth/access_token": oauth,
  "/user": githubUser,
  "/user/installations": { total_count: 1, installations: [installation] },
  "/user/installations/22/repositories": listing,
  "/applications/SyntheticClientID/token": null,
  "/app/installations/22": installation,
  "/app/installations/22/access_tokens": issued,
  "/installation/repositories": { total_count: 1, repositories: [scoped] },
  "/user/55": githubUser,
  "/repos/owner_org/Example/collaborators/connector_org/permission": role,
  "/installation/token": null,
};
export const lookup = Object.keys(answers).slice(5, 10);
export const authorization = Object.keys(answers).slice(0, 4);
export function fakeApp() {
  configureApp();
  const handlers: Record<string, (url: URL, init: RequestInit) => Response | Promise<Response>> =
    {};
  const calls = vi.fn(async (input: string, init: RequestInit) => {
    init.signal?.throwIfAborted();
    const url = new URL(input);
    const path = url.pathname;
    const auth = new Headers(init.headers).get("authorization");
    const exchange = path === authorization[0];
    const basic = path === "/applications/SyntheticClientID/token";
    const app = path.startsWith("/app/installations/");
    const method =
      exchange || path === "/graphql" || path.endsWith("/access_tokens")
        ? "POST"
        : basic || path === "/installation/token"
          ? "DELETE"
          : "GET";
    const credential = exchange
      ? auth === null
      : basic
        ? auth ===
          "Basic " +
            Buffer.from("SyntheticClientID:" + process.env.GITHUB_APP_CLIENT_SECRET).toString(
              "base64",
            )
        : app
          ? /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(auth ?? "")
          : auth ===
            "Bearer " +
              (path === "/user" || path.startsWith("/user/installations")
                ? oauth.access_token
                : token);
    if (
      url.origin !== (exchange ? "https://github.com" : "https://api.github.com") ||
      init.method !== method ||
      !credential
    )
      throw new Error("Unexpected GitHub request");
    if (exchange) {
      const body = JSON.parse(String(init.body));
      if (
        body.client_id !== "SyntheticClientID" ||
        body.client_secret !== process.env.GITHUB_APP_CLIENT_SECRET ||
        !/^[\w-]{43}$/.test(body.code_verifier) ||
        !body.code
      )
        throw new Error("Invalid exchange");
    }
    if (handlers[path]) return handlers[path](url, init);
    const answer = answers[path as keyof typeof answers];
    if (answer === undefined) throw new Error("Unexpected request");
    if (answer === null) return new Response(null, { status: 204 });
    return Response.json(answer, { status: path.endsWith("/access_tokens") ? 201 : 200 });
  });
  vi.stubGlobal("fetch", calls);
  return { calls, handlers };
}
