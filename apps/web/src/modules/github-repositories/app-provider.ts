import "server-only";
import {
  type GitHubCandidate,
  GitHubDiscovery,
  GitHubLogin,
  GitHubRepositoryName,
  GitHubVisibility,
  type GitHubFlow,
  type GitHubRepositoryState,
} from "@devws/contracts";
import { z } from "zod";
import { getLogger } from "@/lib/logger";
import { type App, verifier } from "./app";
import {
  appToken,
  installationSchema,
  metadataRead,
  readJson,
  request,
  tokenCredential,
  tokenDetails,
} from "./provider";

const identity = z.object({ id: z.int().positive(), login: GitHubLogin });
const repository = z.object({
  id: z.int().positive(),
  owner: installationSchema.shape.account,
  full_name: GitHubRepositoryName,
  visibility: GitHubVisibility,
});
const candidate = repository.extend({
  permissions: z.object({
    admin: z.boolean(),
    maintain: z.boolean().optional(),
    push: z.boolean(),
    triage: z.boolean().optional(),
    pull: z.boolean(),
  }),
});
const installations = z.object({
  total_count: z.int().nonnegative(),
  installations: z.array(z.unknown()).max(10),
});
const repositories = z.object({
  total_count: z.int().nonnegative(),
  repositories: z.array(z.unknown()).max(100),
});
const allowed = new Set(["metadata", "pull_requests", "contents", "issues", "checks", "statuses"]);
function permitted(permissions: Record<string, string>) {
  return (
    permissions.metadata === "read" &&
    Object.entries(permissions).every(([key, value]) => allowed.has(key) && value === "read")
  );
}

type Loss = NonNullable<GitHubRepositoryState["lossReason"]>;
class Denied extends Error {
  constructor(readonly reason: Loss) {
    super();
  }
}

type Endpoint = "discovery" | "list" | "installation" | "token" | "scope" | "user" | "collaborator";
const scopeDenial =
  "There is at least one repository that does not exist or is not accessible to the parent installation.";
async function json(response: Response, endpoint: Endpoint = "discovery") {
  if (response.status === 200 && endpoint !== "token")
    return readJson(response, endpoint === "list" ? 2 * 1024 * 1024 : undefined);
  // Only an explicit denial at the relevant endpoint establishes a loss.
  if (response.status === 422 && endpoint === "token") {
    if (z.object({ message: z.literal(scopeDenial) }).safeParse(await readJson(response)).success)
      throw new Denied("repository_removed");
  } else if (
    endpoint !== "discovery" &&
    endpoint !== "list" &&
    response.status === 403 &&
    !response.headers.has("retry-after") &&
    response.headers.get("x-ratelimit-remaining") !== "0"
  ) {
    const denial = z.object({ message: z.literal("Resource not accessible by integration") });
    if (denial.safeParse(await readJson(response)).success) throw new Denied("access_denied");
  } else {
    await response.body?.cancel();
    if (response.status === 404) {
      if (endpoint === "installation") throw new Denied("installation_removed");
      if (endpoint === "user" || endpoint === "collaborator") throw new Denied("role_lost");
    }
  }
  throw new Error("GitHub request failed");
}

async function revoke(token: string, app?: App) {
  try {
    const signal = AbortSignal.timeout(1000);
    const response = app
      ? await fetch(`https://api.github.com/applications/${app.clientId}/token`, {
          method: "DELETE",
          redirect: "error",
          cache: "no-store",
          credentials: "omit",
          signal,
          headers: {
            authorization:
              "Basic " + Buffer.from(`${app.clientId}:${app.secret}`).toString("base64"),
            accept: "application/vnd.github+json",
            "content-type": "application/json",
            "x-github-api-version": "2026-03-10",
          },
          body: JSON.stringify({ access_token: token }),
        })
      : await request("/installation/token", token, signal, "DELETE");
    await response.body?.cancel();
    if (response.status === 204) return;
  } catch {
    // Cleanup has a separate deadline even when discovery timed out.
  }
  try {
    getLogger({ bindRequest: false }).warn(
      { event: "github.token_revocation_failed" },
      "GitHub token revocation failed",
    );
  } catch {
    // Cleanup diagnostics cannot change the verification result.
  }
}

