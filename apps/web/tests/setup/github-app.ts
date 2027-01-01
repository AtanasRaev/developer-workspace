import { createHash, randomBytes } from "node:crypto";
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
export const branchSha = (name: string) => createHash("sha1").update(name).digest("hex");
export const branchTip = (name: string) => ({
  name,
  prefix: "refs/heads/",
  target: {
    oid: branchSha(name),
    message: "Subject of " + name,
    committedDate: "2026-01-02T03:04:05Z",
    author: { user: { login: "reader" } },
  },
});
// Answer the review or branch query from its variables, as GitHub does for a quiet repository.
export function detailsAnswer(init: RequestInit, defaultBranch = "main") {
  const { query, variables } = JSON.parse(String(init.body));
  const values = Array.from({ length: 20 }, (_, i) => variables["n" + i]).filter(
    (_, i) => variables["use" + i],
  );
  if (query.includes("latestOpinionatedReviews")) {
    const latestOpinionatedReviews = { totalCount: 0, nodes: [] };
    const pulls = values.map((number, i) => [
      "pr" + i,
      { number, reviewDecision: null, latestOpinionatedReviews },
    ]);
    return { data: { repository: { databaseId: 44, ...Object.fromEntries(pulls) } } };
  }
  const compared = values.map((name, i) => [
    "c" + i,
    { aheadBy: i, behindBy: 0, headTarget: { oid: branchSha(name) } },
  ]);
  const branches = values.map((name, i) => ["b" + i, branchTip(name)]);
  return {
    data: {
      repository: {
        databaseId: 44,
        base: { name: defaultBranch, ...Object.fromEntries(compared) },
        ...Object.fromEntries(branches),
      },
    },
  };
}
export function fakeApp() {
  configureApp();
  const installationAuth = new Set(["Bearer " + token]);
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
          : path === "/user" || path.startsWith("/user/installations")
            ? auth === "Bearer " + oauth.access_token
            : installationAuth.has(auth ?? "");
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
  return { calls, handlers, installationAuth };
}
