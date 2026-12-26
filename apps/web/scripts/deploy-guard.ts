/**
 * Development uses main (all, tip). Production uses release/v1.0 (production-all,
 * production-tip). Both check the ref and current tip before each critical step.
 * The full check requires successful push CI with Verify for the exact commit.
 * Production also requires the reviewed PR tree. See docs/deployment.md.
 * Node.js runs this file before dependency installation. Print only fixed messages and SHAs.
 */

const RELEASE = "release/v1.0";
type Branch = "main" | typeof RELEASE;
export const CI_WORKFLOW_PATH = ".github/workflows/ci.yml";
export const CI_JOB_NAME = "Verify";
/** Runs per page of the CI run list (the GitHub maximum). */
export const RUN_PAGE_SIZE = 100;
/** GitHub returns at most 1,000 runs for a filtered run list, so 10 pages of 100. */
export const MAX_RUN_PAGES = 10;

const SHA = /^[0-9a-f]{40}$/;

/** The fields of a workflow run that the guard reads (GitHub REST API). */
export type WorkflowRun = {
  id: number;
  path?: string;
  event?: string;
  head_branch?: string | null;
  head_sha?: string;
  status?: string | null;
  conclusion?: string | null;
};

/** The fields of a workflow job that the guard reads. */
export type WorkflowJob = { name?: string; status?: string | null; conclusion?: string | null };

/** A refusal. The deployment must stop. */
export class GuardError extends Error {
  override name = "GuardError";
}

/** An error with a fixed message (exit code 2). Only these messages are printed. */
export class StopError extends Error {
  override name = "StopError";
}

/** Fixed messages for HTTP statuses of the GitHub API. Other statuses use a fixed fallback. */
const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  401: "GitHub API request failed (status 401).",
  403: "GitHub API request failed (status 403).",
  404: "GitHub API request failed (status 404).",
  422: "GitHub API request failed (status 422).",
  429: "GitHub API request failed (status 429).",
  500: "GitHub API request failed (status 500).",
  502: "GitHub API request failed (status 502).",
  503: "GitHub API request failed (status 503).",
  504: "GitHub API request failed (status 504).",
};

/** The fixed message for an unsuccessful HTTP status. */
export function statusMessage(status: number): string {
  return STATUS_MESSAGES[status] ?? "GitHub API request failed (other status).";
}

/** (a) The run must be on the target branch. A tag or another branch is refused. */
export function checkRef(
  ref: string | undefined,
  refType: string | undefined,
  branch: Branch = "main",
): void {
  if (refType !== "branch" || ref !== `refs/heads/${branch}`) {
    // Fixed text only: the ref name comes from the dispatcher and is not printed.
    throw new GuardError(
      `The deploy workflow runs only on the branch ${branch}. This run is on another branch or a tag.`,
    );
  }
}

/** (b) The commit must be the current tip of the target branch. */
export function checkTip(sha: string, tip: string | undefined, branch: Branch = "main"): void {
  if (!SHA.test(sha)) throw new GuardError("The commit SHA to deploy is not valid.");
  if (tip !== sha) {
    // Only a validated SHA is printed.
    const shown = tip !== undefined && SHA.test(tip) ? tip : "unknown";
    throw new GuardError(
      `${sha} is not the tip of ${branch} (the tip is ${shown}). Run the workflow again on ${branch}.`,
    );
  }
}

/** True when the run is a completed, successful CI run of a push to the target branch for this commit. */
export function isSuccessfulCiPush(
  run: WorkflowRun,
  sha: string,
  branch: Branch = "main",
): boolean {
  const path = run.path ?? "";
  return (
    (path === CI_WORKFLOW_PATH || path.startsWith(`${CI_WORKFLOW_PATH}@`)) &&
    run.event === "push" &&
    run.head_branch === branch &&
    run.head_sha === sha &&
    run.status === "completed" &&
    run.conclusion === "success"
  );
}

/** True when the job list has a successful job `Verify`. */
export function hasSuccessfulVerifyJob(jobs: readonly WorkflowJob[]): boolean {
  return jobs.some(
    (job) => job.name === CI_JOB_NAME && job.status === "completed" && job.conclusion === "success",
  );
}

/**
 * (c) Returns the ID of a successful CI run for the commit. `jobsOf` reads the jobs of a run.
 * Each run must pass `isSuccessfulCiPush` (the API filter is not trusted alone). `runs` can be
 * an async iterable: the guard stops reading at the first qualifying run.
 */
