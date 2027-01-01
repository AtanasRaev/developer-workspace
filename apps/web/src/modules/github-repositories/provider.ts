import "server-only";
import { createHash, createPrivateKey, randomUUID, sign, type KeyObject } from "node:crypto";
import {
  GITHUB_BRANCH_MAX_PAGE,
  GITHUB_BRANCH_PAGE_SIZE,
  GITHUB_COMMIT_MAX_PAGE,
  GITHUB_COMMIT_PAGE_SIZE,
  GITHUB_ISSUE_MAX_PAGE,
  GITHUB_ISSUE_PAGE_SIZE,
  GITHUB_PULL_REQUEST_MAX_PAGE,
  GITHUB_PULL_REQUEST_PAGE_SIZE,
  GitHubAttachmentTarget,
  GitHubBranchName,
  GitHubCommitSha,
  GitHubRepositoryName,
  githubIssueUrl,
  githubPullRequestUrl,
  githubRepositoryUrl,
  type GitHubBranchPage,
  type GitHubCommitPage,
  type GitHubIssuePage,
  type GitHubPullRequestPage,
  type GitHubPullRequestQuery,
} from "@devws/contracts";
import { PullRequestLinkUrl } from "@devws/contracts/manual-link-values";
import { z } from "zod";
import { getLogger } from "@/lib/logger";
import { attachmentBranchPath } from "./attachment-branch";
import { commitItem, readBranches } from "./commits";
import {
  actor,
  issueFields,
  issueTitle,
  pullRequestsSchema,
  pullRequestItem,
  readReviews,
} from "./pull-requests";

const githubId = z.int().positive();
const accountType = z.enum(["User", "Organization"]);
const metadataPermission = { metadata: "read" } as const;
const pullRequestPermissions = { ...metadataPermission, pull_requests: "read" } as const;
const contentsPermissions = { ...metadataPermission, contents: "read" } as const;
const issuePermissions = { ...metadataPermission, issues: "read" } as const;
export const metadataRead = z.strictObject({ metadata: z.literal(metadataPermission.metadata) });
const pullRequestsRead = metadataRead.extend({
  pull_requests: z.literal(pullRequestPermissions.pull_requests),
});
const contentsRead = metadataRead.extend({ contents: z.literal(contentsPermissions.contents) });
const pullRequestsAndContentsRead = pullRequestsRead.extend({
  contents: contentsRead.shape.contents,
});
const issuesRead = metadataRead.extend({ issues: z.literal(issuePermissions.issues) });
const pullRequestsContentsAndIssuesRead = pullRequestsAndContentsRead.extend({
  issues: issuesRead.shape.issues,
});
const bindingSchema = z.strictObject({
  workspaceId: z.uuid(),
  appId: githubId,
  installationId: githubId,
  accountId: githubId,
  accountType,
  repositoryId: githubId,
});

type Binding = z.infer<typeof bindingSchema>;
type Pilot = { binding: Binding; fingerprint: string; privateKey: string };

export function getGitHubPilot(
  workspaceId: string,
  { diagnoseMissingKey = false } = {},
): Pilot | null {
  const raw = process.env.GITHUB_PILOT_BINDING;
  if (!raw || raw.length > 1024) return null;
  try {
    const binding = bindingSchema.parse(JSON.parse(raw));
    if (binding.workspaceId !== workspaceId) return null;
    const privateKey = process.env.GITHUB_PILOT_PRIVATE_KEY;
    if (!privateKey) {
      if (diagnoseMissingKey) {
        logVerificationFailure(randomUUID(), "pem_signing", "missing_input");
      }
      return null;
    }
    if (privateKey.length > 16384) return null;
    const fingerprint = createHash("sha256").update(JSON.stringify(binding)).digest("hex");
    return { binding, fingerprint, privateKey };
  } catch {
    return null;
  }
}

const permissions = z
  .record(z.string(), z.enum(["read", "write", "admin"]))
  .refine((p) => Object.keys(p).length > 0);