type Discovery =
  | z.infer<typeof GitHubDiscovery>
  | Extract<GitHubFlow, { status: "failed" }>
  | { status: "install_required"; incomplete: boolean };

async function choices(
  app: App,
  user: z.infer<typeof identity>,
  token: string,
  signal: AbortSignal,
): Promise<Discovery> {
  const page = installations.parse(
    await json(await request("/user/installations?per_page=10", token, signal), "list"),
  );
  if (page.total_count < page.installations.length) throw new Error("Invalid installation count");
  const candidates: GitHubCandidate[] = [];
  const moreInstallations = page.total_count > page.installations.length;
  let limited = moreInstallations && page.installations.length === 10;
  let omittedBelowWrite = false;
  let failed = moreInstallations && page.installations.length < 10;
  let suspended = false;
  let permissions = false;
  let remaining = 8;
  for (const item of page.installations) {
    const install = installationSchema.safeParse(item).data;
    if (!install || install.app_id !== Number(app.appId)) {
      failed = true;
      continue;
    }
    const isSuspended = install.suspended_at !== null;
    const invalidPermissions = !permitted(install.permissions);
    suspended ||= isSuspended;
    permissions ||= invalidPermissions;
    if (isSuspended || invalidPermissions) continue;
    for (let n = 1; ; n++) {
      if (signal.aborted) {
        failed = true;
        break;
      }
      if (remaining-- <= 0 || candidates.length >= 300) {
        limited = true;
        break;
      }
      const path = `/user/installations/${install.id}/repositories?per_page=100&page=${n}`;
      let result;
      try {
        result = repositories.parse(await json(await request(path, token, signal), "list"));
        if ((n - 1) * 100 + result.repositories.length > result.total_count)
          throw new Error("Invalid repository count");
      } catch {
        failed = true;
        break;
      }
      for (const [index, item] of result.repositories.entries()) {
        const repo = candidate.safeParse(item).data;
        if (
          !repo ||
          repo.owner.id !== install.account.id ||
          repo.owner.type !== install.account.type
        ) {
          failed = true;
          continue;
        }
        const p = repo.permissions;
        if (!p.admin && !p.maintain && !p.push) {
          omittedBelowWrite = true;
          continue;
        }
        candidates.push({
          repositoryId: repo.id,
          name: repo.full_name,
          visibility: repo.visibility,
          role: p.admin ? "admin" : p.maintain ? "maintain" : "write",
          installationId: install.id,
          accountId: repo.owner.id,
          accountType: repo.owner.type,
        });
        if (candidates.length === 300) {
          if (index < result.repositories.length - 1) limited = true;
          break;
        }
      }
      if ((n - 1) * 100 + result.repositories.length >= result.total_count) break;
      if (result.repositories.length < 100) {
        failed = true;
        break;
      }
    }
  }
  const incomplete = failed || limited || permissions || suspended;
  const reason = failed
    ? "provider"
    : limited
      ? "limit"
      : permissions
        ? "permissions"
        : suspended
          ? "suspended"
          : omittedBelowWrite
            ? "below_write"
            : undefined;
  if (!candidates.length) {
    if (reason) return { status: "failed", reason, incomplete, omittedBelowWrite };
    return { status: "install_required", incomplete: false };
  }
  return {
    reason,
    status: "choose",
    githubUserId: user.id,
    githubLogin: user.login,
    candidates,
    incomplete,
    omittedBelowWrite,
  };
}

export async function discover(app: App, state: string, code: string): Promise<Discovery> {
  const signal = AbortSignal.timeout(6000);
  let token: string | undefined;
  try {
    const exchange = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      signal,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_id: app.clientId,
        client_secret: app.secret,
        code,
        redirect_uri: app.redirectUri,
        code_verifier: verifier(app, state),
      }),
    });
    // Extract usable credentials for cleanup even on an unexpected 2xx.
    const body = exchange.ok ? await readJson(exchange) : await json(exchange);
    token = z.object({ access_token: tokenCredential.shape.token }).parse(body).access_token;
    if (exchange.status !== 200) throw new Error("Unexpected exchange status");
    z.object({
      token_type: z.literal("bearer"),
      scope: z.literal(""),
      error: z.never().optional(),
    }).parse(body);
    const user = identity.parse(await json(await request("/user", token, signal)));
    return await choices(app, user, token, signal);
  } catch {
    return { status: "failed", reason: "provider", incomplete: true };
  } finally {
    if (token) await revoke(token, app);
  }
}