export async function findSuccessfulCiRun(
  sha: string,
  runs: Iterable<WorkflowRun> | AsyncIterable<WorkflowRun>,
  jobsOf: (runId: number) => Promise<readonly WorkflowJob[]>,
  branch: Branch = "main",
): Promise<number> {
  for await (const run of runs) {
    if (!isSuccessfulCiPush(run, sha, branch)) continue;
    if (hasSuccessfulVerifyJob(await jobsOf(run.id))) return run.id;
  }
  throw new GuardError(
    `No successful CI run (job ${CI_JOB_NAME}) exists for ${sha} on a push to ${branch}. Wait for CI, or push again.`,
  );
}

export type Fetch = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}>;

/** RFC 7230 `tchar`: the characters of a token. */
const TCHAR = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]$/;
/** RFC 7230 `qdtext` and the escaped character of a `quoted-pair` (HTAB, SP, VCHAR, obs-text). */
const QDTEXT = /^[\t !#-[\]-~\x80-\xff]$/;
const QUOTED_PAIR = /^[\t \x21-\x7e\x80-\xff]$/;
/** RFC 3986 URI-reference characters: unreserved, reserved and `%` + two hexadecimal digits. */
const URI_REFERENCE = /^(?:[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=]|%[0-9A-Fa-f]{2})+$/;
/** RFC 8288 section 3.3: a registered relation type (compared without regard to case). */
const REG_REL_TYPE = /^[a-z][a-z0-9.-]*$/;
/** RFC 3986 scheme, for an extension relation type (an absolute URI). */
const URI_SCHEME = /^[a-z][a-z0-9+.-]*:/;

/** True when the text is a URI reference that RFC 3986 characters allow and WHATWG URL parses. */
function isUriReference(text: string, absolute: boolean): boolean {
  if (!URI_REFERENCE.test(text)) return false;
  if (absolute && !URI_SCHEME.test(text.toLowerCase())) return false;
  try {
    new URL(text, "https://base.invalid/");
    return true;
  } catch {
    return false;
  }
}

/** RFC 8288 section 3.3: each relation type is a registered name or an absolute URI. */
function relationTypes(value: string): string[] | undefined {
  const types = value.split(/[ \t]+/).filter((type) => type !== "");
  if (types.length === 0) return undefined;
  for (const type of types) {
    if (!REG_REL_TYPE.test(type.toLowerCase()) && !isUriReference(type, true)) return undefined;
  }
  return types.map((type) => type.toLowerCase());
}

/**
 * True when a `Link` response header has a link with the relation `next` for the requested
 * resource (GitHub REST API pagination). The parser reads the field with the RFC 8288 syntax
 * (section 3 and Appendix B) and applies these checks:
 * - each link is `<URI-Reference>` followed by parameters; the target is not empty, uses only
 *   RFC 3986 URI-reference characters, each `%` is followed by two hexadecimal digits, and
 *   WHATWG URL parses it (the full RFC 3986 grammar is not enforced: for example a second `#`
 *   passes; an extension relation type gets the same checks plus a scheme);
 * - a parameter is `; token [= token / quoted-string]` (RFC 7230 tokens); after `=` the value
 *   is a non-empty token or a quoted string (an empty quoted string `""` is allowed); quoted
 *   strings allow `qdtext` and backslash escapes;
 * - whitespace is HTTP whitespace (space and horizontal tab) only, also between relation types;
 * - each link needs a `rel` parameter; only the first `rel` of a link is checked and used (a
 *   later `rel` gets only the parameter syntax check); its value holds at least one relation
 *   type, and each type matches the registered name syntax (RFC 8288 section 3.3) or passes the
 *   target checks above and has a scheme; types are compared without regard to case;
 * - a link with an `anchor` parameter describes another resource and is ignored.
 * If any link of the field fails one of these checks, also after a valid `next` link, the result
 * is `false` (no further page: the guard fails closed). Only the
 * presence is used: the guard builds each page URL itself from the configured API base.
 */
export function hasNextPage(link: string | null): boolean {
  if (!link) return false;
  let i = 0;
  const skipSpace = () => {
    while (link[i] === " " || link[i] === "\t") i += 1;
  };
  const readToken = () => {
    const begin = i;
    while (i < link.length && TCHAR.test(link[i]!)) i += 1;
    return link.slice(begin, i);
  };
  const readQuoted = (): string | undefined => {
    i += 1; // opening quote
    let value = "";
    while (i < link.length) {
      const char = link[i]!;
      if (char === '"') {
        i += 1;
        return value;
      }
      if (char === "\\") {
        const escaped = link[i + 1];
        if (escaped === undefined || !QUOTED_PAIR.test(escaped)) return undefined;
        value += escaped;
        i += 2;
      } else if (QDTEXT.test(char)) {
        value += char;
        i += 1;
      } else {
        return undefined;
      }
    }
    return undefined; // no closing quote
  };
  let next = false;
  for (;;) {
    skipSpace();
    if (i >= link.length) return next;
    if (link[i] !== "<") return false;
    const close = link.indexOf(">", i + 1);
    if (close === -1) return false;
    if (!isUriReference(link.slice(i + 1, close), false)) return false;
    i = close + 1;
    // Parameters of this link. Only the first `rel` parameter counts (RFC 8288, section 3.3).
    let relations: string[] | undefined;
    let anchored = false;
    for (;;) {
      skipSpace();
      if (link[i] !== ";") break;
      i += 1;
      skipSpace();
      const name = readToken().toLowerCase();
      if (!name) return false;
      skipSpace();
      let value = "";
      if (link[i] === "=") {
        i += 1;
        skipSpace();
        if (link[i] === '"') {
          const quoted = readQuoted();
          if (quoted === undefined) return false;
          value = quoted;
        } else {
          value = readToken();
          if (!value) return false;
        }
      }
      if (name === "anchor") anchored = true;
      if (name === "rel" && relations === undefined) {
        relations = relationTypes(value);
        if (relations === undefined) return false;
      }
    }
    // Every link needs a valid `rel`. Count the link only after all its parameters are read.
    if (relations === undefined) return false;
    if (!anchored && relations.includes("next")) next = true;
    skipSpace();
    if (i >= link.length) return next;
    if (link[i] !== ",") return false;
    i += 1;
  }
}

function validSha(value: unknown): value is string {
  return typeof value === "string" && SHA.test(value);
}

function timestamp(value: unknown): number {
  if (typeof value !== "string") {
    throw new GuardError("Missing or invalid review or merge time.");
  }
  const time = Date.parse(value);
  if (
    !Number.isFinite(time) ||
    new Date(time).toISOString().replace(".000Z", "Z") !== value ||
    value.length !== 20
  ) {
    throw new GuardError("Invalid review or merge time.");
  }
  return time;
}

/** A small GitHub REST API client. It never prints the token or a response body. */
export function githubApi(
  env: Readonly<Record<string, string | undefined>>,
  fetchFn: Fetch,
  branch: Branch = "main",
) {
  const token = env.GITHUB_TOKEN;
  const repository = env.GITHUB_REPOSITORY;
  if (!token) throw new StopError("GITHUB_TOKEN is not set.");
  if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    throw new StopError("GITHUB_REPOSITORY is not valid.");
  }
  const base = `${env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repository}`;
  const request = async (
    path: string,
    singlePage = false,
  ): Promise<{ body: unknown; next: boolean }> => {
    let response: Awaited<ReturnType<Fetch>>;
    try {
      response = await fetchFn(`${base}${path}`, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
    } catch {
      throw new StopError("The GitHub API request could not be completed.");
    }
    if (!response.ok) throw new StopError(statusMessage(response.status));
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new StopError("The GitHub API response is not valid JSON.");
    }
    if (typeof body !== "object" || body === null) {
      throw new StopError("The GitHub API response is not a JSON object.");
    }
    const link = response.headers.get("link");
    // Review evidence must fit on one page. Never treat a malformed link as proof of completeness.
    if (singlePage && link !== null) throw new GuardError("Incomplete review evidence.");
    return { body, next: hasNextPage(link) };
  };
  const get = async (path: string): Promise<unknown> => (await request(path)).body;
  async function tree(sha: string) {
    const commit = (await get(`/git/commits/${sha}`)) as { sha?: string; tree?: { sha?: string } };
    if (commit.sha !== sha || !validSha(commit.tree?.sha)) {
      throw new GuardError("Cannot verify the commit tree.");
    }
    return commit.tree.sha;
  }

  return {
    /** (d) A squash changes the SHA. Compare the complete trees of the two commits. */
    async checkReview(sha: string) {
      const { body: pulls } = await request(`/commits/${sha}/pulls?per_page=100`, true);
      if (!Array.isArray(pulls) || pulls.length !== 1) {
        throw new GuardError("Expected one associated pull request.");
      }
      const [pr] = pulls;
      const head = pr?.head?.sha;
      if (pr?.base?.ref !== RELEASE || pr.merge_commit_sha !== sha || !validSha(head)) {
        throw new GuardError("Expected the merge commit of a release/v1.0 pull request.");
      }
      const merged = timestamp(pr.merged_at);
      const { body: statuses } = await request(`/commits/${head}/statuses?per_page=100`, true);
      if (
        !Array.isArray(statuses) ||
        statuses.some((status) => typeof status?.context !== "string")
      ) {
        throw new GuardError("Invalid commit status list.");
      }
      // GitHub returns statuses newest first. An older success cannot override a newer failure.
      const review = statuses.find((status) => status.context === "independent-review");
      if (review?.state !== "success" || timestamp(review.created_at) >= merged) {
        throw new GuardError("The PR head needs a successful independent-review before merge.");
      }
      if ((await tree(sha)) !== (await tree(head))) {
        throw new GuardError("The release tree differs from the reviewed tree.");
      }
    },
    async tip(): Promise<string | undefined> {
      const result = (await get(`/branches/${encodeURIComponent(branch)}`)) as {
        commit?: { sha?: string };
      };
      return result.commit?.sha;
    },
    /**
     * The CI runs of pushes to the target branch for the commit, newest first, one page at a time. The guard
     * requests the next page only when the response has a `Link` header with `rel="next"`.
     * After `MAX_RUN_PAGES` pages the guard stops (fails closed), because GitHub returns no runs
     * past that point.
     */
    async *ciRuns(sha: string): AsyncGenerator<WorkflowRun> {
      for (let page = 1; page <= MAX_RUN_PAGES; page += 1) {
        // GitHub can omit completed runs when the request filters by status.
        const query = new URLSearchParams({
          branch,
          event: "push",
          head_sha: sha,
          per_page: String(RUN_PAGE_SIZE),
          page: String(page),
        });
        const { body, next } = await request(`/actions/workflows/ci.yml/runs?${query}`);
        yield* (body as { workflow_runs?: WorkflowRun[] }).workflow_runs ?? [];
        if (!next) return;
      }
      throw new GuardError(
        `No successful CI run (job ${CI_JOB_NAME}) for ${sha} in the first ${MAX_RUN_PAGES * RUN_PAGE_SIZE} CI runs of pushes to ${branch}. Push again to start a new CI run.`,
      );
    },
    async jobs(runId: number): Promise<WorkflowJob[]> {
      const result = (await get(`/actions/runs/${runId}/jobs?filter=latest&per_page=100`)) as {
        jobs?: WorkflowJob[];
      };
      return result.jobs ?? [];
    },
  };
}

