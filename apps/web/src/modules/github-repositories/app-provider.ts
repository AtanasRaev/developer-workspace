import "server-only";
import { randomUUID } from "node:crypto";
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
import { ApiError } from "@/lib/api/errors";
import { getLogger } from "@/lib/logger";
import {
  type ActivityBudget,
  limitedRequest,
  Paused,
  ProviderLimit,
  graphqlBudgetUsed,
  graphqlRequest,
} from "./installation-limit";
import { type App, verifier } from "./app";
import {
  appToken,
  installationSchema,
  type VerifiedRepository,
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
  constructor(
    readonly reason: Loss,
    readonly visibility?: Target["visibility"],
  ) {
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

// Report a limit on the cleanup request. The caller has its result at this point.
async function revoke(token: string, app?: App, send = request) {
  let limited = false;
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
      : await send("/installation/token", token, signal, "DELETE");
    await response.body?.cancel();
    if (response.status === 204) return false;
  } catch (error) {
    // Cleanup has a separate deadline even when discovery timed out.
    limited = error instanceof ProviderLimit;
  }
  try {
    getLogger({ bindRequest: false }).warn(
      { event: "github.token_revocation_failed" },
      "GitHub token revocation failed",
    );
  } catch {
    // Cleanup diagnostics cannot change the verification result.
  }
  return limited;
}

type Discovery =
  | z.infer<typeof GitHubDiscovery>
  | Extract<GitHubFlow, { status: "failed" }>
  | { status: "install_required"; incomplete: boolean };

function sufficientRole(
  team: boolean,
  visibility: Target["visibility"],
  role: string | null,
): role is GitHubCandidate["role"] {
  return (
    role === "admin" ||
    ((!team || visibility === "public") && (role === "maintain" || role === "write"))
  );
}

async function choices(
  app: App,
  user: z.infer<typeof identity>,
  token: string,
  signal: AbortSignal,
  team: boolean,
): Promise<Discovery> {
  const send = limitedRequest(String(user.id));
  const page = installations.parse(
    await json(await send("/user/installations?per_page=10", token, signal), "list"),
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
        result = repositories.parse(await json(await send(path, token, signal), "list"));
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
        const role = p.admin ? "admin" : p.maintain ? "maintain" : p.push ? "write" : null;
        if (!sufficientRole(team, repo.visibility, role)) {
          omittedBelowWrite = true;
          continue;
        }
        candidates.push({
          repositoryId: repo.id,
          name: repo.full_name,
          visibility: repo.visibility,
          role,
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

export async function discover(
  app: App,
  state: string,
  code: string,
  team = false,
): Promise<Discovery> {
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
    return await choices(app, user, token, signal, team);
  } catch {
    return { status: "failed", reason: "provider", incomplete: true };
  } finally {
    if (token) await revoke(token, app);
  }
}

export type Target = Pick<
  GitHubCandidate,
  "repositoryId" | "accountId" | "installationId" | "accountType" | "visibility"
> & { githubUserId: number; team?: boolean };
const scopedToken = tokenDetails.extend({
  // Keep the original JSON keys, including __proto__, until the exact scope check.
  permissions: z.unknown(),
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

const permissionBits = { pull_requests: 1, contents: 2, issues: 4, checks: 8, statuses: 16 };
type Grant = keyof typeof permissionBits;
export type Permission = "pull_requests" | "contents" | "issues" | "ci" | "activity";

// Activity needs both Contents and Pull requests. CI needs three grants.
function grants(permission: Permission): Grant[] {
  if (permission === "activity") return ["contents", "pull_requests"];
  return permission === "ci" ? ["contents", "checks", "statuses"] : [permission];
}

export function hasPermission(mask: number, permission: Permission) {
  return grants(permission).every((grant) => (mask & permissionBits[grant]) !== 0);
}

export class Expired extends Error {}
class MissingPermission extends Error {
  constructor(readonly mask: number) {
    super();
  }
}
class Recheck extends Error {}

type Stage =
  | Exclude<Endpoint, "discovery">
  | "signing"
  | "item"
  | "reviews"
  | "branch_details"
  | "ci_status"
  | "activity";
export class SavedOperation {
  constructor(readonly dataStage: "list" | "item" = "list") {}
  activity?: ActivityBudget;
  confirmationUsed = false;
  // The optional query or a token cleanup of this request set an installation pause.
  ownPause = false;
  pending?: ReturnType<SavedOperation["diagnostic"]>;
  private stage: Stage = "signing";
  private status?: number;

  async send(stage: Stage, send: typeof request, ...args: Parameters<typeof request>) {
    this.stage = stage;
    this.status = undefined;
    const response = await send(...args);
    this.status = response.status;
    return response;
  }

  diagnostic(error?: unknown) {
    // A successful installation lookup supplies the grants, even if a role
    // lookup completes the full check after a data denial.
    if (error === "permission_missing")
      return { stage: "installation", outcome: error, httpStatus: 200 } as const;
    const status = error instanceof ProviderLimit ? error.status : this.status;
    const httpStatus =
      status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599
        ? status
        : undefined;
    return { stage: this.stage, outcome: this.outcome(error, httpStatus), httpStatus };
  }

  failure(error?: unknown) {
    this.pending = this.diagnostic(error);
  }

  report() {
    if (!this.pending) return;
    try {
      getLogger({ bindRequest: false }).warn(
        {
          event: "github.saved_operation_failed",
          correlationId: randomUUID(),
          ...this.pending,
        },
        "GitHub saved operation failed",
      );
    } catch {
      // A diagnostic failure cannot change the response.
    }
  }
  private outcome(error: unknown, status?: number) {
    if (error instanceof Paused) return "local_pause";
    if (error instanceof ProviderLimit) return "provider_limit";
    if (error instanceof Denied) return "access_denied";
    if (error instanceof Expired) return "expired";
    if (error === "unavailable") return "unavailable";
    if (error === "check_race") return "check_race";
    if (status === undefined) return "request_error";
    return status === (this.stage === "token" ? 201 : 200)
      ? "invalid_response"
      : "unexpected_http_status";
  }
}

async function withRepository<T>(
  app: App,
  target: Target,
  permission: Permission | null,
  operation: SavedOperation,
  read: (source: VerifiedRepository, mask: number, visibility: Target["visibility"]) => Promise<T>,
  beforeData?: () => Promise<void>,
) {
  const key = `${app.appId}|${target.installationId}`;
  const budget = operation.activity;
  const limited = limitedRequest(key, undefined, budget);
  const send: typeof request = async (...args) => {
    if (args[3] !== "DELETE" && budget?.blocked(key)) throw new Paused();
    const response = await limited(...args);
    budget?.observe(key, response.headers);
    return response;
  };
  const data = limitedRequest(key, beforeData);
  const timeout = AbortSignal.timeout(6000);
  const signal = budget ? AbortSignal.any([budget.deadline, timeout]) : timeout;
  let token: string | undefined;
  try {
    const jwt = appToken(Number(app.appId), app.key);
    const path = `/app/installations/${target.installationId}`;
    const install = installationSchema.parse(
      await json(await operation.send("installation", send, path, jwt, signal), "installation"),
    );
    if (install.id !== target.installationId || install.app_id !== Number(app.appId))
      throw new Error("Unexpected installation identity");
    if (!permitted(install.permissions)) throw new Denied("access_denied");
    if (install.suspended_at !== null) throw new Denied("installation_suspended");
    if (install.account.id !== target.accountId || install.account.type !== target.accountType)
      throw new Denied("owner_changed");
    const mask = Object.entries(permissionBits).reduce(
      (bits, [key, bit]) => (install.permissions[key] === "read" ? bits | bit : bits),
      0,
    );
    const required = permission ? grants(permission) : [];
    if (required.some((grant) => !install.permissions[grant])) throw new MissingPermission(mask);
    const permissions = {
      metadata: "read",
      ...Object.fromEntries(required.map((grant) => [grant, "read"])),
    };
    // The activity budget gates the POST. Once sent, keep its response readable
    // until the operation timeout so the finally block can revoke the token.
    const mint = await operation.send(
      "token",
      send,
      path + "/access_tokens",
      jwt,
      timeout,
      "POST",
      {
        repository_ids: [target.repositoryId],
        permissions,
      },
    );
    const issued = mint.ok ? await readJson(mint) : await json(mint, "token");
    token = tokenCredential.parse(issued).token;
    if (mint.status !== 201) throw new Error("Unexpected token status");
    const details = scopedToken.parse(issued);
    if (details.repositories && details.repositories[0]?.id !== target.repositoryId)
      throw new Error("Unexpected token scope");
    if (Date.parse(details.expires_at) <= Date.now()) throw new Error("Expired token");
    if (
      !details.permissions ||
      typeof details.permissions !== "object" ||
      Object.keys(details.permissions).length !== Object.keys(permissions).length ||
      Object.entries(details.permissions).some(
        ([key, value]) => !Object.hasOwn(permissions, key) || value !== "read",
      )
    )
      throw new Error("Unexpected token permissions");
    const result = scoped.parse(
      await json(
        await operation.send("scope", send, "/installation/repositories?per_page=2", token, signal),
        "scope",
      ),
    );
    if (result.total_count !== result.repositories.length)
      throw new Error("Incomplete installation scope");
    const [repo] = result.repositories;
    if (!repo) throw new Denied("repository_removed");
    if (repo.id !== target.repositoryId || result.total_count !== 1)
      throw new Error("Unexpected repository scope");
    if (repo.owner.id !== target.accountId) throw new Denied("repository_transferred");
    if (repo.owner.type !== target.accountType) throw new Error("Unexpected owner type");
    if (repo.visibility !== target.visibility && (!target.team || permission))
      throw new Denied("visibility_changed", repo.visibility);

    return await read(
      {
        name: repo.full_name,
        repositoryId: repo.id,
        details:
          beforeData &&
          (async (stage, body, parse) => {
            // Keep the local gate outside the optional provider failure path.
            if (!budget && (await graphqlBudgetUsed(key))) return null;
            await beforeData();
            // This failure has its own diagnostic. It does not change the list operation.
            const query = new SavedOperation();
            let failure: unknown;
            try {
              const answer = await graphqlRequest(key, () =>
                query.send(
                  stage,
                  async (...args) => {
                    if (budget) await budget.requireCapacity(key);
                    signal.throwIfAborted();
                    const response = await request(...args);
                    budget?.observe(key, response.headers);
                    return response;
                  },
                  "/graphql",
                  token!,
                  signal,
                  "POST",
                  body,
                ),
              );
              const result = parse(answer);
              if (result) return result;
            } catch (error) {
              failure = error;
              if (error instanceof ProviderLimit && error.shared) operation.ownPause = true;
            }
            query.failure(failure);
            query.report();
            return null;
          }),
        get: (path) =>
          permission
            ? operation.send(operation.dataStage, data, path, token!, signal)
            : operation.send(
                path.startsWith("/user/") ? "user" : "collaborator",
                send,
                path,
                token!,
                signal,
              ),
      },
      mask,
      repo.visibility,
    );
  } finally {
    if (token && (await revoke(token, undefined, send))) operation.ownPause = true;
    await budget?.save(key);
  }
}

export async function verifyAccess(app: App, target: Target, operation = new SavedOperation()) {
  try {
    return await withRepository(
      app,
      target,
      null,
      operation,
      async ({ name, get }, listPermissions, visibility) => {
        const user = identity.parse(await json(await get(`/user/${target.githubUserId}`), "user"));
        if (user.id !== target.githubUserId) throw new Error("Unexpected user identity");
        const rolePath = `/repos/${name}/collaborators/${user.login}/permission`;
        const role = collaborator.parse(await json(await get(rolePath), "collaborator"));
        if (role.user.id !== user.id || !sufficientRole(!!target.team, visibility, role.permission))
          throw new Denied("role_lost", visibility !== target.visibility ? visibility : undefined);
        if (visibility !== target.visibility) throw new Denied("visibility_changed", visibility);
        return {
          status: "verified",
          name,
          listPermissions,
          url: `https://github.com/${name}`,
          githubLogin: user.login,
          repositoryRole: role.permission,
        } as const;
      },
    );
  } catch (error) {
    // This records the provider denial only. The caller decides whether to save the loss.
    operation.failure(error);
    if (error instanceof Denied)
      return {
        status: "lost",
        reason: error.reason,
        ...(error.visibility && { visibility: error.visibility }),
      } as const;
    return { status: "unavailable" } as const;
  }
}

// Only verifyAccess can establish a loss. A data endpoint cannot distinguish
// a missing item from lost access or a revoked installation token.
export async function readWithApp<T extends { status: string }>(
  app: App,
  target: Target,
  permission: Permission,
  operation: SavedOperation,
  beforeData: () => Promise<void>,
  read: (source: VerifiedRepository) => Promise<T>,
) {
  try {
    return await withRepository(
      app,
      target,
      permission,
      operation,
      async ({ get, ...repo }) =>
        read({
          ...repo,
          async get(path) {
            const response = await get(path);
            if ([401, 403, 404, 410].includes(response.status)) {
              await response.body?.cancel().catch(() => undefined);
              throw new Recheck();
            }
            return response;
          },
        }),
      beforeData,
    );
  } catch (error) {
    if (error instanceof ApiError || error instanceof Expired) throw error;
    if (error instanceof MissingPermission)
      return { status: "permission_missing", mask: error.mask } as const;
    if (error instanceof Denied || error instanceof Recheck)
      return {
        status: "recheck",
        itemDenied: error instanceof Recheck,
        diagnostic: operation.diagnostic(error),
      } as const;
    return { status: "temporary_failure", diagnostic: operation.diagnostic(error) } as const;
  }
}