export type Target = Pick<
  GitHubCandidate,
  "repositoryId" | "accountId" | "installationId" | "accountType" | "visibility"
> & { githubUserId: number };
const scopedToken = tokenDetails.extend({
  repository_selection: z.literal("selected").optional(),
  repositories: z
    .array(z.object({ id: z.int().positive() }))
    .length(1)
    .optional(),
});
const scoped = z.object({
  total_count: z.int().nonnegative(),
  repositories: z.array(repository).max(2),
});
const collaborator = z.object({
  permission: z.enum(["admin", "write", "read", "none", "maintain", "triage"]),
  user: identity,
});

export async function verifyAccess(app: App, target: Target) {
  const signal = AbortSignal.timeout(6000);
  let token: string | undefined;
  try {
    const jwt = appToken(Number(app.appId), app.key);
    const path = `/app/installations/${target.installationId}`;
    const install = installationSchema.parse(
      await json(await request(path, jwt, signal), "installation"),
    );
    if (install.id !== target.installationId || install.app_id !== Number(app.appId))
      throw new Error("Unexpected installation identity");
    if (!permitted(install.permissions)) throw new Denied("access_denied");
    if (install.suspended_at !== null) throw new Denied("installation_suspended");
    if (install.account.id !== target.accountId || install.account.type !== target.accountType)
      throw new Denied("owner_changed");
    const mint = await request(path + "/access_tokens", jwt, signal, "POST", {
      repository_ids: [target.repositoryId],
      permissions: { metadata: "read" },
    });
    const issued = mint.ok ? await readJson(mint) : await json(mint, "token");
    token = tokenCredential.parse(issued).token;
    if (mint.status !== 201) throw new Error("Unexpected token status");
    const details = scopedToken.parse(issued);
    if (details.repositories && details.repositories[0]?.id !== target.repositoryId)
      throw new Error("Unexpected token scope");
    if (Date.parse(details.expires_at) <= Date.now()) throw new Error("Expired token");
    if (!metadataRead.safeParse(details.permissions).success) throw new Denied("access_denied");
    const result = scoped.parse(
      await json(await request("/installation/repositories?per_page=2", token, signal), "scope"),
    );
    if (result.total_count !== result.repositories.length)
      throw new Error("Incomplete installation scope");
    const [repo] = result.repositories;
    if (!repo) throw new Denied("repository_removed");
    if (repo.id !== target.repositoryId || result.total_count !== 1)
      throw new Error("Unexpected repository scope");
    if (repo.owner.id !== target.accountId) throw new Denied("repository_transferred");
    if (repo.owner.type !== target.accountType) throw new Error("Unexpected owner type");
    if (repo.visibility !== target.visibility)
      return { status: "lost", reason: "visibility_changed", visibility: repo.visibility } as const;
    const user = identity.parse(
      await json(await request(`/user/${target.githubUserId}`, token, signal), "user"),
    );
    if (user.id !== target.githubUserId) throw new Error("Unexpected user identity");
    const rolePath = `/repos/${repo.full_name}/collaborators/${user.login}/permission`;
    const role = collaborator.parse(
      await json(await request(rolePath, token, signal), "collaborator"),
    );
    if (role.user.id !== user.id || !["admin", "maintain", "write"].includes(role.permission))
      throw new Denied("role_lost");
    return {
      status: "verified",
      name: repo.full_name,
      url: `https://github.com/${repo.full_name}`,
      githubLogin: user.login,
      repositoryRole: role.permission,
    } as const;
  } catch (error) {
    if (error instanceof Denied) return { status: "lost", reason: error.reason } as const;
    return { status: "unavailable" } as const;
  } finally {
    if (token) await revoke(token);
  }
}