export const installationSchema = z.object({
  id: githubId,
  app_id: githubId,
  account: z.object({ id: githubId, type: accountType }),
  suspended_at: z.iso.datetime({ offset: true }).nullable(),
  repository_selection: z.enum(["all", "selected"]),
  permissions,
});
export const tokenCredential = z.object({
  token: z
    .string()
    .min(1)
    .max(4096)
    .refine((value) => !/[^A-Za-z0-9._-]/.test(value)),
});
export const tokenDetails = z.object({
  expires_at: z.iso.datetime(),
  permissions,
});
const repositoriesSchema = z.object({
  total_count: z.int().nonnegative(),
  repositories: z
    .array(
      z.object({
        id: githubId,
        owner: z.object({ id: githubId, type: accountType }),
        full_name: GitHubRepositoryName,
        html_url: z.string().max(159),
      }),
    )
    .max(2),
});
const branchesSchema = z.array(z.object({ name: GitHubBranchName })).max(GITHUB_BRANCH_PAGE_SIZE);
const commitsSchema = z
  .array(
    z.object({
      sha: GitHubCommitSha,
      commit: z.object({
        message: z.string(),
        committer: z.object({ date: z.iso.datetime() }),
      }),
      // GitHub gives null or an empty object without a linked account.
      author: actor.nullish().catch(null),
    }),
  )
  .max(GITHUB_COMMIT_PAGE_SIZE);
const issuesSchema = z
  .array(
    z.object({
      number: githubId,
      title: z.string().min(1),
      state: z.enum(["open", "closed"]),
      created_at: z.unknown().optional(),
      updated_at: z.unknown().optional(),
      user: z.unknown().optional(),
      pull_request: z.unknown().optional(),
      // Read these only for an issue, so a pull request row cannot hide the page.
      labels: z.unknown().optional(),
      assignees: z.unknown().optional(),
    }),
  )
  .max(GITHUB_ISSUE_PAGE_SIZE);
const emptyRepository = z.object({ message: z.literal("Git Repository is empty.") });

const API_ORIGIN = "https://api.github.com";
const MAX_RESPONSE_BYTES = 64 * 1024;
// A list response includes fields that are not displayed, such as the PR body.
const MAX_PULL_REQUEST_RESPONSE_BYTES = 2 * 1024 * 1024;
// GitHub includes full commit messages and signature data in this response.
const MAX_COMMIT_RESPONSE_BYTES = 2 * 1024 * 1024;
// The issues endpoint includes bodies and other fields that the panel does not display.
const MAX_ISSUE_RESPONSE_BYTES = 2 * 1024 * 1024;

type ProviderFailure = { status: "access_lost" } | { status: "temporary_failure" };
type Verification = { status: "verified"; name: string; url: string } | ProviderFailure;
type PullPage = { page: number; state: NonNullable<GitHubPullRequestQuery["state"]> };
// The final local access check supplies linked work after token cleanup.
type RemotePage<P extends { items: unknown[] }> = Omit<P, "items"> & {
  items: Omit<P["items"][number], "linkedWork">[];
};
type PullRequestListing =
  | ({ status: "listed" } & RemotePage<GitHubPullRequestPage>)
  | { status: "permission_missing" }
  | ProviderFailure;

type PullRequestSelection =
  | { status: "selected"; url: string; repositoryName: string }
  | { status: "permission_missing" | "unavailable" }
  | ProviderFailure;
type BranchListing =
  | ({ status: "listed" } & RemotePage<GitHubBranchPage>)
  | { status: "permission_missing" }
  | ProviderFailure;
type CommitListing =
  | ({ status: "listed" } & RemotePage<GitHubCommitPage>)
  | { status: "permission_missing" | "unavailable" }
  | ProviderFailure;
type IssueListing =
  | ({ status: "listed" } & RemotePage<GitHubIssuePage>)
  | { status: "permission_missing" }
  | ProviderFailure;
type IssueOperation = { issuePage: number };
type BranchOperation = { branchPage: number };
type CommitOperation = { commitPage: number; branch?: string };
type RepositoryOperation =
  | AttachmentOperation
  | PullPage
  | { number: number; allowClosed?: boolean }
  | BranchOperation
  | CommitOperation
  | IssueOperation;
const selectedPullRequestSchema = z.object({
  number: githubId,
  html_url: z.string().max(512),
  state: z.enum(["open", "closed"]),
  base: z.object({ repo: z.object({ id: githubId }) }),
});

type VerificationStage =
  | "pem_signing"
  | "installation_lookup"
  | "installation_validation"
  | "token_issuance"
  | "repository_lookup"
  | "repository_validation"
  | "pull_request_lookup"
  | "pull_request_validation"
  | "branch_lookup"
  | "branch_validation"
  | "commit_lookup"
  | "commit_validation"
  | "issue_lookup"
  | "issue_validation"
  | "token_cleanup";

type VerificationOutcome =
  | "missing_input"
  | "pem_parse_error"
  | "unsupported_key_type"
  | "signing_error"
  | "request_error"
  | "unexpected_http_status"
  | "invalid_response"
  | "scope_mismatch"
  | "expired_token"
  | "invalid_repository_url"
  | "cleanup_error";

