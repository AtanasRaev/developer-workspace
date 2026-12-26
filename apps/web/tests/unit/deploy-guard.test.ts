import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkRef,
  checkTip,
  type Fetch,
  GuardError,
  hasNextPage,
  isSuccessfulCiPush,
  main,
  MAX_RUN_PAGES,
  RUN_PAGE_SIZE,
  type WorkflowJob,
  type WorkflowRun,
} from "../../scripts/deploy-guard";

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

const goodRun: WorkflowRun = {
  id: 11,
  path: ".github/workflows/ci.yml",
  event: "push",
  head_branch: "main",
  head_sha: SHA,
  status: "completed",
  conclusion: "success",
};
const verifyOk: WorkflowJob = { name: "Verify", status: "completed", conclusion: "success" };

type FakeApi = {
  evidence?: Record<string, unknown>;
  next?: string;
  tip?: string;
  runs?: WorkflowRun[];
  jobs?: Record<number, WorkflowJob[]>;
  status?: number;
  /** Overrides the `rel="next"` link of a run page. Default: a next link while runs remain. */
  nextLink?: (page: number, pageCount: number) => boolean;
  /** Overrides the raw `Link` header of a run page. */
  linkHeader?: (page: number, nextUrl: string) => string | null;
  /** Fails one request: reject it, return invalid JSON, return a non-object, or an HTTP status. */
  fail?: (url: URL) => "reject" | "json" | "null" | number | undefined;
};

/** A fake GitHub API. It records the requested URLs and the headers. */
function fakeFetch(api: FakeApi) {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const fetchFn: Fetch = async (url, init) => {
    requests.push({ url, headers: init.headers });
    const { pathname: path, searchParams } = new URL(url);
    let body: unknown = {};
    let link: string | null = null;
    const resource = path.replace("/repos/owner/developer-workspace", "");
    if (api.evidence && Object.hasOwn(api.evidence, resource)) {
      body = api.evidence[resource];
      if (resource === api.next) link = '<https://api.example.test/page2>; rel="next"';
    } else if (path.endsWith("/branches/main") || path.endsWith("/branches/release%2Fv1.0"))
      body = { commit: { sha: api.tip } };
    else if (path.endsWith("/actions/workflows/ci.yml/runs")) {
      // GitHub pages: `page` starts at 1, `per_page` defaults to 30.
      const size = Number(searchParams.get("per_page") ?? 30);
      const page = Number(searchParams.get("page") ?? 1);
      const all = api.runs ?? [];
      body = { total_count: all.length, workflow_runs: all.slice((page - 1) * size, page * size) };
      const pageCount = Math.ceil(all.length / size);
      const next = api.nextLink ? api.nextLink(page, pageCount) : page < pageCount;
      const nextUrl = new URL(url);
      nextUrl.searchParams.set("page", String(page + 1));
      if (api.linkHeader) link = api.linkHeader(page, String(nextUrl));
      else if (next) link = `<${nextUrl}>; rel="next", <${nextUrl}>; rel="last"`;
      else if (page > 1) link = `<${url}>; rel="prev", <${url}>; rel="first"`;
    } else {
      const id = /\/actions\/runs\/(\d+)\/jobs$/.exec(path)?.[1];
      body = { jobs: api.jobs?.[Number(id)] ?? [] };
    }
    const failure = api.fail?.(new URL(url));
    if (failure === "reject") throw new TypeError(`fetch failed: ${url} secret-detail`);
    const status = typeof failure === "number" ? failure : (api.status ?? 200);
    return {
      ok: status < 300,
      status,
      headers: { get: (name: string) => (name.toLowerCase() === "link" ? link : null) },
      json: async () => {
        if (failure === "json") throw new SyntaxError("Unexpected token < in JSON: secret-detail");
        return failure === "null" ? null : body;
      },
    };
  };
  return { fetchFn, requests };
}

const ENV = {
  GITHUB_TOKEN: randomBytes(24).toString("base64url"),
  GITHUB_REPOSITORY: "owner/developer-workspace",
  GITHUB_API_URL: "https://api.example.test",
  GITHUB_REF: "refs/heads/main",
  GITHUB_REF_TYPE: "branch",
  DEPLOY_SHA: SHA,
};

async function run(mode: string, env: Record<string, string>, api: FakeApi) {
  const lines: string[] = [];
  const { fetchFn, requests } = fakeFetch(api);
  const code = await main(mode, env, fetchFn, (line) => lines.push(line));
  return { code, lines, requests };
}

