import { generateKeyPairSync, randomBytes } from "node:crypto";
import { vi } from "vitest";

const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
  format: "pem",
  type: "pkcs8",
});

export const token = ["ghs", randomBytes(48).toString("base64url")].join("_");
export const repositoryUrl = "https://github.com/TestOwner/TestRepo";

export function configureGitHubPilot(workspaceId: string, extra = {}) {
  vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", key.toString());
  vi.stubEnv(
    "GITHUB_PILOT_BINDING",
    JSON.stringify({
      workspaceId,
      appId: 11,
      installationId: 22,
      accountId: 33,
      accountType: "User",
      repositoryId: 44,
      ...extra,
    }),
  );
}

export const installation = {
  id: 22,
  app_id: 11,
  account: { id: 33, type: "User", login: "TestOwner" },
  target_id: 33,
  target_type: "User",
  app_slug: "synthetic-app",
  events: [],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  suspended_by: null,
  repositories_url: "https://api.github.com/installation/repositories",
  html_url: "https://github.com/settings/installations/22",
  suspended_at: null,
  repository_selection: "selected",
  permissions: { metadata: "read" },
};

export function repository(fullName = "TestOwner/TestRepo", extra = {}) {
  return {
    id: 44,
    owner: { id: 33, type: "User", login: fullName.split("/")[0] },
    name: fullName.split("/")[1],
    private: true,
    visibility: "private",
    full_name: fullName,
    html_url: `https://github.com/${fullName}`,
    ...extra,
  };
}

export const branchInstallationPermissions = {
  metadata: "read",
  pull_requests: "read",
  contents: "read",
};
export const branchTokenPermissions = { metadata: "read", contents: "read" };
export const issueInstallationPermissions = { ...branchInstallationPermissions, issues: "read" };
export const ciInstallationPermissions = {
  ...issueInstallationPermissions,
  checks: "read",
  statuses: "read",
};
export const issueTokenPermissions = { metadata: "read", issues: "read" };

export function mockGitHub(
  overrides: {
    installation?: () => Response | Promise<Response>;
    issue?: () => Response | Promise<Response>;
    repositories?: () => Response | Promise<Response>;
    attachment?: (url: URL) => Response | Promise<Response>;
    branches?: (url: URL) => Response | Promise<Response>;
    commits?: (url: URL) => Response | Promise<Response>;
    issues?: (url: URL) => Response | Promise<Response>;
    cleanup?: () => Response | Promise<Response>;
  } = {},
) {
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (new URL(url).origin !== "https://api.github.com" || init?.redirect !== "error") {
      throw new Error("Unexpected GitHub destination");
    }
    const target = new URL(url);
    const path = target.pathname;
    const method =
      path === "/app/installations/22/access_tokens"
        ? "POST"
        : path === "/installation/token"
          ? "DELETE"
          : "GET";
    const auth = new Headers(init.headers).get("authorization");
    const authorized = path.startsWith("/app/installations/")
      ? /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(auth ?? "")
      : auth === "Bearer " + token;
    if (init.method !== method || !authorized) throw new Error("Unexpected GitHub request");
    if (overrides.attachment && target.pathname.startsWith("/repos/"))
      return overrides.attachment(target);
    if (overrides.branches && target.pathname.endsWith("/branches")) {
      return overrides.branches(target);
    }
    if (overrides.commits && target.pathname.endsWith("/commits")) {
      return overrides.commits(target);
    }
    if (overrides.issues && target.pathname.endsWith("/issues")) {
      return overrides.issues(target);
    }
    switch (target.pathname) {
      case "/app/installations/22":
        return overrides.installation?.() ?? Response.json(installation);
      case "/app/installations/22/access_tokens":
        return (
          overrides.issue?.() ??
          Response.json(
            {
              token,
              expires_at: new Date(Date.now() + 3600000).toISOString(),
              permissions: { metadata: "read" },
            },
            { status: 201 },
          )
        );
      case "/installation/repositories":
        return (
          overrides.repositories?.() ??
          Response.json({ total_count: 1, repositories: [repository()] })
        );
      case "/installation/token":
        return overrides.cleanup?.() ?? new Response(null, { status: 204 });
      default:
        throw new Error("Unexpected GitHub endpoint");
    }
  });
  vi.stubGlobal("fetch", request);
  return request;
}

export function attachmentProvider(
  attachment: (url: URL) => Response | Promise<Response>,
  permissions: Record<string, string>,
  overrides: Parameters<typeof mockGitHub>[0] = {},
) {
  return mockGitHub({
    installation: () =>
      Response.json({ ...installation, permissions: issueInstallationPermissions }),
    issue: () =>
      Response.json(
        { token, permissions, expires_at: new Date(Date.now() + 60_000).toISOString() },
        { status: 201 },
      ),
    attachment,
    ...overrides,
  });
}

export function configureApp() {
  vi.stubEnv("GITHUB_APP_ID", "11");
  vi.stubEnv("GITHUB_APP_CLIENT_ID", "SyntheticClientID");
  vi.stubEnv("GITHUB_APP_CLIENT_SECRET", randomBytes(20).toString("hex"));
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", key.toString());
  vi.stubEnv("GITHUB_APP_SLUG", "synthetic-app");
}