/** Runs the checks. Returns the exit code: 0 pass, 1 refused, 2 error. */
export async function main(
  mode: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  fetchFn: Fetch,
  log: (line: string) => void = console.log,
): Promise<number> {
  try {
    const production = mode === "production-all" || mode === "production-tip";
    const branch = production ? RELEASE : "main";
    if (!production && mode !== "all" && mode !== "tip")
      throw new StopError("Usage: deploy-guard.ts all | tip");
    const sha = env.DEPLOY_SHA ?? "";
    checkRef(env.GITHUB_REF, env.GITHUB_REF_TYPE, branch);
    const api = githubApi(env, fetchFn, branch);
    checkTip(sha, await api.tip(), branch);
    if (mode === "all" || mode === "production-all") {
      await findSuccessfulCiRun(sha, api.ciRuns(sha), (id) => api.jobs(id), branch);
      if (production) await api.checkReview(sha);
      // The run ID is not printed: the output contains commit SHAs and fixed messages only.
      log(`A successful CI run (job ${CI_JOB_NAME}) exists for ${sha} on a push to ${branch}.`);
    }
    log(`${sha} is the tip of ${branch}.`);
    return 0;
  } catch (error) {
    if (error instanceof GuardError) {
      log(`::error::${error.message}`);
      return 1;
    }
    // Fixed messages only. Any other error gets a fixed fallback without its message or name.
    const message = error instanceof StopError ? error.message : "Unexpected error.";
    log(`::error::The deploy guard stopped: ${message}`);
    return 2;
  }
}

if (import.meta.main) {
  main(process.argv[2], process.env, fetch as unknown as Fetch).then((code) => process.exit(code));
}