it("runs the checks when Node.js starts the deploy guard directly", { timeout: 30_000 }, () => {
  const script = fileURLToPath(new URL("../../scripts/deploy-guard.ts", import.meta.url));
  const result = spawnSync(process.execPath, [script, "all"], {
    env: { NODE_ENV: "test", GITHUB_REF: "refs/heads/topic", GITHUB_REF_TYPE: "branch" },
    encoding: "utf8",
    timeout: 15_000,
  });

  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("The deploy workflow runs only on the branch main.");
});

describe("checkRef", () => {
  it("accepts only the branch main", () => {
    expect(() => checkRef("refs/heads/main", "branch")).not.toThrow();
    expect(() => checkRef("refs/heads/v0.0.7-deployment", "branch")).toThrow(GuardError);
    expect(() => checkRef("refs/tags/main", "tag")).toThrow(GuardError);
    expect(() => checkRef("refs/heads/main", "tag")).toThrow(GuardError);
    expect(() => checkRef(undefined, undefined)).toThrow(GuardError);
  });
});

describe("checkTip", () => {
  it("accepts only the tip of main", () => {
    expect(() => checkTip(SHA, SHA)).not.toThrow();
    expect(() => checkTip(SHA, OTHER)).toThrow(/not the tip of main/);
    expect(() => checkTip("main", "main")).toThrow(
      new GuardError("The commit SHA to deploy is not valid."),
    );
  });
});

describe("hasNextPage", () => {
  it("detects only a rel=next entry of the Link header", () => {
    const url = "https://api.example.test/repos/o/r/actions/workflows/ci.yml/runs?page=2";
    expect(hasNextPage(`<${url}>; rel="next", <${url}>; rel="last"`)).toBe(true);
    expect(hasNextPage(`<${url}>; rel="last", <${url}>; rel="next"`)).toBe(true);
    expect(hasNextPage(`<${url}>; rel="prev", <${url}>; rel="first"`)).toBe(false);
    expect(hasNextPage(`<${url}>; rel="nextish"`)).toBe(false);
    expect(hasNextPage(`<${url}>; rel=next`)).toBe(true);
    expect(hasNextPage(`<${url}>; rel="NEXT"`)).toBe(true);
    expect(hasNextPage(`<${url}>; rel="prev next"`)).toBe(true);
    expect(hasNextPage(`<${url}>; title="rel=next"`)).toBe(false);
    expect(hasNextPage(`<${url}>; title="x; rel=next"; rel="last"`)).toBe(false);
    expect(hasNextPage(`<${url}>; title="x; rel=last"; REL="next"`)).toBe(true);
    // Delimiters inside quoted values do not count, also with escaped quotes (review427 F1).
    expect(hasNextPage(`<${url}>; title="examples, <item>; rel=next"; rel=last`)).toBe(false);
    expect(hasNextPage(`<${url}>; title="example \\"one\\"; rel=next"; rel=last`)).toBe(false);
    expect(hasNextPage(`<${url}>; title="a \\"b\\", c"; rel=next`)).toBe(true);
    // A comma inside the URI reference does not start a new link.
    expect(hasNextPage(`<${url}&x=1,<y>; rel=next>; rel="last"`)).toBe(false);
    // Only the first rel parameter of a link counts.
    expect(hasNextPage(`<${url}>; rel="last"; rel="next"`)).toBe(false);
    // Several links.
    expect(hasNextPage(`<${url}>; rel="prev", <${url}>; rel="next"`)).toBe(true);
    // Malformed headers give false (fail closed).
    expect(hasNextPage(`<${url}>; title="unclosed; rel=next`)).toBe(false);
    expect(hasNextPage(`${url}; rel=next`)).toBe(false);
    expect(hasNextPage(`<${url}; rel=next`)).toBe(false);
    // Strict syntax (review428): HTTP whitespace only, non-empty tokens, clean URI references.
    expect(hasNextPage(`<${url}>; rel="last\u00a0next"`)).toBe(false);
    expect(hasNextPage(`<${url}>; rel="last\tnext"`)).toBe(true);
    expect(hasNextPage(`<${url}>; title=; rel=next`)).toBe(false);
    expect(hasNextPage(`<${url}>; =x; rel=next`)).toBe(false);
    expect(hasNextPage(`<${url}, <other>; rel=next`)).toBe(false);
    expect(hasNextPage(`<${url} x>; rel=next`)).toBe(false);
    expect(hasNextPage(`<${url}>; title="a\u0001"; rel=next`)).toBe(false);
    expect(hasNextPage(`<${url}>; title="trailing\\`)).toBe(false);
    // A malformed field is rejected as a whole, also after a valid next link.
    expect(hasNextPage(`<${url}>; rel=next, <${url}>; title=`)).toBe(false);
    // Targets: RFC 3986 characters, percent escapes with two hex digits (review429).
    expect(hasNextPage(`<${url}&q=a%20b>; rel=next`)).toBe(true);
    expect(hasNextPage(`<${url}%ZZ>; rel=next`)).toBe(false);
    expect(hasNextPage(`<${url}%2>; rel=next`)).toBe(false);
    expect(hasNextPage(`<>; rel=next`)).toBe(false);
    expect(hasNextPage(`<${url}>; rel=next, <other%>; rel=last`)).toBe(false);
    // Every link needs a valid first rel (RFC 8288 section 3.3).
    expect(hasNextPage(`<${url}>; rel=next, <${url}>`)).toBe(false);
    expect(hasNextPage(`<${url}>; title="x"`)).toBe(false);
    expect(hasNextPage(`<${url}>; rel=""`)).toBe(false);
    expect(hasNextPage(`<${url}>; rel="next 1bad"`)).toBe(false);
    expect(hasNextPage(`<${url}>; rel="next notaurl:"`)).toBe(true);
    expect(hasNextPage(`<${url}>; rel="next relative/path"`)).toBe(false);
    expect(hasNextPage(`<${url}>; rel="next https://example.test/rel"`)).toBe(true);
    expect(hasNextPage(`<${url}>; rel=next, <${url}>; rel="last\u00a0next"`)).toBe(false);
    // Anchored links are ignored; other links in the field still count.
    expect(hasNextPage(`<${url}>; anchor="#x"; rel=next`)).toBe(false);
    expect(hasNextPage(`<${url}>; rel=next; anchor="#x", <${url}>; rel="next"`)).toBe(true);
    expect(hasNextPage(`<https://example.test/next>; rel="last"`)).toBe(false);
    expect(hasNextPage("")).toBe(false);
    expect(hasNextPage(null)).toBe(false);
  });
});

