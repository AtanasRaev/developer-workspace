import "server-only";
import {
  GitHubCandidate,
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
  installations: z.array(installationSchema).max(10),
});
const repositories = z.object({
  total_count: z.int().nonnegative(),
  repositories: z.array(candidate).max(25),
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

async function json(response: Response, missing?: Loss, list = false) {
  if (response.status === 200 || response.status === 201)
    return readJson(response, list ? 2 * 1024 * 1024 : undefined);
  // The permissions header can also occur on a secondary rate limit.
  if (
    missing &&
    response.status === 403 &&
    !response.headers.has("retry-after") &&
    response.headers.get("x-ratelimit-remaining") !== "0"
  ) {
    const denial = z.object({ message: z.literal("Resource not accessible by integration") });
    if (denial.safeParse(await readJson(response)).success) throw new Denied("access_denied");
  } else {
    await response.body?.cancel();
    if (missing && response.status === 404) throw new Denied(missing);
    if (missing === "repository_removed" && response.status === 410)
      throw new Denied("repository_deleted");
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

export const discovery = z.object({
  status: z.literal("choose"),
  githubUserId: z.int().positive(),
  githubLogin: GitHubLogin,
  candidates: z.array(GitHubCandidate).max(100),
  incomplete: z.boolean(),
});
type Discovery =
  | z.infer<typeof discovery>
  | Extract<GitHubFlow, { status: "failed" }>
  | { status: "install_required"; incomplete: boolean };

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
    const body = await json(exchange);
    token = z.object({ access_token: tokenCredential.shape.token }).parse(body).access_token;
    const user = identity.parse(await json(await request("/user", token, signal)));
    const page = installations.parse(
      await json(await request("/user/installations?per_page=10", token, signal), undefined, true),
    );
    const candidates: GitHubCandidate[] = [];
    let incomplete = page.total_count > page.installations.length;
    let refused = false;
    let remaining = 8;
    for (const install of page.installations) {
      if (
        install.app_id !== Number(app.appId) ||
        install.suspended_at !== null ||
        !permitted(install.permissions)
      ) {
        refused = true;
        continue;
      }
      for (let n = 1; ; n++) {
        if (remaining-- <= 0 || candidates.length >= 100) {
          incomplete = true;
          break;
        }
        const path = `/user/installations/${install.id}/repositories?per_page=25&page=${n}`;
        const result = repositories.parse(
          await json(await request(path, token, signal), undefined, true),
        );
        for (const repo of result.repositories) {
          if (repo.owner.id !== install.account.id || repo.owner.type !== install.account.type)
            throw new Error("Unexpected repository owner");
          if (candidates.length >= 100) {
            incomplete = true;
            break;
          }
          const p = repo.permissions;
          candidates.push({
            repositoryId: repo.id,
            name: repo.full_name,
            visibility: repo.visibility,
            role: p.admin
              ? "admin"
              : p.maintain
                ? "maintain"
                : p.push
                  ? "write"
                  : p.triage
                    ? "triage"
                    : p.pull
                      ? "read"
                      : "none",
            installationId: install.id,
            accountId: repo.owner.id,
            accountType: repo.owner.type,
          });
        }
        if ((n - 1) * 25 + result.repositories.length >= result.total_count) break;
        if (result.repositories.length < 25) {
          incomplete = true;
          break;
        }
      }
    }
    if (!candidates.length)
      return refused
        ? { status: "failed", reason: "permissions" }
        : { status: "install_required", incomplete };
    return {
      status: "choose",
      githubUserId: user.id,
      githubLogin: user.login,
      candidates,
      incomplete: incomplete || refused,
    };
  } catch {
    return { status: "failed", reason: "provider" };
  } finally {
    if (token) await revoke(token, app);
  }
}

export type Target = Pick<
  GitHubCandidate,
  "repositoryId" | "accountId" | "installationId" | "accountType" | "visibility"
> & { githubUserId: number };
const scoped = z.object({
  total_count: z.int().nonnegative(),
  repositories: z.array(repository).max(2),
});
const collaborator = z.object({
  permission: z.enum(["admin", "write", "read", "none", "maintain", "triage"]),
  user: identity.nullable(),
});

export async function verifyAccess(app: App, target: Target) {
  const signal = AbortSignal.timeout(6000);
  let token: string | undefined;
  try {
    const jwt = appToken(Number(app.appId), app.key);
    const path = `/app/installations/${target.installationId}`;
    const install = installationSchema.parse(
      await json(await request(path, jwt, signal), "installation_removed"),
    );
    if (
      install.id !== target.installationId ||
      install.app_id !== Number(app.appId) ||
      !permitted(install.permissions)
    )
      throw new Denied("access_denied");
    if (install.suspended_at !== null) throw new Denied("installation_suspended");
    if (install.account.id !== target.accountId || install.account.type !== target.accountType)
      throw new Denied("owner_changed");
    const issued = await json(
      await request(path + "/access_tokens", jwt, signal, "POST", {
        repository_ids: [target.repositoryId],
        permissions: { metadata: "read" },
      }),
      "repository_removed",
    );
    token = tokenCredential.parse(issued).token;
    const details = tokenDetails.parse(issued);
    if (Date.parse(details.expires_at) <= Date.now()) throw new Error("Expired token");
    if (!metadataRead.safeParse(details.permissions).success) throw new Denied("access_denied");
    const result = scoped.parse(
      await json(
        await request("/installation/repositories?per_page=2", token, signal),
        "repository_removed",
      ),
    );
    if (result.total_count !== result.repositories.length)
      throw new Error("Incomplete installation scope");
    const [repo] = result.repositories;
    if (!repo || repo.id !== target.repositoryId || result.total_count !== 1)
      throw new Denied("repository_removed");
    if (repo.owner.id !== target.accountId || repo.owner.type !== target.accountType)
      throw new Denied("repository_transferred");
    if (repo.visibility !== target.visibility)
      return { status: "lost", reason: "visibility_changed", visibility: repo.visibility } as const;
    const user = identity.parse(
      await json(await request(`/user/${target.githubUserId}`, token, signal), "role_lost"),
    );
    if (user.id !== target.githubUserId) throw new Denied("role_lost");
    const rolePath = `/repos/${repo.full_name}/collaborators/${user.login}/permission`;
    const role = collaborator.parse(
      await json(await request(rolePath, token, signal), "role_lost"),
    );
    if (role.user?.id !== user.id || !["admin", "maintain", "write"].includes(role.permission))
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