function logVerificationFailure(
  correlationId: string,
  stage: VerificationStage,
  outcome: VerificationOutcome,
  status?: number,
) {
  const httpStatus =
    status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599
      ? status
      : undefined;
  try {
    getLogger({ bindRequest: false }).warn(
      { event: "github.pilot_verification_failure", correlationId, stage, outcome, httpStatus },
      "GitHub pilot verification stage failed",
    );
  } catch {
    // A diagnostic write must not change the verification result.
  }
}

export function appToken(appId: number, key: KeyObject) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: appId, iat: now - 60, exp: now + 120 };
  const encoded = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const payload = `${encoded({ alg: "RS256", typ: "JWT" })}.${encoded(claims)}`;
  return `${payload}.${sign("RSA-SHA256", Buffer.from(payload), key).toString("base64url")}`;
}

export function request(
  path: string,
  token: string,
  signal: AbortSignal,
  method = "GET",
  body?: object,
) {
  return fetch(`${API_ORIGIN}${path}`, {
    method,
    signal,
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2026-03-10",
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
}

export async function readJson(
  response: Response,
  maxBytes = MAX_RESPONSE_BYTES,
): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing GitHub response");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) throw new Error("GitHub response exceeds limit");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

// One configured binding per process. Keep only the deadline and binding fingerprint.
let attachmentBackoff: { binding: string; until: number } | undefined;

export function retryAfterDeadline(value: string | null, now: number): number {
  if (!value) return 0;
  if (/^\d+$/.test(value)) {
    const until = now + Number(value) * 1000;
    return Number.isSafeInteger(until) ? until : 0;
  }

  // Convert the two obsolete HTTP-date formats to IMF-fixdate (RFC 9110, section 5.6.7).
  let date = value;
  const rfc850 =
    /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-([A-Z][a-z]{2})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/.exec(
      value,
    );
  const asctime = /^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) ( \d|\d{2}) (\d{2}:\d{2}:\d{2}) (\d{4})$/.exec(
    value,
  );
  if (rfc850) {
    const [, weekday, day, month, shortYear, time] = rfc850;
    // A two-digit year cannot indicate a date more than 50 years in the future.
    const limit = new Date(now);
    limit.setUTCFullYear(limit.getUTCFullYear() + 50);
    const century = Math.floor((limit.getUTCFullYear() - Number(shortYear)) / 100);
    const fullYear = century * 100 + Number(shortYear);
    date = `${weekday!.slice(0, 3)}, ${day} ${month} ${fullYear} ${time} GMT`;
    if (Date.parse(date) > limit.getTime()) return 0;
  } else if (asctime) {
    const [, weekday, month, day, time, year] = asctime;
    date = `${weekday}, ${day!.replace(" ", "0")} ${month} ${year} ${time} GMT`;
  }
  // Date.parse also accepts non-HTTP dates and normalizes some invalid calendar dates.
  const until = Date.parse(date);
  return until > now && new Date(until).toUTCString() === date ? until : 0;
}

function rememberBackoff(response: Response, binding: string) {
  const { headers, status } = response;
  if (status !== 429 && status !== 403 && status !== 503) return;
  const now = Date.now();
  const retryAfter = retryAfterDeadline(headers.get("retry-after"), now);
  const reset =
    headers.get("x-ratelimit-remaining") === "0"
      ? Number(headers.get("x-ratelimit-reset")) * 1000
      : 0;
  const until = Math.max(retryAfter, Number.isSafeInteger(reset) ? reset : 0);
  if (until <= now && status !== 429) return;
  const previous = attachmentBackoff?.binding === binding ? attachmentBackoff.until : 0;
  attachmentBackoff = { binding, until: Math.max(previous, until > now ? until : now + 60_000) };
}

async function unavailable(
  response: Response,
  attachmentBinding?: string,
): Promise<ProviderFailure> {
  if (attachmentBinding) rememberBackoff(response, attachmentBinding);
  await response.body?.cancel().catch(() => undefined);
  // A rate limit, invalid credential or ambiguous validation error does not prove access loss.
  return { status: response.status === 404 ? "access_lost" : "temporary_failure" };
}

function pullRequestQuery(page: number, state: PullPage["state"]) {
  return {
    state,
    sort: "created",
    direction: "desc",
    per_page: String(GITHUB_PULL_REQUEST_PAGE_SIZE),
    page: String(page),
  };
}

function hasNextPage(
  header: string | null,
  repositoryName: string,
  repositoryId: number,
  resource: "pulls" | "branches" | "commits" | "issues",
  expected: Record<string, string>,
): boolean {
  if (!header || header.length > 8192) return false;
  // A branch name in the address can contain a comma.
  return header.split(/,(?=\s*<)/).some((entry) => {
    const target = /^\s*<([^>]+)>\s*;\s*rel="next"\s*$/.exec(entry)?.[1];
    const url = target ? URL.parse(target) : null;
    if (!url || url.origin !== API_ORIGIN || url.username || url.password || url.hash) return false;
    if (
      url.pathname !== `/repos/${repositoryName}/${resource}` &&
      url.pathname !== `/repositories/${repositoryId}/${resource}`
    ) {
      return false;
    }
    return (
      url.searchParams.get("page") === expected.page &&
      (resource !== "pulls" || (url.searchParams.get("state") ?? "open") === expected.state) &&
      (expected.sha === undefined || url.searchParams.get("sha") === expected.sha) &&
      [...url.searchParams.keys()].every(
        (key) =>
          Object.hasOwn(expected, key) &&
          url.searchParams.getAll(key).length === 1 &&
          url.searchParams.get(key) === expected[key],
      )
    );
  });
}

function branchQuery(page: number) {
  return { per_page: String(GITHUB_BRANCH_PAGE_SIZE), page: String(page) };
}

function commitQuery(page: number, branch?: string) {
  // Omit sha to use the verified repository's current default history.
  return {
    ...(branch !== undefined && { sha: branch }),
    per_page: String(GITHUB_COMMIT_PAGE_SIZE),
    page: String(page),
  };
}

function issueQuery(page: number) {
  return {
    state: "all",
    sort: "created",
    direction: "desc",
    per_page: String(GITHUB_ISSUE_PAGE_SIZE),
    page: String(page),
  };
}

export function listGitHubIssues(pilot: Reader, page: number): Promise<IssueListing> {
  if (!Number.isInteger(page) || page < 1 || page > GITHUB_ISSUE_MAX_PAGE) {
    return Promise.resolve({ status: "temporary_failure" });
  }
  return withVerifiedRepository(pilot, { issuePage: page });
}

export function listGitHubCommits(
  pilot: Reader,
  page: number,
  branch?: string,
): Promise<CommitListing> {
  if (!Number.isInteger(page) || page < 1 || page > GITHUB_COMMIT_MAX_PAGE) {
    return Promise.resolve({ status: "temporary_failure" });
  }
  return withVerifiedRepository(pilot, { commitPage: page, branch });
}

export function listGitHubBranches(pilot: Reader, page: number): Promise<BranchListing> {
  if (!Number.isInteger(page) || page < 1 || page > GITHUB_BRANCH_MAX_PAGE) {
    return Promise.resolve({ status: "temporary_failure" });
  }
  return withVerifiedRepository(pilot, { branchPage: page });
}

export function verifyGitHubRepository(pilot: Pilot): Promise<Verification> {
  return withVerifiedRepository(pilot);
}

export function listGitHubPullRequests(
  pilot: Reader,
  page: number,
  state: PullPage["state"] = "open",
): Promise<PullRequestListing> {
  if (!Number.isInteger(page) || page < 1 || page > GITHUB_PULL_REQUEST_MAX_PAGE) {
    return Promise.resolve({ status: "temporary_failure" });
  }
  return withVerifiedRepository(pilot, { page, state });
}

export function verifyGitHubPullRequest(
  pilot: Reader,
  number: number,
  allowClosed = false,
): Promise<PullRequestSelection> {
  return withVerifiedRepository(pilot, { number, allowClosed });
}

type AttachmentOperation = { attachment: GitHubAttachmentTarget };
type AttachmentVerification =
  | {
      status: "verified";
      repositoryName: string;
      target:
        | { kind: "ISSUE"; number: number; nodeId: string }
        | { kind: "BRANCH"; name: string; initialTipSha: string }
        | { kind: "COMMIT"; sha: string };
    }
  | { status: "permission_missing" | "unavailable" }
  | ProviderFailure;

export function verifyGitHubAttachment(
  pilot: Reader,
  target: GitHubAttachmentTarget,
): Promise<AttachmentVerification> {
  if (
    "fingerprint" in pilot &&
    attachmentBackoff?.binding === pilot.fingerprint &&
    attachmentBackoff.until > Date.now()
  )
    return Promise.resolve({ status: "temporary_failure" });
  const attachment = GitHubAttachmentTarget.parse(target);
  return withVerifiedRepository(pilot, { attachment });
}

const selectedIssue = z.object({
  number: githubId,
  node_id: z
    .string()
    .min(1)
    .refine((id) => !id.includes("\0") && !/\p{Cs}/u.test(id)),
  state: z.enum(["open", "closed"]),
  repository_url: z.string(),
  repository: z.object({ id: githubId }).optional(),
  html_url: z.string().optional(),
});
const selectedRef = z.object({
  ref: z.string(),
  object: z.object({ type: z.string(), sha: GitHubCommitSha }),
});
const selectedCommit = z.object({ sha: GitHubCommitSha });

async function lookupAttachment(
  target: GitHubAttachmentTarget,
  repositoryName: string,
  { repositoryId, get }: VerifiedRepository,
  attachmentBinding?: string,
): Promise<AttachmentVerification> {
  const base = `/repos/${repositoryName}`;
  const path =
    target.kind === "ISSUE"
      ? `issues/${target.number}`
      : target.kind === "BRANCH"
        ? `git/ref/heads/${attachmentBranchPath(target.name)}`
        : `git/commits/${target.sha}`;
  const response = await get(`${base}/${path}`);
  if (response.status !== 200) {
    if (attachmentBinding) rememberBackoff(response, attachmentBinding);
    await response.body?.cancel().catch(() => undefined);
    return {
      status:
        response.status === 404 || response.status === 410 ? "unavailable" : "temporary_failure",
    };
  }

  switch (target.kind) {
    case "ISSUE": {
      const body = await readJson(response, MAX_ISSUE_RESPONSE_BYTES);
      if (body && typeof body === "object" && Object.hasOwn(body, "pull_request"))
        return { status: "unavailable" };
      const issue = selectedIssue.parse(body);
      if (
        issue.number !== target.number ||
        issue.repository_url !== API_ORIGIN + base ||
        (issue.repository && issue.repository.id !== repositoryId) ||
        (issue.html_url !== undefined &&
          issue.html_url !== githubIssueUrl(repositoryName, target.number))
      )
        return { status: "temporary_failure" };
      return { status: "verified", repositoryName, target: { ...target, nodeId: issue.node_id } };
    }
    case "BRANCH": {
      const ref = selectedRef.parse(await readJson(response));
      if (ref.ref !== `refs/heads/${target.name}` || ref.object.type !== "commit")
        return { status: "unavailable" };
      return {
        status: "verified",
        repositoryName,
        target: { ...target, initialTipSha: ref.object.sha },
      };
    }
    case "COMMIT": {
      const commit = selectedCommit.parse(await readJson(response, MAX_COMMIT_RESPONSE_BYTES));
      if (commit.sha !== target.sha) return { status: "temporary_failure" };
      return { status: "verified", repositoryName, target };
    }
  }
}

export type VerifiedRepository = {
  repositoryId: number;
  name: string;
  get: (path: string) => Promise<Response>;
  // One optional GraphQL query. It returns null on a failure or an invalid answer.
  details?: <T>(
    stage: "reviews" | "branch_details" | "ci_status" | "activity",
    body: object,
    parse: (value: unknown) => T | null,
  ) => Promise<T | null>;
};
type Reader = Pilot | VerifiedRepository;

function withVerifiedRepository(
  pilot: Reader,
  operation: AttachmentOperation,
): Promise<AttachmentVerification>;
function withVerifiedRepository(pilot: Reader): Promise<Verification>;
function withVerifiedRepository(pilot: Reader, operation: PullPage): Promise<PullRequestListing>;
function withVerifiedRepository(
  pilot: Reader,
  operation: { number: number; allowClosed?: boolean },
): Promise<PullRequestSelection>;
function withVerifiedRepository(pilot: Reader, operation: BranchOperation): Promise<BranchListing>;
function withVerifiedRepository(pilot: Reader, operation: CommitOperation): Promise<CommitListing>;
function withVerifiedRepository(pilot: Reader, operation: IssueOperation): Promise<IssueListing>;
async function withVerifiedRepository(
  pilot: Reader,
  operation?: RepositoryOperation,
): Promise<
  | Verification
  | AttachmentVerification
  | PullRequestListing
  | PullRequestSelection
  | BranchListing
  | CommitListing
  | IssueListing
> {
  if ("get" in pilot) {
    if (!operation) throw new Error("Missing operation");
    return readRepository(pilot, operation);
  }
  const { binding } = pilot;
  const attachmentBinding = operation && "attachment" in operation ? pilot.fingerprint : undefined;
  const signal = AbortSignal.timeout(6000);
  const installationPath = `/app/installations/${binding.installationId}`;
  const correlationId = randomUUID();
  let stage: VerificationStage = "pem_signing";
  let signingFailure: "pem_parse_error" | "signing_error" = "pem_parse_error";
  let httpStatus: number | undefined;
  let token: string | undefined;
  const logFailure = (outcome: VerificationOutcome) =>
    logVerificationFailure(correlationId, stage, outcome, httpStatus);

  try {
    const key = createPrivateKey(pilot.privateKey);
    signingFailure = "signing_error";
    if (key.asymmetricKeyType !== "rsa") {
      logFailure("unsupported_key_type");
      return { status: "temporary_failure" };
    }
    const jwt = appToken(binding.appId, key);
    stage = "installation_lookup";
    const installResponse = await request(installationPath, jwt, signal);
    httpStatus = installResponse.status;
    if (httpStatus !== 200) {
      logFailure("unexpected_http_status");
      return await unavailable(installResponse, attachmentBinding);
    }

    stage = "installation_validation";
    const installation = installationSchema.parse(await readJson(installResponse));
    const hasIssuesRead = pullRequestsContentsAndIssuesRead.safeParse(
      installation.permissions,
    ).success;
    const hasContentsRead =
      hasIssuesRead || pullRequestsAndContentsRead.safeParse(installation.permissions).success;
    const hasPullRequestsRead =
      hasContentsRead || pullRequestsRead.safeParse(installation.permissions).success;
    if (installation.id !== binding.installationId || installation.app_id !== binding.appId)
      throw new Error("Unexpected installation identity");
    if (
      installation.account.id !== binding.accountId ||
      installation.account.type !== binding.accountType ||
      installation.suspended_at !== null ||
      installation.repository_selection !== "selected" ||
      (!hasPullRequestsRead && !metadataRead.safeParse(installation.permissions).success)
    ) {
      logFailure("scope_mismatch");
      return { status: "access_lost" };
    }
    const kind = operation && "attachment" in operation ? operation.attachment.kind : undefined;
    const needsContents =
      kind === "BRANCH" ||
      kind === "COMMIT" ||
      (operation && ("branchPage" in operation || "commitPage" in operation));
    const needsIssues = kind === "ISSUE" || (operation && "issuePage" in operation);
    if (
      operation &&
      !(needsIssues ? hasIssuesRead : needsContents ? hasContentsRead : hasPullRequestsRead)
    ) {
      return { status: "permission_missing" };
    }

    stage = "token_issuance";
    httpStatus = undefined;
    const tokenScope = needsIssues
      ? { schema: issuesRead, permissions: issuePermissions }
      : needsContents
        ? { schema: contentsRead, permissions: contentsPermissions }
        : operation
          ? { schema: pullRequestsRead, permissions: pullRequestPermissions }
          : { schema: metadataRead, permissions: metadataPermission };
    const tokenResponse = await request(`${installationPath}/access_tokens`, jwt, signal, "POST", {
      repository_ids: [binding.repositoryId],
      permissions: tokenScope.permissions,
    });
    httpStatus = tokenResponse.status;
    if (httpStatus !== 201) {
      logFailure("unexpected_http_status");
      return await unavailable(tokenResponse, attachmentBinding);
    }
    const tokenBody = await readJson(tokenResponse);
    token = tokenCredential.parse(tokenBody).token;
    const issued = tokenDetails.parse(tokenBody);
    if (!tokenScope.schema.safeParse(issued.permissions).success) {
      logFailure("scope_mismatch");
      return { status: "access_lost" };
    }
    if (Date.parse(issued.expires_at) <= Date.now()) {
      logFailure("expired_token");
      return { status: "temporary_failure" };
    }

    stage = "repository_lookup";
    httpStatus = undefined;
    const repositoryResponse = await request(
      "/installation/repositories?per_page=2",
      token,
      signal,
    );
    httpStatus = repositoryResponse.status;
    if (httpStatus !== 200) {
      logFailure("unexpected_http_status");
      return await unavailable(repositoryResponse, attachmentBinding);
    }

    stage = "repository_validation";
    const { total_count, repositories } = repositoriesSchema.parse(
      await readJson(repositoryResponse),
    );
    const [repository] = repositories;
    if (
      total_count !== 1 ||
      repositories.length !== 1 ||
      !repository ||
      repository.id !== binding.repositoryId ||
      repository.owner.id !== binding.accountId ||
      repository.owner.type !== binding.accountType
    ) {
      logFailure("scope_mismatch");
      return { status: "access_lost" };
    }
    const url = githubRepositoryUrl(repository.full_name, repository.html_url);
    if (!url) {
      logFailure("invalid_repository_url");
      return { status: "temporary_failure" };
    }
    if (operation === undefined) return { status: "verified", name: repository.full_name, url };

    return await readRepository(
      {
        repositoryId: binding.repositoryId,
        name: repository.full_name,
        get: (path) => request(path, token!, signal),
      },
      operation,
      correlationId,
      attachmentBinding,
    );
  } catch {
    // Exceptions can contain credentials. Record only the stage and a fixed outcome.
    if (stage === "pem_signing") logFailure(signingFailure);
    else logFailure(httpStatus === undefined ? "request_error" : "invalid_response");
    return { status: "temporary_failure" };
  } finally {
    if (token) {
      stage = "token_cleanup";
      httpStatus = undefined;
      try {
        const response = await request(
          "/installation/token",
          token,
          AbortSignal.timeout(1000),
          "DELETE",
        );
        httpStatus = response.status;
        if (attachmentBinding) rememberBackoff(response, attachmentBinding);
        await response.body?.cancel();
        if (httpStatus !== 204) logFailure("unexpected_http_status");
      } catch {
        // GitHub also expires the token. Never return or log it.
        logFailure("cleanup_error");
      }
    }
  }
}

async function readRepository(
  source: VerifiedRepository,
  operation: RepositoryOperation,
  correlationId?: string,
  attachmentBinding?: string,
): Promise<
  | AttachmentVerification
  | PullRequestListing
  | PullRequestSelection
  | BranchListing
  | CommitListing
  | IssueListing
> {
  const { repositoryId, name, get } = source;
  const kind = "attachment" in operation ? operation.attachment.kind : undefined;
  let stage: VerificationStage = "repository_validation";
  let httpStatus: number | undefined;
  const logFailure = (outcome: VerificationOutcome) => {
    if (correlationId) logVerificationFailure(correlationId, stage, outcome, httpStatus);
  };
  try {
    if ("attachment" in operation) {
      stage =
        kind === "ISSUE" ? "issue_lookup" : kind === "BRANCH" ? "branch_lookup" : "commit_lookup";
      httpStatus = undefined;
      // Await before cleanup so the token stays valid through the bounded read.
      return await lookupAttachment(operation.attachment, name, source, attachmentBinding);
    }

    if ("issuePage" in operation) {
      const { issuePage: page } = operation;
      stage = "issue_lookup";
      httpStatus = undefined;
      const query = new URLSearchParams(issueQuery(page));
      const response = await get(`/repos/${name}/issues?${query}`);
      httpStatus = response.status;
      if (httpStatus !== 200) {
        logFailure("unexpected_http_status");
        await response.body?.cancel().catch(() => undefined);
        return { status: "temporary_failure" };
      }

      stage = "issue_validation";
      const entries = issuesSchema.parse(await readJson(response, MAX_ISSUE_RESPONSE_BYTES));
      if (new Set(entries.map(({ number }) => number)).size !== entries.length) {
        logFailure("invalid_response");
        return { status: "temporary_failure" };
      }
      const issues = entries.filter((entry) => !Object.hasOwn(entry, "pull_request"));
      const items = issues.map((row) => ({
        number: row.number,
        title: issueTitle(row.title),
        state: row.state,
        url: githubIssueUrl(name, row.number)!,
        ...issueFields(row),
      }));
      const more = hasNextPage(
        response.headers.get("link"),
        name,
        repositoryId,
        "issues",
        issueQuery(page + 1),
      );
      return {
        status: "listed",
        items,
        filteredPullRequests: entries.length - items.length,
        hasNext: more && page < GITHUB_ISSUE_MAX_PAGE,
        limitReached: more && page === GITHUB_ISSUE_MAX_PAGE,
      };
    }

    if ("commitPage" in operation) {
      const { commitPage: page, branch } = operation;
      stage = "commit_lookup";
      httpStatus = undefined;
      const query = new URLSearchParams(commitQuery(page, branch));
      const response = await get(`/repos/${name}/commits?${query}`);
      httpStatus = response.status;
      if (httpStatus === 409 && emptyRepository.safeParse(await readJson(response)).success) {
        return { status: "listed", items: [], hasNext: false, limitReached: false };
      }
      if (httpStatus !== 200) {
        logFailure("unexpected_http_status");
        if (!response.bodyUsed) await response.body?.cancel().catch(() => undefined);
        const missing = httpStatus === 404 || httpStatus === 410;
        return { status: branch !== undefined && missing ? "unavailable" : "temporary_failure" };
      }

      stage = "commit_validation";
      const commits = commitsSchema.parse(await readJson(response, MAX_COMMIT_RESPONSE_BYTES));
      if (new Set(commits.map(({ sha }) => sha)).size !== commits.length) {
        logFailure("invalid_response");
        return { status: "temporary_failure" };
      }
      const items = commits.map(({ sha, commit, author }) =>
        commitItem(name, sha, commit.message, commit.committer.date, author),
      );
      const more = hasNextPage(
        response.headers.get("link"),
        name,
        repositoryId,
        "commits",
        commitQuery(page + 1, branch),
      );
      return {
        status: "listed",
        items,
        hasNext: more && page < GITHUB_COMMIT_MAX_PAGE,
        limitReached: more && page === GITHUB_COMMIT_MAX_PAGE,
      };
    }

    if ("branchPage" in operation) {
      const page = operation.branchPage;
      stage = "branch_lookup";
      httpStatus = undefined;
      const query = new URLSearchParams(branchQuery(page));
      const response = await get(`/repos/${name}/branches?${query}`);
      httpStatus = response.status;
      if (httpStatus !== 200) {
        logFailure("unexpected_http_status");
        await response.body?.cancel().catch(() => undefined);
        return { status: "temporary_failure" };
      }

      stage = "branch_validation";
      const names = branchesSchema.parse(await readJson(response)).map(({ name }) => name);
      if (new Set(names).size !== names.length) {
        logFailure("invalid_response");
        return { status: "temporary_failure" };
      }
      const more = hasNextPage(
        response.headers.get("link"),
        name,
        repositoryId,
        "branches",
        branchQuery(page + 1),
      );
      const details = source.details
        ? names.length
          ? await readBranches(source.details, name, repositoryId, names)
          : []
        : null;
      const unknown = { isDefault: null, lastCommit: null, comparison: null };
      return {
        status: "listed",
        names,
        items: details ?? names.map((name) => ({ name, ...unknown })),
        details: details ? "available" : "unavailable",
        hasNext: more && page < GITHUB_BRANCH_MAX_PAGE,
        limitReached: more && page === GITHUB_BRANCH_MAX_PAGE,
      };
    }

    stage = "pull_request_lookup";
    httpStatus = undefined;
    if ("number" in operation) {
      const expected = githubPullRequestUrl(name, operation.number);
      const canonical = PullRequestLinkUrl.safeParse(expected);
      if (!canonical.success) {
        logFailure("invalid_response");
        return { status: "temporary_failure" };
      }

      const response = await get(`/repos/${name}/pulls/${operation.number}`);
      httpStatus = response.status;
      if (httpStatus !== 200) {
        logFailure("unexpected_http_status");
        await response.body?.cancel().catch(() => undefined);
        return { status: httpStatus === 404 ? "unavailable" : "temporary_failure" };
      }
      stage = "pull_request_validation";
      const pr = selectedPullRequestSchema.parse(
        await readJson(response, MAX_PULL_REQUEST_RESPONSE_BYTES),
      );
      if (
        pr.number !== operation.number ||
        pr.base.repo.id !== repositoryId ||
        pr.html_url !== expected
      ) {
        logFailure("scope_mismatch");
        return { status: "temporary_failure" };
      }
      return pr.state === "open" || operation.allowClosed
        ? { status: "selected", url: canonical.data, repositoryName: name }
        : { status: "unavailable" };
    }
    const { page, state } = operation;
    const query = new URLSearchParams(pullRequestQuery(page, state));
    const response = await get(`/repos/${name}/pulls?${query}`);
    httpStatus = response.status;
    if (httpStatus !== 200) {
      logFailure("unexpected_http_status");
      await response.body?.cancel().catch(() => undefined);
      // The listing endpoint alone cannot distinguish scope changes from provider failures.
      return { status: "temporary_failure" };
    }

    stage = "pull_request_validation";
    const pullRequests = pullRequestsSchema.parse(
      await readJson(response, MAX_PULL_REQUEST_RESPONSE_BYTES),
    );
    const links: string[] = [];
    const numbers = new Set<number>();
    for (const pull of pullRequests) {
      const { number, base } = pull;
      const link = githubPullRequestUrl(name, number);
      if (
        (state !== "all" && pull.state !== state) ||
        base.repo.id !== repositoryId ||
        numbers.has(number) ||
        !link
      ) {
        logFailure("scope_mismatch");
        return { status: "temporary_failure" };
      }
      numbers.add(number);
      links.push(link);
    }
    const reviews = source.details
      ? numbers.size
        ? await readReviews(source.details, name, repositoryId, [...numbers])
        : []
      : null;
    const more = hasNextPage(
      response.headers.get("link"),
      name,
      repositoryId,
      "pulls",
      pullRequestQuery(page + 1, state),
    );
    return {
      status: "listed",
      items: pullRequests.map((row, i) => pullRequestItem(row, links[i]!, reviews?.[i])),
      reviews: reviews ? "available" : "unavailable",
      hasNext: more && page < GITHUB_PULL_REQUEST_MAX_PAGE,
      limitReached: more && page === GITHUB_PULL_REQUEST_MAX_PAGE,
    };
  } catch (error) {
    if (!correlationId) throw error;
    logFailure(httpStatus === undefined ? "request_error" : "invalid_response");
    return { status: "temporary_failure" };
  }
}