describe("isSuccessfulCiPush", () => {
  it.each<[string, Partial<WorkflowRun>]>([
    ["a pull_request event", { event: "pull_request" }],
    ["a workflow_dispatch event", { event: "workflow_dispatch" }],
    ["another branch", { head_branch: "v0.0.7-deployment" }],
    ["another commit", { head_sha: OTHER }],
    ["a failed run", { conclusion: "failure" }],
    ["a cancelled run", { conclusion: "cancelled" }],
    ["a run in progress", { status: "in_progress", conclusion: null }],
    ["another workflow file", { path: ".github/workflows/deploy-dev.yml" }],
  ])("refuses %s", (_, change) => {
    expect(isSuccessfulCiPush({ ...goodRun, ...change }, SHA)).toBe(false);
  });

  it("accepts the workflow path with a ref suffix", () => {
    expect(
      isSuccessfulCiPush({ ...goodRun, path: ".github/workflows/ci.yml@refs/heads/main" }, SHA),
    ).toBe(true);
  });
});

const noRun = [
  `::error::No successful CI run (job Verify) exists for ${SHA} on a push to main. Wait for CI, or push again.`,
];

describe("main", () => {
  it("checks Verify only for successful CI runs in the list for the commit", async () => {
    const { code, lines, requests } = await run("all", ENV, {
      tip: SHA,
      runs: [
        { ...goodRun, id: 14, status: "in_progress", conclusion: null },
        { ...goodRun, id: 13, conclusion: "failure" },
        { ...goodRun, id: 12 },
        goodRun,
      ],
      jobs: { 12: [{ ...verifyOk, conclusion: "failure" }], 11: [verifyOk] },
    });
    expect(code).toBe(0);
    // Exact output: commit SHAs and fixed text only (no run ID, no token).
    expect(lines).toEqual([
      `A successful CI run (job Verify) exists for ${SHA} on a push to main.`,
      `${SHA} is the tip of main.`,
    ]);
    const runsUrl = new URL(requests.find((r) => r.url.includes("/runs?"))!.url);
    expect(runsUrl.pathname).toBe("/repos/owner/developer-workspace/actions/workflows/ci.yml/runs");
    expect(Object.fromEntries(runsUrl.searchParams)).toMatchObject({
      branch: "main",
      event: "push",
      head_sha: SHA,
    });
    expect(runsUrl.searchParams.has("status")).toBe(false);
    expect(
      requests.map(({ url }) => new URL(url).pathname).filter((path) => path.endsWith("/jobs")),
    ).toEqual([
      "/repos/owner/developer-workspace/actions/runs/12/jobs",
      "/repos/owner/developer-workspace/actions/runs/11/jobs",
    ]);
    expect(requests[0]!.headers.Authorization).toBe(`Bearer ${ENV.GITHUB_TOKEN}`);
    // The token is never in the output.
    expect(lines.join("\n")).not.toContain(ENV.GITHUB_TOKEN);
  });

  it.each([
    ["another branch", { GITHUB_REF: "refs/heads/v0.0.7-deployment" }],
    ["a tag", { GITHUB_REF: "refs/tags/v0.0.7", GITHUB_REF_TYPE: "tag" }],
    ["a tag named main", { GITHUB_REF: "refs/tags/main", GITHUB_REF_TYPE: "tag" }],
  ])("refuses a run on %s before any API request", async (_, change) => {
    const { code, lines, requests } = await run("all", { ...ENV, ...change }, { tip: SHA });
    expect(code).toBe(1);
    expect(lines).toEqual([
      "::error::The deploy workflow runs only on the branch main. This run is on another branch or a tag.",
    ]);
    expect(requests).toEqual([]);
  });

  it("prints the tip only when it is a valid SHA", async () => {
    const tip = "refs/heads/injected-value";
    const { code, lines } = await run("all", ENV, { tip });
    expect(code).toBe(1);
    expect(lines).toEqual([
      `::error::${SHA} is not the tip of main (the tip is unknown). Run the workflow again on main.`,
    ]);
  });

  it("refuses a commit that is not the tip of main", async () => {
    const { code, lines } = await run("all", ENV, {
      tip: OTHER,
      runs: [goodRun],
      jobs: { 11: [verifyOk] },
    });
    expect(code).toBe(1);
    expect(lines).toEqual([
      `::error::${SHA} is not the tip of main (the tip is ${OTHER}). Run the workflow again on main.`,
    ]);
  });

  it("refuses when no CI run exists", async () => {
    const { code, lines } = await run("all", ENV, { tip: SHA, runs: [] });
    expect(code).toBe(1);
    expect(lines).toEqual([
      `::error::No successful CI run (job Verify) exists for ${SHA} on a push to main. Wait for CI, or push again.`,
    ]);
  });

  it("refuses a failed CI run, also when the API filter returns it", async () => {
    const { code, lines } = await run("all", ENV, {
      tip: SHA,
      runs: [{ ...goodRun, conclusion: "failure" }],
      jobs: { 11: [{ ...verifyOk, conclusion: "failure" }] },
    });
    expect(code).toBe(1);
    expect(lines).toEqual(noRun);
  });

  it("refuses a successful CI run of a pull_request event", async () => {
    const { code, lines } = await run("all", ENV, {
      tip: SHA,
      runs: [{ ...goodRun, event: "pull_request", head_branch: "v0.0.7-deployment" }],
      jobs: { 11: [verifyOk] },
    });
    expect(code).toBe(1);
    expect(lines).toEqual(noRun);
  });

  it("refuses a successful run without a successful Verify job", async () => {
    const { code, lines } = await run("all", ENV, {
      tip: SHA,
      runs: [goodRun],
      jobs: { 11: [{ name: "Other", status: "completed", conclusion: "success" }] },
    });
    expect(code).toBe(1);
    expect(lines).toEqual(noRun);
  });

  it("uses a later good run when the first one does not pass", async () => {
    const { code } = await run("all", ENV, {
      tip: SHA,
      runs: [{ ...goodRun, id: 10, head_sha: OTHER }, goodRun],
      jobs: { 11: [verifyOk] },
    });
    expect(code).toBe(0);
  });

  it("reads the next page of CI runs when a full page has no qualifying run", async () => {
    const others = Array.from({ length: RUN_PAGE_SIZE }, (_, i) => ({
      ...goodRun,
      id: 1000 + i,
      conclusion: "cancelled",
    }));
    const { code, lines, requests } = await run("all", ENV, {
      tip: SHA,
      runs: [...others, goodRun],
      jobs: { 11: [verifyOk] },
    });
    expect(code).toBe(0);
    expect(lines).toEqual([
      `A successful CI run (job Verify) exists for ${SHA} on a push to main.`,
      `${SHA} is the tip of main.`,
    ]);
    // Only the selected run's jobs are read.
    expect(
      requests.map(({ url }) => new URL(url).pathname).filter((path) => path.endsWith("/jobs")),
    ).toEqual(["/repos/owner/developer-workspace/actions/runs/11/jobs"]);
    const pages = requests
      .filter((r) => r.url.includes("/runs?"))
      .map((r) => Object.fromEntries(new URL(r.url).searchParams));
    expect(pages).toEqual([
      expect.objectContaining({ per_page: String(RUN_PAGE_SIZE), page: "1", head_sha: SHA }),
      expect.objectContaining({ per_page: String(RUN_PAGE_SIZE), page: "2", head_sha: SHA }),
    ]);
  });

  it("stops reading pages at the first qualifying run", async () => {
    const runs = Array.from({ length: RUN_PAGE_SIZE * 3 }, (_, i) => ({ ...goodRun, id: 500 + i }));
    const { code, requests } = await run("all", ENV, {
      tip: SHA,
      runs,
      jobs: { 500: [verifyOk] },
    });
    expect(code).toBe(0);
    expect(requests.filter((r) => r.url.includes("/runs?"))).toHaveLength(1);
    expect(requests.filter((r) => r.url.includes("/jobs"))).toHaveLength(1);
  });

  it.each([
    [1, 1],
    [2, 2],
  ])(
    "does not request another page after a full final page without a next link (%i pages)",
    async (fullPages, expectedRequests) => {
      const runs = Array.from({ length: RUN_PAGE_SIZE * fullPages }, (_, i) => ({
        ...goodRun,
        id: 3000 + i,
        conclusion: "failure",
      }));
      const { code, lines, requests } = await run("all", ENV, { tip: SHA, runs });
      expect(code).toBe(1);
      expect(lines[0]).toMatch(/No successful CI run/);
      expect(requests.filter((r) => r.url.includes("/runs?"))).toHaveLength(expectedRequests);
    },
  );

  it("follows a next link after a full page, also when the next page is empty", async () => {
    const runs = Array.from({ length: RUN_PAGE_SIZE }, (_, i) => ({
      ...goodRun,
      id: 4000 + i,
      conclusion: "failure",
    }));
    const { code, requests } = await run("all", ENV, {
      tip: SHA,
      runs,
      nextLink: (page) => page === 1,
    });
    expect(code).toBe(1);
    expect(requests.filter((r) => r.url.includes("/runs?"))).toHaveLength(2);
  });

  it("does not request another page after a short page", async () => {
    const { code, requests } = await run("all", ENV, {
      tip: SHA,
      runs: [{ ...goodRun, conclusion: "failure" }],
    });
    expect(code).toBe(1);
    expect(requests.filter((r) => r.url.includes("/runs?"))).toHaveLength(1);
  });

  it("refuses (fails closed) after the last page GitHub returns, without a qualifying run", async () => {
    // 1,000 failed runs, then the successful run at position 1,001 (beyond GitHub's limit).
    const runs = Array.from({ length: 1000 }, (_, i) => ({
      ...goodRun,
      id: 2000 + i,
      conclusion: "failure",
    }));
    runs.push({ ...goodRun, id: 11, conclusion: "success" });
    const { code, lines, requests } = await run("all", ENV, {
      tip: SHA,
      runs,
      jobs: { 11: [verifyOk] },
    });
    expect(code).toBe(1);
    expect(MAX_RUN_PAGES * RUN_PAGE_SIZE).toBe(1000);
    expect(lines).toEqual([
      `::error::No successful CI run (job Verify) for ${SHA} in the first 1000 CI runs of pushes to main. Push again to start a new CI run.`,
    ]);
    expect(requests.filter((r) => r.url.includes("/runs?"))).toHaveLength(10);
    expect(requests.filter((r) => r.url.includes("/jobs"))).toHaveLength(0);
  });

  it("mode tip checks the ref and the tip only", async () => {
    const pass = await run("tip", ENV, { tip: SHA });
    expect(pass).toMatchObject({ code: 0, lines: [`${SHA} is the tip of main.`] });
    expect(pass.requests.map(({ url }) => new URL(url).pathname)).toEqual([
      "/repos/owner/developer-workspace/branches/main",
    ]);
    const refused = await run("tip", ENV, { tip: OTHER });
    expect(refused).toMatchObject({
      code: 1,
      lines: [
        `::error::${SHA} is not the tip of main (the tip is ${OTHER}). Run the workflow again on main.`,
      ],
    });
  });

  it("stops with exit code 2 on an API error, a missing token or a wrong mode", async () => {
    const stop = (message: string) => [`::error::The deploy guard stopped: ${message}`];
    const forbidden = await run("all", ENV, { status: 403 });
    expect(forbidden).toMatchObject({
      code: 2,
      lines: stop("GitHub API request failed (status 403)."),
    });
    const noToken = await run("all", { ...ENV, GITHUB_TOKEN: "" }, { tip: SHA });
    expect(noToken).toMatchObject({ code: 2, lines: stop("GITHUB_TOKEN is not set.") });
    const badRepo = await run("all", { ...ENV, GITHUB_REPOSITORY: "a b" }, { tip: SHA });
    expect(badRepo).toMatchObject({ code: 2, lines: stop("GITHUB_REPOSITORY is not valid.") });
    const wrongMode = await run("deploy", ENV, { tip: SHA });
    expect(wrongMode).toMatchObject({ code: 2, lines: stop("Usage: deploy-guard.ts all | tip") });
  });

  const fullPage = Array.from({ length: RUN_PAGE_SIZE }, (_, i) => ({
    ...goodRun,
    id: 5000 + i,
    conclusion: "failure",
  }));
  const onPage2 = (url: URL) =>
    url.pathname.endsWith("/runs") && url.searchParams.get("page") === "2";

  it.each([
    ["HTTP 503 on page 2", 503, "GitHub API request failed (status 503)."],
    ["an unlisted HTTP status on page 2", 418, "GitHub API request failed (other status)."],
    ["invalid JSON on page 2", "json", "The GitHub API response is not valid JSON."],
    ["a JSON null on page 2", "null", "The GitHub API response is not a JSON object."],
    ["a rejected request on page 2", "reject", "The GitHub API request could not be completed."],
  ] as const)("prints a fixed message for %s (exit 2)", async (_, failure, message) => {
    const { code, lines } = await run("all", ENV, {
      tip: SHA,
      runs: [...fullPage, goodRun],
      jobs: { 11: [verifyOk] },
      fail: (url) => (onPage2(url) ? failure : undefined),
    });
    expect(code).toBe(2);
    expect(lines).toEqual([`::error::The deploy guard stopped: ${message}`]);
    expect(lines.join("\n")).not.toContain("secret-detail");
  });

  it("prints a fixed fallback for any other error, without its message or name", async () => {
    const lines: string[] = [];
    const throwing: Fetch = async () => ({
      ok: true,
      status: 200,
      headers: {
        get: () => {
          throw new Error("GitHub API synthetic detail");
        },
      },
      json: async () => ({ commit: { sha: SHA } }),
    });
    const code = await main("all", ENV, throwing, (line) => lines.push(line));
    expect(code).toBe(2);
    expect(lines).toEqual(["::error::The deploy guard stopped: Unexpected error."]);
  });

  it.each([
    [
      "a comma and a link start inside a quoted title",
      'title="examples, <item>; rel=next"; rel=last',
    ],
    ["an escaped quote inside a quoted title", 'title="example \\"one\\"; rel=next"; rel=last'],
    // review428 F1 and F3: malformed fields and anchored links give no next page.
    ["a relation list split by a non-HTTP space (U+00A0)", 'rel="last\u00a0next"'],
    ["an empty token value", "title=; rel=next"],
    ["an anchor for another resource", 'rel=next; anchor="https://example.test/unrelated"'],
  ])("does not follow a next relation hidden in %s", async (_, params) => {
    const { code, lines, requests } = await run("all", ENV, {
      tip: SHA,
      runs: [...fullPage, goodRun],
      jobs: { 11: [verifyOk] },
      linkHeader: (page, next) => (page === 1 ? `<${next}>; ${params}` : null),
    });
    expect(code).toBe(1);
    expect(lines).toEqual(noRun);
    expect(requests.filter((r) => r.url.includes("/runs?"))).toHaveLength(1);
    expect(requests.filter((r) => r.url.includes("/jobs"))).toHaveLength(0);
  });

  it.each([
    ["a URI reference that contains <", (next: string) => `<${next}, <other>; rel=next`],
    // review429 F1: the whole field is rejected, also after a valid next link.
    ["an invalid percent escape in the target", (next: string) => `<${next}%ZZ>; rel=next`],
    ["a later link with a lone %", (next: string) => `<${next}>; rel=next, <other%>; rel=last`],
    ["a later link without rel", (next: string) => `<${next}>; rel=next, <other>`],
    [
      "a later link with U+00A0 in its relation types",
      (next: string) => `<${next}>; rel=next, <other>; rel="last\u00a0next"`,
    ],
  ])("does not follow a next relation in a field with %s", async (_, header) => {
    const { code, lines, requests } = await run("all", ENV, {
      tip: SHA,
      runs: [...fullPage, goodRun],
      jobs: { 11: [verifyOk] },
      linkHeader: (page, next) => (page === 1 ? header(next) : null),
    });
    expect(code).toBe(1);
    expect(lines).toEqual(noRun);
    expect(requests.filter((r) => r.url.includes("/runs?"))).toHaveLength(1);
    expect(requests.filter((r) => r.url.includes("/jobs"))).toHaveLength(0);
  });

  it.each([
    ["a token value", (next: string) => `<${next}>; rel=next`],
    ["upper case", (next: string) => `<${next}>; rel="NEXT"`],
    ["several relation types", (next: string) => `<${next}>; rel="last next"`],
    ["a target with a valid percent escape", (next: string) => `<${next}&x=a%20b>; rel="next"`],
    [
      "an extension relation type next to next",
      (next: string) => `<${next}>; rel="https://example.test/rel next"`,
    ],
    ["spaces around =", (next: string) => `<${next}>; title="a, b"; rel = "next"`],
  ])("follows a next relation written as %s", async (_, header) => {
    const { code } = await run("all", ENV, {
      tip: SHA,
      runs: [...fullPage, goodRun],
      jobs: { 11: [verifyOk] },
      linkHeader: (page, next) => (page === 1 ? header(next) : null),
    });
    expect(code).toBe(0);
  });
});

describe("production deployments", () => {
  const branch = "release/v1.0";
  const env = { ...ENV, GITHUB_REF: `refs/heads/${branch}` };
  const push = { ...goodRun, head_branch: branch };
  const pr = {
    base: { ref: branch },
    head: { sha: OTHER },
    merge_commit_sha: SHA,
    merged_at: "2026-12-26T14:00:00Z",
  };
  const success = {
    context: "independent-review",
    state: "success",
    created_at: "2026-12-26T13:59:00Z",
  };
  const tree = { sha: "c".repeat(40) };
  const pulls = `/commits/${SHA}/pulls`;
  const statuses = `/commits/${OTHER}/statuses`;
  const deployed = `/git/commits/${SHA}`;
  const reviewed = `/git/commits/${OTHER}`;
  const evidence = {
    [pulls]: [pr],
    [statuses]: [{ ...success, context: "other", state: "failure" }, success],
    [deployed]: { sha: SHA, tree },
    [reviewed]: { sha: OTHER, tree },
  };
  const valid = { tip: SHA, runs: [push], jobs: { 11: [verifyOk] }, evidence };
  const check = (api: Partial<FakeApi> = {}) => run("production-all", env, { ...valid, ...api });

  it("uses the release branch for the tip and CI and checks the exact PR head", async () => {
    const { code, requests } = await check();
    expect(code).toBe(0);
    const urls = requests.map(({ url }) => new URL(url));
    expect(urls.map((url) => url.pathname.replace("/repos/owner/developer-workspace", ""))).toEqual(
      [
        "/branches/release%2Fv1.0",
        "/actions/workflows/ci.yml/runs",
        "/actions/runs/11/jobs",
        pulls,
        statuses,
        deployed,
        reviewed,
      ],
    );
    expect(Object.fromEntries(urls[1]!.searchParams)).toMatchObject({
      branch,
      event: "push",
      head_sha: SHA,
    });
  });

  it.each([
    ["refs/heads/main", "branch"],
    ["refs/heads/topic", "branch"],
    ["refs/tags/release/v1.0", "tag"],
    ["refs/heads/release/v1.0.1", "branch"],
    ["refs/heads/release/v1.00", "branch"],
    [env.GITHUB_REF, "tag"],
  ])("rejects %s (%s) before any request", async (GITHUB_REF, GITHUB_REF_TYPE) => {
    for (const mode of ["production-all", "production-tip"]) {
      expect(await run(mode, { ...env, GITHUB_REF, GITHUB_REF_TYPE }, valid)).toMatchObject({
        code: 1,
        requests: [],
      });
    }
  });

  it.each(["", SHA.toUpperCase(), SHA.slice(1)])(
    "rejects an invalid run SHA %s even at the tip",
    async (DEPLOY_SHA) => {
      expect((await run("production-tip", { ...env, DEPLOY_SHA }, { tip: DEPLOY_SHA })).code).toBe(
        1,
      );
    },
  );

  it("rejects a stale initial tip and detects a change before either critical step", async () => {
    expect((await check({ tip: OTHER })).code).toBe(1);
    expect((await check()).code).toBe(0);
    for (const tip of [SHA, OTHER]) {
      const result = await run("production-tip", env, { tip });
      expect(result.requests).toHaveLength(1);
      expect(result.code).toBe(tip === SHA ? 0 : 1);
    }
  });

  it.each([
    { runs: [] },
    { runs: [goodRun] },
    { runs: [{ ...push, event: "pull_request" }] },
    { runs: [{ ...push, head_sha: OTHER }] },
    { runs: [{ ...push, conclusion: "failure" }] },
    { jobs: { 11: [] } },
    { jobs: { 11: [{ ...verifyOk, conclusion: "failure" }] } },
  ])("requires successful push CI and Verify on the release commit %#", async (fixture) => {
    expect((await check(fixture)).code).toBe(1);
  });

  it.each([
    ["no PR", pulls, []],
    ["invalid PR list", pulls, { 0: pr, length: 1 }],
    ["two PRs", pulls, [pr, pr]],
    ["wrong base", pulls, [{ ...pr, base: { ref: "main" } }]],
    ["unmerged", pulls, [{ ...pr, merged_at: null }]],
    ["wrong merge", pulls, [{ ...pr, merge_commit_sha: OTHER }]],

    ["no review", statuses, []],
    ["other status", statuses, [{ ...success, context: "other" }]],
    ["failure", statuses, [{ ...success, state: "failure" }]],
    ["pending", statuses, [{ ...success, state: "pending" }]],
    [
      "overwritten",
      statuses,
      [{ ...success, state: "error", created_at: "2026-12-26T13:59:59Z" }, success],
    ],
    ["late", statuses, [{ ...success, created_at: "2026-12-26T14:00:01Z" }]],
    ["same second", statuses, [{ ...success, created_at: pr.merged_at }]],
    ["invalid time", statuses, [{ ...success, created_at: "2026-02-31T12:00:00Z" }]],
    ["impossible time", statuses, [{ ...success, created_at: "2026-99-31T12:00:00Z" }]],
    ["non-string time", statuses, [{ ...success, created_at: { toString: "invalid" } }]],
    ["unsupported precision", statuses, [{ ...success, created_at: "2026-12-26T13:59:00.123Z" }]],
    ["imprecise time", statuses, [{ ...success, created_at: "2026-12-01" }]],
    ["missing time", statuses, [{ ...success, created_at: undefined }]],
    ["invalid list", statuses, {}],
    ["unknown context", statuses, [{}, success]],
    ["different tree", reviewed, { sha: OTHER, tree: { sha: SHA } }],
    ["wrong commit", deployed, { sha: OTHER, tree }],
    ["missing tree", reviewed, { sha: OTHER }],
    ["invalid tree", deployed, { sha: SHA, tree: { sha: [tree.sha] } }],
  ] as const)("rejects %s", async (_, path, body) => {
    expect((await check({ evidence: { ...evidence, [path]: body } })).code).toBe(1);
  });

  it.each([{ sha: "main" }, { sha: [OTHER] }])(
    "rejects an invalid head before the status lookup %#",
    async ({ sha }) => {
      const result = await check({
        evidence: { ...evidence, [pulls]: [{ ...pr, head: { sha } }] },
      });
      expect(result.code).toBe(1);
      expect(result.requests.at(-1)?.url).toContain(pulls);
    },
  );

  it.each([pulls, statuses])("refuses additional pages of %s", async (next) => {
    expect((await check({ next })).code).toBe(1);
  });
  it.each([pulls, statuses, deployed, reviewed])("stops on an API failure at %s", async (path) => {
    expect(
      (await check({ fail: (url) => (url.pathname.endsWith(path) ? 503 : undefined) })).code,
    ).toBe(2);
  });
});
