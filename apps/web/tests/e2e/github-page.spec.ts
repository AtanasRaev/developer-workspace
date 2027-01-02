import { responseBeforeNavigation } from "./support/response-before-navigation";
import { menuItem, verifiedStatus } from "./support/frame";
import { projectTab } from "./support/new-project";
import {
  withTestDatabase,
  addGitHubMember,
  removeGitHubProject,
  ageGitHubE2eTimer,
  deleteE2eUsers,
  seedGitHubRepository,
  bindE2eGitHubPullRequestWorkspace,
  seedBranchAttachment,
} from "./support/test-db";
import { capturedMail } from "./support/fixtures";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Page, Route } from "@playwright/test";
import { GITHUB_TEAM_SHARING } from "@devws/contracts";
import { loss, reason } from "../../src/components/app/github/status";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import { prFields, issueFields, linkedWork } from "./support/github-items";

const headers = { origin: BASE_URL };
const repo = "northwind/atlas";
const url = "https://github.com/" + repo;
const date = "2026-12-17T14:28:00.000Z";
const capabilities = {
  canCheck: true,
  pullRequests: "available",
  commits: "available",
  branches: "available",
  issues: "available",
  ci: "available",
};
const connected = {
  status: "verified",
  revision: 4,
  name: repo,
  url,
  verifiedAt: date,
  canVerify: false,
  capabilities,
};
const disconnected = {
  ...connected,
  status: "disconnected",
  url: null,
  name: null,
  verifiedAt: null,
  capabilities: undefined,
};
const author = { type: "user", login: "lea-patel" };
const reviewer = { type: "user", login: "river-lab", requested: true, result: "APPROVED" };
const labels = [{ name: "enhancement", color: "aabbcc" }];
const task = {
  id: randomUUID(),
  title: "Improve project search",
  status: "IN_PROGRESS",
  archived: false,
  linkId: randomUUID(),
  revision: 3,
  canRemove: true,
};
const work = { ...linkedWork, tasks: [task] };
const sha = "676ae93".padEnd(40, "b");
const commit = {
  sha,
  author,
  subject: "Keep the current project in the search results",
  committedAt: date,
  url: url + "/commit/" + sha,
};
const branch = "feature/project-search";
const pr = {
  ...prFields,
  number: 84,
  title: "Search across active projects",
  state: "open",
  draft: false,
  url: url + "/pull/84",
  author,
  reviewers: [reviewer],
  reviewerCount: 1,
  headBranch: branch,
  baseBranch: "main",
  isFork: false,
  review: { decision: "APPROVED", approvals: 1, changesRequested: 0, totalCount: 1 },
  labels,
  labelCount: 1,
  linkedWork: work,
  headSha: sha,
  updatedAt: date,
  createdAt: date,
};
const issue = {
  ...issueFields,
  number: 39,
  state: "open",
  title: "Keep search filters when returning to projects",
  url: url + "/issues/39",
  author,
  assignees: [reviewer],
  assigneeCount: 1,
  labels,
  labelCount: 1,
  updatedAt: date,
  createdAt: date,
};
const common = { limitReached: false, hasNext: false };
const pages = {
  "pull-requests": {
    ...common,
    reviews: "available",
    items: [
      pr,
      {
        ...pr,
        number: 83,
        url: url + "/pull/83",
        title: "Handle offline updates",
        author: reviewer,
        draft: true,
        review: null,
        reviewers: [],
        reviewerCount: 0,
        headBranch: "fix/retry",
        isFork: true,
        linkedWork,
      },
    ],
  },
  commits: {
    ...common,
    items: [
      { ...commit, linkedWork: work },
      {
        ...commit,
        subject: "Add tests for the keyboard shortcut",
        sha: "a".repeat(40),
        url: url + "/commit/" + "a".repeat(40),
        author: reviewer,
        linkedWork,
      },
    ],
  },
  branches: {
    ...common,
    details: "available",
    names: ["main", branch],
    items: [
      {
        name: "main",
        isDefault: true,
        lastCommit: commit,
        comparison: { behindBy: 0, aheadBy: 0 },
        linkedWork,
      },
      {
        name: branch,
        isDefault: false,
        lastCommit: commit,
        comparison: { behindBy: 2, aheadBy: 5 },
        linkedWork: work,
      },
    ],
  },
  issues: {
    ...common,
    filteredPullRequests: 0,
    items: [
      issue,
      {
        ...issue,
        title: "Keyboard shortcut for project search",
        number: 36,
        url: url + "/issues/36",
        linkedWork: work,
        author: reviewer,
        assignees: [],
        assigneeCount: 0,
      },
    ],
  },
};
const choose = {
  status: "choose",
  githubLogin: "admin-fixture",
  githubUserId: 234,
  flowId: randomUUID(),
  incomplete: true,
  omittedBelowWrite: true,
  reason: "permissions",
  candidates: [repo, "northwind/mobile"].map((name, i) => ({
    name,
    repositoryId: i + 1,
    role: "admin",
    visibility: "private",
    accountType: "Organization",
    accountId: 1,
    installationId: 2,
  })),
};
async function create(page: Page, path: string, input: object) {
  const response = await page.request.post(path, {
    headers,
    data: { ...input, creationKey: randomUUID() },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).data.id as string;
}
async function capture(page: Page, name: string) {
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    if (
      [
        "pull-requests",
        "commits",
        "branches",
        "issues",
        "details",
        "link-work",
        "confirmation",
        "saving",
        "not-confirmed",
        "missing-link",
        "signed-out",
        "denied",
        "connection-focus",
        "archive-focus",
        "archive-waiting",
        "archive-result",
        "archive-unconfirmed",
        "archive-write",
        "branch-pair",
        "branch-picker",
        "branch-filter",
        "branch-result",
        "branch-task",
        "branch-session",
        "invisible-branch",
        "pasted-branch",
        "conflict",
      ].includes(name) ||
      name.startsWith("history-")
    ) {
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(async () => {
          const transitions = document
            .getAnimations()
            .filter((animation) => animation instanceof CSSTransition);
          await Promise.allSettled(transitions.map((animation) => animation.finished));
        });
        await expectNoHorizontalScroll(page);
        await axe(page);
      }
    }
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 920 });
      await expectNoHorizontalScroll(page);
      if (process.env.U2_SHOTS)
        await page.screenshot({
          path: join(process.env.U2_SHOTS, name + "-" + colorScheme + "-" + width + ".png"),
          animations: "disabled",
          fullPage: ![
            "details",
            "link-work",
            "confirmation",
            "saving",
            "not-confirmed",
            "missing-link",
            "conflict",
          ].includes(name),
        });
    }
  }
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 460,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await expectNoHorizontalScroll(page);
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    await expect.poll(() => page.evaluate(() => window.visualViewport?.scale)).toBe(2);
    await expectNoHorizontalScroll(page);
  } finally {
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await session.send("Emulation.clearDeviceMetricsOverride");
    await session.detach();
  }
  await page.setViewportSize({ width: 1440, height: 920 });
}
async function axe(page: Page) {
  const violations = await scanAccessibility(page);
  expect(violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])])).toEqual(
    [],
  );
}
async function fake(page: Page) {
  const f = {
    connection: connected as object,
    flow: { status: "expired" } as object,
    lists: [] as string[],
    checks: [] as string[],
    chosen: [] as object[],
    fail: 0,
    ciFailure: false,
    flows: 0,
    reads: 0,
  };
  await verifiedStatus(page, () => {
    const { status, name } = f.connection as typeof connected;
    return status === "verified" ? name : undefined;
  });
  await page.route("https://github.com/**", (route) => route.abort());
  await page.route("**/github-repository", (route) => {
    f.reads++;
    return route.fulfill({ json: { data: f.connection } });
  });
  await page.route("**/github-repository/flow", (route) => {
    f.flows++;
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      if (body.action === "start")
        return route.fulfill({
          json: {
            data: { authorizeUrl: "https://github.com/login/oauth/authorize?state=synthetic" },
          },
        });
      f.chosen.push(body);
      f.connection = connected;
      return route.fulfill({ json: { data: { state: connected } } });
    }
    return route.fulfill({ json: { data: f.flow } });
  });
  for (const view of Object.keys(pages) as (keyof typeof pages)[]) {
    await page.route("**/github-repository/" + view + "?*", (route) => {
      f.lists.push(view);
      return f.fail
        ? route.fulfill({ status: f.fail, json: { error: {} } })
        : route.fulfill({ json: { data: pages[view] } });
    });
  }
  await page.route("**/github-repository/ci-status?*", (route) => {
    const ids = new URL(route.request().url()).searchParams.get("sha")!;
    f.checks.push(ids);
    return route.fulfill({
      status: f.ciFailure ? 503 : 200,
      json: {
        data: {
          status: "available",
          items: ids.split(",").map((sha) => ({
            sha,
            ci: {
              state: "success",
              counts: { passed: 4, failed: 0, total: 4, skippedOrNeutral: 0, pending: 0 },
            },
          })),
        },
      },
    });
  });
  return f;
}
async function stateChecks(
  page: Page,
  path: string,
  f: Awaited<ReturnType<typeof fake>>,
  owner: boolean,
) {
  const main = page.getByRole("main");
  const controls = main.getByRole("button", {
    name: /^Connect GitHub|Review repository|Disconnect|Check access|Change repository|Start again/,
  });
  const flows = f.flows;
  f.connection = disconnected;
  await page.goto(path);
  const repository = main.getByRole("region", { name: "GitHub App repository" });
  await expect(repository.getByText("Not connected", { exact: true })).toBeVisible();
  if (!owner) await expect(controls).toHaveCount(0);
  else {
    await expect(repository.getByRole("button", { name: "Connect GitHub" })).toBeVisible();
    await page.route(
      "**/github-repository/flow",
      (route) =>
        route.fulfill({
          status: 409,
          json: { error: { details: [{ code: "github_binding_unavailable" }] } },
        }),
      { times: 1 },
    );
    await page.reload();
    await expect(repository).toContainText("GitHub App is not configured");
    await expect(controls).toHaveCount(0);
  }
  for (const [code, text] of Object.entries(loss)) {
    if (!owner && !["owner_changed", "access_denied"].includes(code)) continue;
    f.connection = {
      ...connected,
      status: "access_lost",
      lossReason: code,
      url: null,
      capabilities: { ...capabilities, canCheck: owner && code !== "owner_changed" },
    };
    await page.goto(path);
    await expect(main).toContainText(text);
    await expect(main.getByRole("button", { name: "Check access" })).toHaveCount(
      owner && code !== "owner_changed" ? 1 : 0,
    );
    if (!owner) await expect(controls).toHaveCount(0);
  }
  f.connection = {
    ...connected,
    status: "binding_changed",
    url: null,
    capabilities: { ...capabilities, canCheck: false },
  };
  await page.goto(path);
  await expect(main).toContainText("The configured installation changed");
  f.connection = {
    ...connected,
    capabilities: { ...capabilities, canCheck: owner, pullRequests: "unknown" },
  };
  for (const status of [429, 503]) {
    f.fail = status;
    await page.goto(path);
    await expect(main.getByRole("alert")).toContainText(
      status === 429 ? "limit reached" : "temporarily unavailable",
    );
    await expect(main.getByRole("listitem")).toHaveCount(0);
    await expect(main).toContainText("saved permission is unknown");
  }
  f.fail = 0;
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route(
    "**/github-repository/pull-requests?*",
    async (route) => {
      await wait;
      await route.fulfill({ json: { data: { ...common, items: [] } } });
    },
    { times: 1 },
  );
  await page.goto(path);
  try {
    await expect(main).toContainText("Loading pull requests");
  } finally {
    finish();
  }
  await expect(main).toContainText("No open pull requests.");
  if (!owner) {
    expect(f.flows).toBe(flows);
    return;
  }
  f.connection = disconnected;
  for (const [key, text] of Object.entries(reason)) {
    f.flow = { status: "failed", reason: key };
    await page.goto(path + "?github=failed");
    await expect(main).toContainText(text);
    await expect(page).toHaveURL(path);
  }
  for (const [status, text] of [
    ["pending", "Waiting for GitHub"],
    ["expired", "request expired"],
    ["install_required", "Install GitHub App"],
  ] as const) {
    f.flow = {
      status,
      installUrl: "https://github.com/apps/atlas/installations/new",
      incomplete: false,
    };
    await page.goto(path + "?github=" + (status === "install_required" ? status : "choose"));
    await expect(main).toContainText(text);
    await expect(page).toHaveURL(path);
  }
}
test("Personal GitHub navigation, late responses, CI isolation, keyboard and page filters", async ({
  page,
}) => {
  test.setTimeout(150000);
  const { api, path } = await personalPage(page);
  await create(page, api + "/tasks", {
    title: "Test project navigation",
    type: "FEATURE",
  });
  await page.goto(path);
  await expect(page.getByRole("main")).toContainText("GitHub App is not configured");
  await expect(page.getByRole("button", { name: "Connect GitHub" })).toHaveCount(0);
  const f = await fake(page);
  await expectPageCsp(page, await page.goto(path + "?state=merged&page=51"));
  const main = page.getByRole("main");
  const tab = (name: string) =>
    page.getByRole("navigation", { name: "GitHub views" }).getByRole("link", { name });
  const details = main.getByRole("button", { name: /#84/ });
  await expect(main.getByText("Passed").first()).toBeVisible();
  expect(f.reads).toBe(1);
  expect(f.lists).toEqual(["pull-requests"]);
  expect(f.checks).toEqual([sha]);
  await capture(page, "pull-requests");
  await axe(page);
  await details.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Approved");
  await capture(page, "details");
  await axe(page);
  await page.keyboard.press("Escape");
  await expect(details).toBeFocused();
  await details.press("Enter");
  await dialog.getByRole("button", { name: "Link DevAxis work" }).press("Enter");
  await expect(dialog).toContainText("Test project navigation");
  await page.keyboard.press("Escape");
  await expect(details).toBeFocused();
  await main.getByRole("button", { name: "Manage links" }).press("Enter");
  await expect(dialog).toContainText("Test project navigation");
  await capture(page, "link-work");
  await axe(page);
  await page.keyboard.press("Escape");
  await main.getByLabel("Search this page").fill("missing");
  await expect(main).toContainText("No matches");
  function gate() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  const held = gate(),
    release = gate();
  await page.route(
    "**/github-repository/issues?*",
    async (route) => {
      held.resolve();
      await release.promise;
      await route.fulfill({ json: { data: pages.issues } });
    },
    { times: 1 },
  );
  await tab("Issues").press("Enter");
  await held.promise;
  await expect(main).toContainText("Loading issues");
  await tab("Commits").press("Enter");
  await expect(main).toContainText(commit.subject);
  release.resolve();
  await expect(main.getByLabel("Search this page")).toHaveValue("");
  await expect(main.getByText("Passed")).toHaveCount(2);
  await capture(page, "commits");
  await axe(page);
  await tab("Branches").press("Enter");
  await expect(main).toContainText(branch);
  await capture(page, "branches");
  await axe(page);
  await main.getByRole("button", { name: branch, exact: true }).press("Enter");
  await dialog.getByRole("button", { name: "Open commits" }).press("Enter");
  await expect(main.getByLabel("Commit branch")).toHaveValue(branch);
  expect(new URL(page.url()).searchParams.get("branch")).toBe(branch);
  await expect(main.getByRole("button", { name: commit.subject, exact: true })).toBeVisible();
  await expect.poll(() => f.lists.at(-1)).toBe("commits");
  const beforeBack = f.lists.length;
  await page.goBack();
  await expect(main).toContainText(branch);
  expect(f.lists.slice(beforeBack)).toEqual(["branches"]);
  expect(f.reads).toBe(1);
  await tab("Issues").press("Enter");
  await expect(main).toContainText(issue.title);
  await main.getByLabel("Sort this page").selectOption("title");
  await expect(main.getByRole("listitem").first()).toContainText(issue.title);
  await capture(page, "issues");
  await axe(page);
  f.ciFailure = true;
  await tab("Pull requests").press("Enter");
  await expect(main.getByText("CI unknown")).toHaveCount(2);
  await main.getByLabel("Pull request state").selectOption("closed");
  await page.reload();
  await expect(main.getByLabel("Pull request state")).toHaveValue("closed");
  await expect(details).toBeVisible();
  f.fail = 503;
  await main.getByRole("button", { name: "Reload" }).press("Enter");
  await expect(main.getByRole("alert")).toContainText("temporarily unavailable");
  await expect(details).toHaveCount(0);
  await capture(page, "unavailable");
  await stateChecks(page, path, f, true);
  f.flow = choose;
  await page.goto(path + "?github=choose");
  await expect(main.getByRole("checkbox")).toHaveCount(0);
  await main.getByRole("button", { name: "Connect repository" }).click();
  await expect(details).toBeVisible();
  expect(f.chosen).toEqual([{ action: "choose", repositoryId: 1, flowId: choose.flowId }]);
  await checkPicker(page, path);
  f.flow = { status: "expired" };
  f.connection = disconnected;
  await page.goto(path);
  // The fake GitHub route aborts the same-tab navigation before it leaves Chromium.
  const navigation = page.waitForRequest(
    "https://github.com/login/oauth/authorize?state=synthetic",
  );
  await main.getByRole("button", { name: "Connect GitHub" }).press("Enter");
  expect((await navigation).frame()).toBe(page.mainFrame());
});
async function checkPicker(page: Page, path: string) {
  const long = "שלום" + "ن".repeat(75);
  const hostile = "<img onerror=alert(1)> " + long.repeat(5);
  const main = page.getByRole("main");
  await page.setViewportSize({ width: 320, height: 640 });
  const removals: object[] = [];
  const cursors: (string | null)[] = [];
  const dialog = page.getByRole("dialog");
  await page.route("**/github-repository/pull-requests?*", (route) =>
    route.fulfill({
      json: {
        data: {
          ...common,
          limitReached: true,
          items: [
            {
              ...pr,
              title: hostile,
              author: { ...author, login: long },
              headBranch: long.repeat(8),
              state: "merged",
            },
          ],
        },
      },
    }),
  );
  await page.route("**/pull-request-links/" + task.linkId, (route) => {
    expect(route.request().method()).toBe("DELETE");
    removals.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { id: task.linkId } } });
  });
  await page.goto(path + "?view=pull-requests&page=50&state=closed");
  await expect(main).toContainText("GitHub page limit reached.");
  await expect(main).toContainText(hostile);
  await expect(main.locator("li img")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await main.getByRole("button", { name: "Manage links" }).press("Enter");
  await expect(dialog).toContainText("Only open pull requests");
  await expect(dialog.getByRole("button", { name: "Tasks" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Remove link" }).press("Enter");
  expect(removals).toHaveLength(0);
  await capture(page, "confirmation");
  expect(removals).toHaveLength(0);
  await dialog.getByRole("button", { name: "Confirm remove" }).press("Enter");
  await expect(dialog.getByRole("button", { name: /Confirm remove|Removing/ })).toHaveCount(0);
  expect(removals).toEqual([{ revision: task.revision }]);
  await expect(dialog.getByRole("status")).toHaveText("Link removed.");
  await expect(dialog.getByRole("status")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(main.getByRole("button", { name: "Back to first page" })).toBeFocused();
  const items = ["First", "Second", "Third", "Fourth"].map((title) => ({
    ...task,
    id: randomUUID(),
    title,
  }));
  await page.route(/\/api\/v1\/workspaces\/[^/]+\/projects\/[^/]+\/tasks(?:\?.*)?$/, (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    cursors.push(cursor);
    return route.fulfill({
      json: {
        data: cursor ? items.slice(1) : items.slice(0, 1),
        pagination: { nextCursor: cursor ? null : "second" },
      },
    });
  });
  const errors = ["attachment_exists", "attachment_limit", "github_attachment_unavailable"];
  await page.route("**/github-attachments", (route) =>
    route.fulfill({ status: 409, json: { error: { details: [{ code: errors.shift() }] } } }),
  );
  await page.goto(path + "?view=issues");
  await expect(main).toContainText(issue.title);
  expect(cursors).toEqual([]);
  const messages = ["Already linked.", "Limit reached.", "GitHub item is no longer available."];
  const expectedCursors: (string | null)[] = [];
  for (const [index, text] of messages.entries()) {
    await main.getByRole("button", { name: "Link work", exact: true }).press("Enter");
    await expect(dialog).toContainText("First");
    expectedCursors.push(null);
    expect(cursors).toEqual(expectedCursors);
    const next = dialog.getByRole("button", { name: "Next" });
    await expect(next).toBeEnabled();
    await next.press("Enter");
    await expect(dialog).toContainText("Second");
    expectedCursors.push("second");
    expect(cursors).toEqual(expectedCursors);
    await dialog.getByRole("button", { name: "Link task" }).nth(index).press("Enter");
    await expect(dialog.getByRole("alert")).toContainText(text);
    await expect(dialog).toContainText(items[index + 1]!.title);
    await expect(dialog.getByRole("button")).toHaveText(["Close"]);
    await page.keyboard.press("Escape");
  }
  expect(cursors).toEqual([null, "second", null, "second", null, "second"]);
  expect(errors).toEqual([]);
}

test("Team choice, consent, Member visibility, revoked assignment and ownership transfer", async ({
  page,
  browser,
}) => {
  test.setTimeout(180000);
  await signUp(page, E2E_USERS.githubOwner);
  const personal = (await (await page.request.get("/api/v1/workspaces")).json()).data[0].id;
  const workspace = await create(page, "/api/v1/workspaces", { name: "Northwind" });
  const base = "/api/v1/workspaces/" + workspace;
  const id = await create(page, base + "/projects", { name: "Atlas" });
  const api = base + "/projects/" + id;
  const project = api.replace("/api/v1", "/app");
  const path = project + "/github";
  const taskId = await create(page, api + "/tasks", {
    title: "Check navigation labels",
    type: "FEATURE",
  });
  await page.goto(project);
  await page.getByRole("button", { name: "Start timer" }).click();
  await expect(page.getByRole("button", { name: "Stop timer" })).toBeVisible();
  await ageGitHubE2eTimer(id, "githubOwner");
  await page.getByRole("button", { name: "Stop timer" }).click();
  await expect(page.getByRole("button", { name: "Start timer" })).toBeVisible();
  const hidden = (await (await page.request.get(api + "/completed-timer-sessions")).json()).data[0]
    .id;
  expect(hidden).toBeTruthy();
  const f = await fake(page);
  f.connection = disconnected;
  await page.goto(path);
  await expect(page.getByRole("button", { name: "Connect GitHub" })).toBeVisible();
  await capture(page, "not-connected");
  await stateChecks(page, path, f, true);
  f.flow = choose;
  await page.goto(path + "?github=choose");
  const consent = page.getByRole("checkbox", { name: GITHUB_TEAM_SHARING.text });
  await expect(consent).not.toBeChecked();
  const connect = page.getByRole("button", { name: "Connect repository" });
  await expect(connect).toBeDisabled();
  await expect(page.getByText("Some repositories need more access.")).toBeVisible();
  await expect(page.getByText("The repository list is incomplete.")).toBeVisible();
  await expect(page).toHaveURL(path);
  await capture(page, "choose");
  await axe(page);
  await consent.check();
  await page.getByLabel("Repository", { exact: true }).selectOption("2");
  await expect(consent).not.toBeChecked();
  await expect(connect).toBeDisabled();
  expect(f.chosen).toHaveLength(0);
  await consent.check();
  await connect.press("Enter");
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  expect(f.chosen).toEqual([
    {
      action: "choose",
      repositoryId: 2,
      flowId: choose.flowId,
      sharing: { confirmed: true, version: 1 },
    },
  ]);
  f.connection = {
    ...connected,
    status: "access_lost",
    lossReason: "installation_suspended",
    url: null,
  };
  await page.reload();
  await expect(page.getByText("Access lost")).toBeVisible();
  await capture(page, "access-lost");
  const context = await browser.newContext({ baseURL: BASE_URL });
  try {
    const member = await context.newPage();
    const violations: string[] = [];
    member.on("console", (message) => {
      if (/content security policy/i.test(message.text())) violations.push(message.text());
    });
    await member.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (event) =>
        console.error("Content Security Policy violation", event.violatedDirective),
      );
    });
    await signUp(member, E2E_USERS.githubMember);
    const email = E2E_USERS.githubMember.email;
    const verify = "/api/v1/account/email-verification";
    expect(
      (await member.request.post(verify, { headers, data: { action: "request" } })).status(),
    ).toBe(200);
    expect(
      (
        await member.request.post(verify, {
          headers,
          data: { action: "confirm", code: await capturedMail("invitation", email) },
        })
      ).status(),
    ).toBe(200);
    const invite = await page.request.post(base + "/invitations", { headers, data: { email } });
    expect(invite.status()).toBe(201);
    expect(
      (
        await member.request.post("/api/v1/team-invitations", {
          headers,
          data: { invitationId: (await invite.json()).data.id },
        })
      ).status(),
    ).toBe(200);
    const { userId, membershipVersion } = (
      await (await page.request.get(base + "/members")).json()
    ).data.find((item: { role: string }) => item.role === "MEMBER");
    const noScripts = await browser.newContext({
      javaScriptEnabled: false,
      storageState: await context.storageState(),
      baseURL: BASE_URL,
    });
    try {
      const off = await noScripts.newPage();
      const replies = [];
      for (const workspaceId of [personal, randomUUID()]) {
        const response = await off.goto(path.replace(workspace, workspaceId));
        const notice = off.locator('noscript [data-slot="alert"]');
        await expect(notice).toBeVisible();
        await expect(notice).toHaveText("Enable JavaScript to use DevAxis.");
        const text = (await off.locator("body").innerText())
          .replace(/^Skip to main content/, "")
          .trim();
        expect(text).toBe("Enable JavaScript to use DevAxis.");
        replies.push([response?.status(), text]);
      }
      expect(replies[0]).toEqual(replies[1]);
    } finally {
      await noScripts.close();
    }
    const other = await fake(member);
    await stateChecks(member, path, other, false);
    const received: string[] = [];
    member.on("response", (response) => {
      if (response.url().includes("/api/v1/") || response.url().includes("/app/workspaces/"))
        void response
          .text()
          .then((text) => received.push(text))
          .catch(() => {});
    });
    await member.route("**/github-repository/pull-requests?*", (route) =>
      other.fail
        ? route.fallback()
        : route.fulfill({
            json: {
              data: {
                ...common,
                items: [
                  { ...pr, linkedWork: { ...linkedWork, tasks: [{ ...task, canRemove: false }] } },
                ],
              },
            },
          }),
    );
    await member.goto(path + "?github=choose");
    await expect(member.getByText("Passed")).toBeVisible();
    await expect(
      member.getByRole("button", {
        name: /^Check access|Disconnect|Change repository|Connect GitHub/,
      }),
    ).toHaveCount(0);
    await capture(member, "member");
    await axe(member);
    const manage = member.getByRole("button", { name: "Manage links" });
    await manage.press("Enter");
    const dialog = member.getByRole("dialog");
    await expect(dialog).toContainText(task.title);
    await expect(dialog).toContainText("No tasks available");
    await expect(dialog.getByRole("button", { name: "Remove link" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Completed sessions" }).click();
    await expect(dialog).toContainText("No completed sessions available");
    const body = await member.content();
    expect(received.some((text) => text.includes("hasMoreSessions"))).toBe(true);
    for (const secret of [hidden, choose.githubLogin, E2E_USERS.githubOwner.email]) {
      expect(body.includes(secret)).toBe(false);
      expect(received.some((text) => text.includes(secret))).toBe(false);
    }
    await member.keyboard.press("Escape");
    await expect(manage).toBeFocused();
    const assign = async (value: string | null) =>
      expect(
        (
          await page.request.patch(api + "/tasks/" + taskId + "/assignee", {
            headers,
            data: { userId: value },
          })
        ).status(),
      ).toBe(200);
    await assign(userId);
    await stateChecks(member, path, other, false);
    other.connection = connected;
    await member.goto(path);
    await manage.click();
    const add = dialog.getByRole("button", { name: "Link task" });
    await expect(add).toBeVisible();
    await assign(null);
    let saves = 0;
    let refreshed = 0;
    member.on("request", (r) => {
      if (r.url().endsWith("/from-github")) saves++;
      if (r.url().includes("/github-repository/pull-requests?")) refreshed++;
    });
    await add.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    await expect(dialog.getByRole("alert")).toContainText("no longer allowed");
    expect(saves).toBe(1);
    await expect(dialog.getByRole("button")).toHaveText(["Close"]);
    expect(refreshed).toBe(0);
    await member.keyboard.press("Escape");
    await expect.poll(() => refreshed).toBe(1);
    expect(
      (
        await page.request.patch(base + "/members", {
          headers,
          data: { userId, membershipVersion },
        })
      ).status(),
    ).toBe(200);
    other.connection = {
      ...connected,
      status: "access_lost",
      lossReason: "owner_changed",
      capabilities: { ...capabilities, canCheck: false },
      url: null,
    };
    await member.goto(path);
    await expect(member.getByText(/new Owner must disconnect/)).toBeVisible();
    await expect(member.getByRole("button", { name: "Disconnect", exact: true })).toBeVisible();
    await expect(member.getByRole("button", { name: "Check access" })).toHaveCount(0);
    await stateChecks(member, path, other, true);
    expect(violations).toEqual([]);
  } finally {
    await context.close();
  }
});

async function prepareGitHubWorkspace(page: Page) {
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
  await signUp(page, E2E_USERS.githubPullRequests);
  // Leave Overview before the fixture changes the workspace ID that its requests use.
  await page.goto("about:blank");
  await bindE2eGitHubPullRequestWorkspace();
  return (await (await page.request.get("/api/v1/workspaces")).json()).data[0].id;
}

test("Branch attachments on task and session survive disconnect and allow offline removal", async ({
  page,
}) => {
  const workspace = await prepareGitHubWorkspace(page);
  const api = "/api/v1/workspaces/" + workspace + "/projects";
  const id = await create(page, api, { name: "Attachment history" });
  const project = api.replace("/api/v1", "/app") + "/" + id;
  const taskId = await create(page, api + "/" + id + "/tasks", {
    title: "Attachment test",
    type: "FEATURE",
  });
  await seedGitHubRepository(id, true);
  await page.goto(project + "/time-entries");
  await page.getByRole("button", { name: "Start timer" }).click();
  const stop = page.getByRole("button", { name: "Stop timer" });
  await expect(stop).toBeVisible();
  await ageGitHubE2eTimer(id);
  await stop.click();
  await expect(page.getByText(/^Stopped /)).toBeVisible();
  const sessionId = (
    await (await page.request.get(api + "/" + id + "/completed-timer-sessions")).json()
  ).data[0].id;
  await seedBranchAttachment(id, { sessionId }, "\u200B" + branch + "/👩🏽‍💻", sha);
  await seedBranchAttachment(id, { taskId }, "\u200B" + branch + "/👩🏽‍💻", sha);
  const paths = [project + "/tasks/" + taskId, project + "/time-entries"];
  let opens = 0;
  await page.route("**/github-attachments/*", (route) => {
    if (route.request().method() === "GET") {
      opens++;
      return route.abort();
    }
    return route.continue();
  });
  for (const path of paths) {
    await page.goto(path);
    await expect(page.getByText(sha)).toBeVisible();
    await expect(page.getByText(/If someone deletes the branch/)).toBeVisible();
    await expect(page.getByRole("main")).toContainText("\\u{200B}" + branch + "/👩🏽\\u{200D}💻");
    await capture(page, path.endsWith("time-entries") ? "branch-session" : "branch-task");
    const open = page.getByRole("link", { name: /Open Synthetic\/Repo/ });
    await expect(open).toHaveAttribute("referrerpolicy", "no-referrer");
    await expect(open).toHaveAttribute("href", /github-attachments\/[a-f0-9-]+$/);
  }
  expect(opens).toBe(0);
  await page.route("**/github-repository/pull-requests?*", (route) =>
    route.fulfill({ json: { data: { ...common, items: [] } } }),
  );
  await page.goto(project);
  const summary = page.getByRole("main").locator("header:not(.page-head)").first();
  await expect(summary).toContainText("Synthetic/Repo");
  const documentId = await page.evaluate(() => performance.timeOrigin);
  await projectTab(page, "GitHub").click();
  const bar = page.locator(".connection-status summary").first();
  await expect(bar).toContainText("Unknown");
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page.getByRole("button", { name: "Confirm disconnect" }).click();
  await expect(page.getByText("Not connected", { exact: true })).toBeVisible();
  await expect(bar).toContainText("Not connected");
  await page.goBack();
  await expect(page).toHaveURL(project);
  await expect(summary).toContainText("Not connected");
  await expect(summary).not.toContainText("Synthetic/Repo");
  expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(documentId);
  for (const path of paths) {
    await page.goto(path);
    await expect(page.getByText(sha)).toBeVisible();
    await expect(page.getByRole("link", { name: /Open Synthetic\/Repo/ })).toHaveCount(0);
    const attempts: string[] = [];
    const send = hold();
    await page.route(
      "**/github-attachments/*",
      async (route) => {
        expect(route.request().method()).toBe("DELETE");
        attempts.push(route.request().url());
        await send.wait;
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        if (attempts.length === 1) return route.abort();
        return route.fulfill({ response });
      },
      { times: 2 },
    );
    await page.getByRole("button", { name: "Remove attachment" }).click();
    expect(attempts).toHaveLength(0);
    await page.getByRole("button", { name: "Confirm remove" }).click();
    await saving(page);
    send.release();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Not confirmed");
    await page.getByRole("dialog").getByRole("button", { name: "Retry" }).click();
    await expect.poll(() => attempts.length).toBe(2);
    expect(attempts[0]).toBe(attempts[1]);
    await expect(page.getByRole("dialog").getByRole("status")).toHaveText("Link removed.");
    await expect(page.getByText(sha)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText(sha)).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "GitHub attachments" })).toBeFocused();
    await page.reload();
    await expect(page.getByText("No saved attachments.")).toBeVisible();
  }
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
});

async function personalPage(page: Page) {
  await deleteE2eUsers([E2E_USERS.githubPersonal.email]);
  await signUp(page, E2E_USERS.githubPersonal);
  const workspace = (await (await page.request.get("/api/v1/workspaces")).json()).data[0].id;
  const base = "/api/v1/workspaces/" + workspace + "/projects";
  const api = base + "/" + (await create(page, base, { name: "Atlas" }));
  const project = api.replace("/api/v1", "/app");
  const path = project + "/github";
  return { api, path, project };
}

async function checkPilot(id: string, lose: boolean) {
  await withTestDatabase(async (db) => {
    await db.query(
      'UPDATE "ProjectGitHubRepository" SET revision=revision+1, "accessLost"=$2, url=$3, "verifiedAt"=now() WHERE "projectId"=$1',
      [id, lose, lose ? null : "https://github.com/Synthetic/Repo"],
    );
  });
}

test("Access loss updates only the open project and keeps an open GitHub dialog", async ({
  page,
}) => {
  const workspace = await prepareGitHubWorkspace(page);
  const api = "/api/v1/workspaces/" + workspace + "/projects";
  const id = await create(page, api, { name: "Harbour" });
  await seedGitHubRepository(id, true);
  const directory = api.replace("/api/v1", "/app");
  const project = directory + "/" + id;
  for (const view of ["pull-requests", "commits", "issues"] as const)
    await page.route("**/github-repository/" + view + "?*", (route) =>
      route.fulfill({ json: { data: pages[view] } }),
    );
  const bar = page.locator(".connection-status summary").first();
  const header = page.getByText("GitHub · Access lost");
  for (const path of [project + "/settings", project, "/app"]) {
    await checkPilot(id, false);
    await page.goto(path);
    await expect(bar).toContainText("Unknown");
    const recent = page.getByRole("list", { name: "Recent projects" });
    if (path === "/app") await expect(recent).toContainText("Synthetic/Repo");
    else await expect(page.getByText("GitHub · Connected")).toBeVisible();
    if (path === project)
      await expect(page.getByRole("heading", { name: "Recent commits" })).toBeVisible();
    await checkPilot(id, true);
    await bar.press("Enter");
    await expect(bar).toContainText("1 problem");
    if (path === "/app") await expect(recent).toContainText("Synthetic/Repo");
    else await expect(header).toBeVisible();
    if (path === project)
      await expect(page.getByRole("heading", { name: "Recent commits" })).toHaveCount(0);
  }
  await checkPilot(id, false);
  await page.goto(project + "/github");
  await expect(bar).toContainText("Unknown");
  await page.getByRole("button", { name: /#84/ }).press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Approved");
  await checkPilot(id, true);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(header).toBeVisible();
  await expect(dialog).toContainText("Approved");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel("Search this page")).toHaveCount(0);
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
});

for (const first of ["hidden", "late", "failed", "lost reply"]) {
  test("Disconnect reaches both the project and the bar after " + first, async ({ page }) => {
    const workspace = await prepareGitHubWorkspace(page);
    const api = "/api/v1/workspaces/" + workspace + "/projects";
    const id = await create(page, api, { name: "Harbour" });
    await seedGitHubRepository(id, true);
    const path = api.replace("/api/v1", "/app") + "/" + id + "/github";
    const tab = first === "lost reply" ? page : await page.context().newPage();
    await page
      .context()
      .route("**/github-repository/pull-requests?*", (route) =>
        route.fulfill({ json: { data: pages["pull-requests"] } }),
      );
    await page
      .context()
      .route("**/github-repository/flow", (route) =>
        route.fulfill({ json: { data: { status: "expired" } } }),
      );
    const gate = hold();
    let reads = 0;
    await tab.route("**/api/v1/connection-status?*", async (route) => {
      if (++reads === 1) {
        if (first === "failed") return route.abort();
        if (first === "late") await gate.wait;
      }
      return route.continue();
    });
    if (first === "hidden")
      await tab.addInitScript(() =>
        Object.defineProperty(document, "hidden", { configurable: true, value: true }),
      );
    await tab.goto(path);
    const bar = tab.locator(".connection-status summary").first();
    const pull = tab.getByRole("button", { name: /#84/ });
    await expect(pull).toBeVisible();
    if (first !== "hidden") await expect.poll(() => reads).toBe(1);
    if (first === "failed" || first === "lost reply") await expect(bar).toContainText("Unknown");
    if (tab !== page) await page.goto(path);
    else
      await page.route(
        "**/github-repository",
        async (route) => {
          expect(route.request().postDataJSON().action).toBe("disconnect");
          expect((await route.fetch()).ok()).toBe(true);
          await route.abort();
        },
        { times: 1 },
      );
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await page.getByRole("button", { name: "Confirm disconnect" }).click();
    if (first === "lost reply") {
      const reload = page.getByRole("button", { name: "Reload connection" });
      await expect(reload).toBeVisible();
      expect(reads).toBe(1);
      await reload.click();
    } else {
      await expect(
        page.getByText("GitHub · Not connected").filter({ visible: true }),
      ).toBeVisible();
      await expect(pull).toBeVisible();
      if (first === "hidden") expect(reads).toBe(0);
      if (first === "late") gate.release();
      else
        await tab.evaluate(() => {
          Object.defineProperty(document, "hidden", { value: false });
          document.dispatchEvent(new Event("visibilitychange"));
        });
    }
    await expect(bar).toContainText("Not connected");
    await expect(tab.getByText("GitHub · Not connected").filter({ visible: true })).toBeVisible();
    await expect(pull).toHaveCount(0);
    const panel = tab.getByRole("region", { name: "GitHub App repository" });
    await expect(panel).toContainText("Not connected");
    await expect(panel.getByRole("link")).toHaveCount(0);
    expect(reads).toBe(first === "failed" || first === "lost reply" ? 2 : 1);
    if (tab !== page) await tab.close();
    await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
  });
}

test("A late first repository reply cannot restore a disconnected project", async ({ page }) => {
  const workspace = await prepareGitHubWorkspace(page);
  const api = "/api/v1/workspaces/" + workspace + "/projects";
  const id = await create(page, api, { name: "Harbour" });
  await seedGitHubRepository(id, true);
  const repo = api + "/" + id + "/github-repository";
  const disconnected = hold();
  const late = hold();
  const reads: string[] = [];
  await page.route(repo, async (route) => {
    reads.push("page");
    if (reads.length > 1) return route.continue();
    const response = await route.fetch();
    expect((await response.json()).data.status).toBe("verified");
    const result = await page.request.post(repo, {
      headers,
      data: { action: "disconnect", revision: 1 },
    });
    expect(result.status()).toBe(200);
    disconnected.release();
    await late.wait;
    await route.fulfill({ response });
  });
  await page.route("**/api/v1/connection-status?*", async (route) => {
    await disconnected.wait;
    reads.push("bar");
    await route.continue();
  });
  await page.route(repo + "/pull-requests?*", (route) =>
    route.fulfill({ json: { data: pages["pull-requests"] } }),
  );
  await page.route(repo + "/flow", (route) =>
    route.fulfill({ json: { data: { status: "expired" } } }),
  );
  await page.goto(api.replace("/api/v1", "/app") + "/" + id + "/github");
  const bar = page.locator(".connection-status summary").first();
  await expect(bar).toContainText("Not connected");
  late.release();
  const panel = page.getByRole("region", { name: "GitHub App repository" });
  await expect(panel).toContainText("Not connected");
  await expect(bar).toContainText("Not connected");
  await expect(page.getByRole("button", { name: /#84/ })).toHaveCount(0);
  expect(reads).toEqual(["page", "bar", "bar", "page"]);
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
});

test("A minute on project Overview keeps the focused project link after access loss", async ({
  page,
}) => {
  const workspace = await prepareGitHubWorkspace(page);
  const api = "/api/v1/workspaces/" + workspace + "/projects";
  const id = await create(page, api, { name: "Harbour" });
  await seedGitHubRepository(id, true);
  const project = api.replace("/api/v1", "/app") + "/" + id;
  for (const view of ["pull-requests", "commits", "issues"] as const)
    await page.route("**/github-repository/" + view + "?*", (route) =>
      route.fulfill({ json: { data: pages[view] } }),
    );
  await page.clock.install();
  await page.goto(project);
  await expect(page.getByRole("heading", { name: "Recent commits" })).toBeVisible();
  await page.locator(".connection-status summary").first().press("Enter");
  const link = page.getByRole("group", { name: "GitHub connections" }).getByRole("link");
  await link.focus();
  let reads = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/connection-status?")) reads++;
  });
  await checkPilot(id, true);
  await page.clock.fastForward(60000);
  await expect(page.getByText("GitHub · Access lost")).toBeVisible();
  await expect(page.getByText("Access to this repository was lost.")).toBeVisible();
  await expect(link).toBeFocused();
  expect(reads).toBe(1);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(project + "/github");
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
});

test("Projects keeps all search results and never sends a one-letter search after a status change", async ({
  page,
}) => {
  const workspace = await prepareGitHubWorkspace(page);
  const api = "/api/v1/workspaces/" + workspace + "/projects";
  const id = await create(page, api, { name: "Harbour" });
  await seedGitHubRepository(id, true);
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId","creationKey",name,"updatedAt")
      SELECT gen_random_uuid(),$1,gen_random_uuid(),'Harbour '||i,now()-interval '1 day'
      FROM generate_series(1,13) i`,
      [workspace],
    );
  });
  await page.goto(api.replace("/api/v1", "/app"));
  const bar = page.locator(".connection-status summary").first();
  await expect(bar).toContainText("Unknown");
  const search = page.getByRole("searchbox");
  const results = page.waitForResponse(
    (response) =>
      response.url().endsWith("/projects/search") &&
      response.request().postDataJSON().text === "Harbour",
  );
  await search.fill("Harbour");
  await results;
  const rows = page.getByRole("list", { name: "Projects" }).getByRole("listitem");
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(rows).toHaveCount(14);
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/projects/search")) requests.push(r.postDataJSON().text);
  });
  for (const lose of [true, false]) {
    if (!lose) {
      await search.fill("X");
      await expect(page.getByRole("main")).toContainText("Enter 2 to 100");
    }
    await checkPilot(id, lose);
    await bar.press("Enter");
    await expect(bar).toContainText(lose ? "1 problem" : "Unknown");
    await page.keyboard.press("Escape");
    // Allow the directory search delay to expire.
    await page.waitForTimeout(400);
    if (lose) await expect(rows).toHaveCount(14);
    else await expect(page.getByRole("main")).toContainText("Enter 2 to 100");
    expect(requests).toEqual([]);
  }
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
});

test("A newer check leaves typing and the open issue dialog on the same list", async ({ page }) => {
  const { path, project } = await personalPage(page);
  const f = await fake(page);
  let checks = 0,
    reads = 0,
    linked = false;
  await page.route("**/api/v1/connection-status?*", (route) => {
    const row = {
      workspaceId: project.split("/")[3],
      projectId: project.split("/").at(-1),
      repositoryName: repo,
      state: "works",
      reason: null,
      verifiedAt: new Date(Date.parse(date) + ++checks * 1000).toISOString(),
    };
    return route.fulfill({
      json: {
        data: {
          github: { total: 1, unknown: 0, problems: 0, connections: [row] },
          herdr: { total: 0, online: 0, devices: [] },
        },
      },
    });
  });
  await page.route("**/github-repository/issues?*", (route) => {
    reads++;
    return route.fulfill({
      json: { data: { ...common, items: [{ ...issue, linkedWork: linked ? work : linkedWork }] } },
    });
  });
  await page.route("**/tasks", (route) => route.fulfill({ json: { data: [task] } }));
  await page.route("**/github-attachments", (route) => {
    linked = true;
    return route.fulfill({ status: 201, json: { data: { id: task.linkId } } });
  });
  await page.clock.install();
  await page.goto(path + "?view=issues");
  const bar = page.locator(".connection-status summary").first();
  await expect(bar).toContainText("Connected");
  async function check() {
    const response = page.waitForResponse("**/api/v1/connection-status?*");
    await page.clock.fastForward(60000);
    await response;
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  }
  const filter = page.getByLabel("DevAxis work filter");
  const sort = page.getByLabel("Sort this page");
  const search = page.getByLabel("Search this page");
  await filter.selectOption("linked");
  await sort.selectOption("title");
  await search.fill("sea");
  await check();
  await expect(search).toBeFocused();
  await page.keyboard.type("rch");
  await expect(search).toHaveValue("search");
  await expect(filter).toHaveValue("linked");
  await expect(sort).toHaveValue("title");
  await filter.selectOption("");
  await page.getByRole("button", { name: "Link work", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "Link task" })).toBeVisible();
  await check();
  await dialog.getByRole("button", { name: "Link task" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Saved.");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("button", { name: "Manage links" })).toBeVisible();
  expect([checks, f.reads, reads]).toEqual([3, 1, 2]);
});

test("Check now keeps a successful list and removes it when access is lost", async ({ page }) => {
  const workspace = await prepareGitHubWorkspace(page);
  const api = "/api/v1/workspaces/" + workspace + "/projects";
  const id = await create(page, api, { name: "Harbour" });
  await seedGitHubRepository(id, true);
  const repo = api + "/" + id + "/github-repository";
  let lists = 0,
    reads = 0,
    statuses = 0,
    lose = false;
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/connection-status?")) statuses++;
  });
  await page.route("**/github-repository/pull-requests?*", (route) => {
    lists++;
    return route.fulfill({ json: { data: pages["pull-requests"] } });
  });
  await page.route(repo, async (route) => {
    if (route.request().method() === "GET") {
      reads++;
      return route.continue();
    }
    expect(route.request().postDataJSON().action).toBe("check");
    await checkPilot(id, lose);
    const state = (await (await page.request.get(repo)).json()).data;
    await route.fulfill({ json: { data: { state } } });
  });
  await page.goto(api.replace("/api/v1", "/app") + "/" + id + "/github");
  const bar = page.locator(".connection-status summary").first();
  const search = page.getByLabel("Search this page");
  await search.fill("Search");
  const panel = page.getByRole("region", { name: "GitHub App repository" });
  await panel.getByRole("button", { name: "Disconnect" }).click();
  const check = page.getByRole("button", { name: "Check now" });
  for (lose of [false, true]) {
    await bar.press("Enter");
    await expect(check).toBeEnabled();
    // The bar can already show Unknown before the check starts.
    const answer = page.waitForResponse(
      (response) => response.url().endsWith(repo) && response.request().method() === "POST",
    );
    const refresh = page.waitForResponse("**/api/v1/connection-status?*");
    await check.click();
    expect((await answer).ok()).toBe(true);
    expect((await refresh).ok()).toBe(true);
    await expect(bar).toContainText(lose ? "1 problem" : "Unknown");
    if (lose) await expect(check).toHaveCount(0);
    else await expect(check).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect.poll(() => reads).toBe(lose ? 4 : 2);
    if (!lose) {
      await expect(panel.getByRole("button", { name: "Confirm disconnect" })).toBeVisible();
      expect(lists).toBe(1);
      await expect(search).toHaveValue("Search");
    }
  }
  await expect(panel).toContainText("Access lost");
  await expect(page.getByText("GitHub · Access lost")).toBeVisible();
  await expect(panel.getByRole("link")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /#84/ })).toHaveCount(0);
  expect([lists, statuses]).toEqual([1, 5]);
  await expect(panel.getByRole("button", { name: "Confirm disconnect" })).toHaveCount(0);
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
});

test("Checks the connection once after a definite list failure and keeps CI separate", async ({
  page,
  browser,
}) => {
  const { path } = await personalPage(page);
  const f = await fake(page);
  const main = page.getByRole("main");
  const bar = page.locator(".connection-status summary").first();
  let statuses = 0,
    missing = false;
  await page.route("**/api/v1/connection-status?*", (route) => {
    statuses++;
    const lost = "status" in f.connection && f.connection.status === "access_lost";
    return route.fulfill({
      json: {
        data: {
          github: { total: 1, unknown: 0, problems: Number(lost || missing), connections: [] },
          herdr: { total: 0, online: 0, devices: [] },
        },
      },
    });
  });
  const list = "**/github-repository/pull-requests?*";
  const fail = (code: string) =>
    page.route(
      list,
      (route) => route.fulfill({ status: 409, json: { error: { details: [{ code }] } } }),
      { times: 1 },
    );
  f.ciFailure = true;
  await page.goto(path);
  await expect(main.getByText("CI unknown")).toHaveCount(2);
  expect(f.reads).toBe(1);
  f.fail = 503;
  await main.getByRole("button", { name: "Reload" }).click();
  await expect(main.getByRole("alert")).toContainText("temporarily unavailable");
  expect(f.reads).toBe(1);
  f.fail = 0;
  const retry = main.getByRole("button", { name: "Retry", exact: true });
  await fail("github_binding_unavailable");
  await retry.click();
  await expect(main.getByRole("alert")).toHaveText("This GitHub connection is unavailable.");
  expect(f.reads).toBe(2);
  expect(f.lists).toHaveLength(2);
  await expect(bar).toContainText("Connected");
  expect(statuses).toBe(2);
  missing = true;
  await fail("github_pr_permission");
  await retry.click();
  await expect(main.getByRole("alert")).toContainText("Pull requests: Read-only permission");
  await expect(bar).toContainText("1 problem");
  expect([f.reads, statuses]).toEqual([2, 3]);
  missing = false;
  f.connection = { ...connected, revision: 5 };
  await fail("github_revision");
  const revised = page.waitForRequest((r) => r.url().includes("/pull-requests?revision=5"));
  await retry.click();
  await revised;
  await expect(main.getByText("CI unknown")).toHaveCount(2);
  expect(f.reads).toBe(3);
  await expect.poll(() => statuses).toBe(4);
  await expect(bar).toContainText("Connected");
  f.connection = {
    ...connected,
    revision: 6,
    status: "access_lost",
    lossReason: "repository_deleted",
    url: null,
  };
  await fail("github_pr_access_lost");
  await main.getByRole("button", { name: "Reload" }).click();
  await expect(main).toContainText("The repository was deleted.");
  await expect(main.getByText("Connected", { exact: true })).toHaveCount(0);
  await expect(main.getByRole("link", { name: repo })).toHaveCount(0);
  await expect(main.getByRole("list")).toHaveCount(0);
  expect(f.reads).toBe(4);
  await expect(bar).toContainText("1 problem");
  expect(statuses).toBe(5);
  await capture(page, "confirmed-loss");
  expect(f.reads).toBe(4);
  f.connection = { ...connected, canVerify: true, capabilities: undefined };
  const calls = f.checks.length;
  await page.reload();
  await expect(main.getByText("CI unknown")).toHaveCount(2);
  expect(f.checks).toHaveLength(calls);
  const noScript = await browser.newContext({
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  });
  try {
    const off = await noScript.newPage();
    await off.goto(BASE_URL + path);
    await expect(off.getByText("Enable JavaScript to use GitHub.")).toBeVisible();
    await expect(off.getByRole("navigation").first()).toBeVisible();
    expect(await off.locator("body").innerText()).not.toContain("Loading");
    if (process.env.U2_SHOTS)
      await off.screenshot({
        path: join(process.env.U2_SHOTS, "without-scripts.png"),
        fullPage: true,
      });
  } finally {
    await noScript.close();
  }
});

test("Ignores authorization after leaving the page or restoring it from cache", async ({
  page,
}) => {
  const { path, project } = await personalPage(page);
  const f = await fake(page);
  f.connection = disconnected;
  const navigations: string[] = [];
  page.on("request", (r) => {
    if (r.url().startsWith("https://github.com/")) navigations.push(r.url());
  });
  for (const leave of [true, false]) {
    await page.goto(path);
    const start = page.getByRole("button", { name: "Connect GitHub" });
    await expect(start).toBeVisible();
    let release!: () => void;
    const wait = new Promise<void>((r) => {
      release = r;
    });
    let finished!: () => void;
    const done = new Promise<void>((r) => {
      finished = r;
    });
    await page.route(
      "**/github-repository/flow",
      async (route) => {
        await wait;
        await route.fulfill({
          json: { data: { authorizeUrl: "https://github.com/login/oauth/authorize?state=late" } },
        });
        finished();
      },
      { times: 1 },
    );
    const started = page.waitForRequest((r) => r.url().endsWith("/flow") && r.method() === "POST");
    await start.click();
    await started;
    if (leave) {
      await projectTab(page, "Overview").click();
      await expect(page).toHaveURL(project);
    } else {
      await page.evaluate(() => {
        window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      });
      await expect(start).toBeVisible();
    }
    release();
    await done;
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(navigations).toEqual([]);
  }
});

test("Keeps the dialog and retry ID through Escape and reloads the row once on dismissal", async ({
  page,
}) => {
  const { path } = await personalPage(page);
  const f = await fake(page);
  const main = page.getByRole("main");
  const dialog = page.getByRole("dialog");
  let linked = false,
    reads = 0;
  const payloads: object[] = [];
  await page.route("**/github-repository/issues?*", (route) => {
    reads++;
    return route.fulfill({
      json: {
        data: {
          ...common,
          items: [{ ...issue, labelCount: undefined, linkedWork: linked ? work : linkedWork }],
        },
      },
    });
  });
  await page.route("**/tasks", (route) => route.fulfill({ json: { data: [task] } }));
  await page.goto(path + "?view=issues");
  await expect(main).toContainText("enhancement");
  const link = main.getByRole("button", { name: "Link work", exact: true });
  const manage = main.getByRole("button", { name: /Manage links/ });
  await expect(link).toHaveAccessibleDescription("#39 " + issue.title);
  for (const outcome of ["lost", "remove", "duplicate", "unavailable", "save"]) {
    const remove = outcome === "remove" || outcome === "unavailable";
    const before = reads;
    let release!: () => void;
    const wait = new Promise<void>((r) => {
      release = r;
    });
    const endpoint = remove ? "**/github-attachments/*" : "**/github-attachments";
    await page.route(
      endpoint,
      async (route) => {
        if (!remove) payloads.push(route.request().postDataJSON());
        await wait;
        if (outcome === "lost") return route.abort();
        linked = !remove;
        if (outcome === "duplicate" || outcome === "unavailable")
          return route.fulfill({
            status: 409,
            json: {
              error: {
                details: [{ code: remove ? "github_attachment_unavailable" : "attachment_exists" }],
              },
            },
          });
        return route.fulfill({ status: remove ? 200 : 201, json: { data: { id: task.linkId } } });
      },
      { times: 1 },
    );
    await (remove ? manage : link).press("Enter");
    await dialog.getByRole("button", { name: remove ? "Remove link" : "Link task" }).press("Enter");
    await saving(page);
    if (outcome === "lost") await capture(page, "saving");
    release();
    if (outcome === "lost") {
      const retry = dialog.getByRole("button", { name: "Retry", exact: true });
      await expect(retry).toBeVisible();
      await capture(page, "not-confirmed");
      await expect(main.getByRole("button", { name: "Check access" })).toBeDisabled();
      expect(reads).toBe(before);
      await page.route(
        endpoint,
        (route) => {
          payloads.push(route.request().postDataJSON());
          linked = true;
          return route.fulfill({ status: 201, json: { data: { id: task.linkId } } });
        },
        { times: 1 },
      );
      await retry.click();
      await expect(dialog.getByRole("status")).toHaveText("Saved.");
      expect(payloads).toHaveLength(2);
      expect(payloads[0]).toEqual(payloads[1]);
    }
    const text =
      outcome === "duplicate"
        ? "Already linked."
        : outcome === "unavailable"
          ? "The GitHub item is no longer available."
          : remove
            ? "Link removed."
            : "Saved.";
    await expect(dialog).toContainText(text);
    await expect(dialog.getByRole("button")).toHaveText(["Close"]);
    expect(reads).toBe(before);
    if (outcome === "duplicate") await capture(page, "conflict");
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(remove ? link : manage).toBeEnabled();
    await expect.poll(() => reads).toBe(before + 1);
  }
  expect(f.reads).toBe(1);
});

test("Shows invisible branch characters and sends the original name. Checks a renamed owner before linking", async ({
  page,
}) => {
  const { path } = await personalPage(page);
  const f = await fake(page);
  const main = page.getByRole("main");
  const dialog = page.getByRole("dialog");
  const name = "\u200Btopic/שלום👩🏽‍💻",
    shown = "\\u{200B}topic/שלום👩🏽\\u{200D}💻";
  await page.route("**/github-repository/branches?*", (route) =>
    route.fulfill({
      json: {
        data: {
          ...common,
          items: [
            name,
            "topic/😀😀",
            "topic/😀‍😀",
            "topic/🏴",
            "topic/🏴\u{e0061}\u{e007f}",
            "\ufefftopic",
            "topic\u00a0",
            "topic/😀",
            "topic/😀\ufe0f",
            "topic",
            "topic\u034f",
            "topic\ufe0f",
            "\\u{200B}topic",
          ].map((name) => ({
            ...pages.branches.items[0],
            name,
          })),
        },
      },
    }),
  );
  await page.route("**/tasks", (route) => route.fulfill({ json: { data: [task] } }));
  await page.route("**/github-attachments", (route) =>
    route.fulfill({ status: 201, json: { data: { id: task.linkId } } }),
  );
  await page.goto(path + "?view=branches");
  const branch = main.getByRole("button", { name: shown, exact: true });
  await expect(branch).toBeVisible();
  await expect(main.getByRole("button", { name: "topic/😀", exact: true })).toBeVisible();
  await capture(page, "invisible-branch");
  const search = main.getByLabel("Search this page");
  await page.context().grantPermissions(["clipboard-write"], { origin: BASE_URL });
  for (const text of ["\t" + name, name + "\t", " \t" + name + "\t "]) {
    await search.clear();
    await page.evaluate((value) => navigator.clipboard.writeText(value), text);
    await search.press("Control+v");
    await expect(search).toHaveValue(text);
    await expect(branch).toBeVisible();
    await expect(main.getByRole("listitem")).toHaveCount(1);
  }
  await capture(page, "pasted-branch");
  for (const [raw, display] of [
    [name, shown],
    ["topic/😀‍😀", "topic/😀\\u{200D}😀"],
    ["topic/🏴\u{e0061}\u{e007f}", "topic/🏴\\u{E0061}\\u{E007F}"],
    ["\ufefftopic", "\\u{FEFF}topic"],
    ["topic\u00a0", "topic\\u{A0}"],
    ["topic/😀\ufe0f", "topic/😀\\u{FE0F}"],
    ["topic\u034f", "topic\\u{34F}"],
    ["topic\ufe0f", "topic\\u{FE0F}"],
    ["\\u{200B}topic", "\\\\u{200B}topic"],
  ] as const) {
    for (const text of [raw, display]) {
      await search.fill(text);
      await expect(main.getByRole("button", { name: display, exact: true })).toBeVisible();
      if (raw !== "\\u{200B}topic" || text === display)
        await expect(main.getByRole("listitem")).toHaveCount(1);
    }
  }
  await search.clear();
  await branch.press("Enter");
  await expect(dialog).toContainText(shown);
  await dialog.getByRole("button", { name: "Link DevAxis work" }).press("Enter");
  await expect(dialog).toContainText(shown);
  const save = page.waitForRequest("**/github-attachments");
  await dialog.getByRole("button", { name: "Link task" }).press("Enter");
  expect((await save).postDataJSON()).toMatchObject({ name, kind: "BRANCH" });
  await expect(dialog).toContainText("Saved.");
  await expect(dialog).toContainText(shown);
  await capture(page, "branch-result");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await branch.click();
  await dialog.getByRole("button", { name: "Open commits" }).click();
  await expect(main.getByLabel("Commit branch")).toHaveValue(name);
  await expect(main.getByText(shown, { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("branch")).toBe(name);
  await capture(page, "branch-filter");
  const renamed = "dev_owner/atlas";
  f.connection = { ...connected, name: renamed, url: "https://github.com/" + renamed };
  await page.goto(path + "?view=issues");
  await expect(main.getByText("Linking unavailable")).toBeVisible();
  await expect(main.getByRole("button", { name: "Link work" })).toHaveCount(0);
  await main.getByRole("button", { name: /Manage links/ }).press("Enter");
  await expect(dialog).toContainText(task.title);
  await expect(dialog.getByRole("button", { name: "Tasks" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Remove link" }).press("Enter");
  await expect(dialog.getByRole("button", { name: "Confirm remove" })).toBeVisible();
});

test("Back restores the project summary after connect, choice and check in a new document", async ({
  page,
}) => {
  const workspace = await prepareGitHubWorkspace(page);
  const base = "/api/v1/workspaces/" + workspace + "/projects";
  const f = await fake(page);
  const pilot = {
    ...connected,
    name: "Synthetic/Repo",
    url: "https://github.com/Synthetic/Repo",
    canVerify: true,
    capabilities: undefined,
  };
  for (const action of ["connect", "choose", "check"]) {
    const id = await create(page, base, { name: "History " + action });
    const project = base.replace("/api/v1", "/app") + "/" + id;
    const endpoint = base + "/" + id + "/github-repository";
    f.connection = { ...disconnected, canVerify: true };
    f.flow =
      action === "choose"
        ? { ...choose, candidates: [{ ...choose.candidates[0], name: pilot.name }] }
        : { status: "expired" };
    await page.route(endpoint + (action === "choose" ? "/flow" : ""), async (route) => {
      if (route.request().method() === "GET") return route.fallback();
      const body = route.request().postDataJSON();
      if (body.action === "preview")
        return route.fulfill({
          json: { data: { preview: { name: pilot.name, confirmation: "test" } } },
        });
      expect(body.action).toBe(action);
      await seedGitHubRepository(id, true);
      f.connection = pilot;
      return route.fulfill({ json: { data: { state: pilot } } });
    });
    await page.goto(project);
    const summary = page.getByRole("main").locator("header:not(.page-head)").first();
    await expect(page.getByText("This project has no connected GitHub repository.")).toBeVisible();
    await expect(summary).toContainText("Not connected");
    // The check scenario loses access after Overview reads the initial state.
    if (action === "check") f.connection = { ...pilot, status: "access_lost", url: null };
    const start = await page.evaluate(() => performance.timeOrigin);
    await projectTab(page, "GitHub").click();
    if (action === "connect") await page.getByRole("button", { name: "Review repository" }).click();
    await page
      .getByRole("button", {
        name: action === "check" ? "Check access" : "Connect repository",
        exact: true,
      })
      .click();
    await expect(page.getByText("Connected", { exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(project);
    await expect(page.getByRole("heading", { name: "Recent commits" })).toBeVisible();
    await expect(summary).toContainText(pilot.name);
    await expect(summary).toContainText("Connected");
    expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(start);
    const disconnect = await page.request.post(endpoint, {
      headers,
      data: { action: "disconnect", revision: 1 },
    });
    expect(disconnect.status()).toBe(200);
  }
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
});

test("Uses the new removal revision after a conflict and restores focus after dismissal", async ({
  page,
}) => {
  const { path } = await personalPage(page);
  await fake(page);
  const other = { ...task, title: "Another linked task", id: randomUUID(), linkId: randomUUID() };
  let revision = 3,
    reads = 0;
  const tasks = [{ ...task }, other];
  await page.route("**/github-repository/pull-requests?*", (route) => {
    reads++;
    return route.fulfill({
      json: { data: { ...common, items: [{ ...pr, linkedWork: { ...work, tasks } }] } },
    });
  });
  const deletes: number[] = [];
  await page.route("**/pull-request-links/*", (route) => {
    deletes.push(route.request().postDataJSON().revision);
    if (deletes.length === 1) {
      tasks[0]!.revision = ++revision;
      return route.fulfill({ status: 409, json: { error: { details: [{ code: "link_stale" }] } } });
    }
    tasks.shift();
    return route.fulfill({ json: { data: { id: task.linkId } } });
  });
  await page.goto(path);
  const manage = page.getByRole("button", { name: /Manage links/ });
  const dialog = page.getByRole("dialog");
  const remove = dialog.getByRole("button", { name: "Remove link" });
  await manage.press("Enter");
  await remove.first().press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("link changed");
  await page.keyboard.press("Escape");
  await expect.poll(() => reads).toBe(2);
  await manage.press("Enter");
  await expect(remove.first()).toHaveAccessibleDescription(task.title);
  await remove.first().press("Enter");
  await expect(dialog.getByRole("status")).toHaveText("Link removed.");
  await expect(dialog.getByRole("status")).toBeFocused();
  await expect(dialog.getByRole("button")).toHaveText(["Close"]);
  expect(deletes).toEqual([3, 4]);
  await page.keyboard.press("Escape");
  await expect(manage).toContainText(other.title);
  await expect(page.getByRole("button", { name: "Reload" })).toBeFocused();
  await manage.press("Enter");
  await expect(remove).toHaveCount(1);
  await expect(remove).toHaveAccessibleDescription(other.title);
  expect(reads).toBe(3);
});

async function saving(page: Page) {
  const dialog = page.getByRole("dialog");
  const status = dialog.getByRole("status");
  await expect(status).toHaveText(
    "Saving… Close is unavailable while saving. This dialog will show the result as soon as GitHub and DevAxis answer.",
  );
  await expect(dialog.getByRole("button")).toHaveText(["Close"]);
  await expect(dialog.getByRole("button")).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.mouse.click(2, 2);
  await expect(status).toBeVisible();
}

function hold() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

const replies = ["success", "conflict", "lost", "late"] as const;
for (const view of ["issues", "pull-requests"] as const) {
  test(
    "Keeps the result above a changed " + (view === "issues" ? "connection" : "pull request"),
    async ({ page }) => {
      const { path } = await personalPage(page);
      const f = await fake(page);
      const dialog = page.getByRole("dialog");
      const isPR = view === "pull-requests";
      const row = isPR ? pr : issue;
      const candidate = { ...task, id: randomUUID(), title: "Test keyboard navigation" };
      await page.route("**/tasks", (route) =>
        route.fulfill({
          json: {
            data: [task, candidate, { ...candidate, id: randomUUID(), title: "Another task" }],
          },
        }),
      );
      const endpoint = isPR ? "**/pull-request-links/from-github" : "**/github-attachments";
      let reads = 0,
        closed = false,
        deletes = 0;
      await page.route("**/pull-request-links/*", (route) => {
        if (route.request().method() === "DELETE") deletes++;
        return route.fallback();
      });
      await page.route("**/github-repository/" + view + "?*", (route) => {
        reads++;
        return route.fulfill({ json: { data: { ...common, items: closed ? [] : [row] } } });
      });
      await page.clock.install();
      for (const reply of replies) {
        f.connection = connected;
        closed = false;
        await page.goto(path + "?view=" + view);
        await page.getByRole("button", { name: isPR ? /Manage links/ : "Link work" }).click();
        const before = reads;
        const connections = f.reads;
        if (isPR) await expect(dialog.getByRole("button", { name: "Remove link" })).toBeEnabled();
        const first = hold(),
          done = hold();
        const bodies: string[] = [];
        await page.route(
          endpoint,
          async (route) => {
            bodies.push(route.request().postData()!);
            await first.wait;
            if (reply === "lost") await route.abort();
            else if (reply === "conflict") {
              if (isPR) closed = true;
              else f.connection = { ...connected, revision: 5 };
              await route.fulfill({
                status: 409,
                json: {
                  error: {
                    details: [{ code: isPR ? "github_pr_unavailable" : "github_revision" }],
                  },
                },
              });
            } else await route.fulfill({ status: 201, json: { data: { id: task.linkId } } });
            done.release();
          },
          { times: 1 },
        );
        await dialog
          .getByRole("listitem")
          .filter({ hasText: candidate.title })
          .getByRole("button")
          .click();
        await saving(page);
        await expect.poll(() => bodies.length).toBe(1);
        if (reply === "late") {
          await page.clock.fastForward(10000);
          await expect(dialog.getByRole("status")).toContainText("Saving…");
          await page.clock.fastForward(5000);
          await expect(dialog.getByRole("alert")).toContainText("Not confirmed");
        }
        first.release();
        await done.wait;
        if (reply === "lost" || reply === "late") {
          await expect(dialog.getByRole("alert")).toContainText("Not confirmed");
          await expect(dialog.getByRole("button")).toHaveText(["Retry", "Close"]);
          await page.route(
            endpoint,
            (route) => {
              bodies.push(route.request().postData()!);
              return route.fulfill({ status: 201, json: { data: { id: task.linkId } } });
            },
            { times: 1 },
          );
          await dialog.getByRole("button", { name: "Retry" }).click();
        }
        if (reply === "conflict")
          await expect(dialog.getByRole("alert")).toContainText(
            isPR ? "no longer available as an open pull request" : "connection or link changed",
          );
        else await expect(dialog.getByRole("status")).toHaveText("Saved.");
        await expect(dialog).toContainText(row.title);
        await expect(dialog).toContainText(candidate.title);
        await expect(dialog.getByRole("button")).toHaveText(["Close"]);
        await expect(dialog.getByRole("link")).toHaveCount(0);
        expect(bodies).toEqual(
          reply === "lost" || reply === "late" ? [bodies[0], bodies[0]] : [bodies[0]],
        );
        expect(JSON.parse(bodies[0]!)).toMatchObject({
          creationKey: expect.any(String),
          connectionRevision: 4,
        });
        expect([reads, f.reads]).toEqual([before, connections]);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("main")).toContainText(
          closed ? "No open pull requests." : row.title,
        );
        await expect.poll(() => reads).toBe(before + 1);
        expect(f.reads).toBe(connections + Number(!isPR && reply === "conflict"));
        if (!isPR && reply === "conflict")
          await expect(page.getByRole("region", { name: "GitHub App repository" })).toBeFocused();
        else await expect(page.getByRole("button", { name: "Reload", exact: true })).toBeFocused();
        expect(deletes).toBe(0);
      }
    },
  );
}

test("Browser history discards pending writes and reads the list on return", async ({ page }) => {
  const { path, project } = await personalPage(page);
  const f = await fake(page);
  let linked = false;
  const issuePages: string[] = [];
  let overviewReads = 0;
  async function openOverview(navigate: () => Promise<unknown>) {
    const connections = f.reads;
    const lists = f.lists.length;
    await navigate();
    await expect(page).toHaveURL(project);
    await expect(page.getByRole("heading", { name: "Recent commits" })).toBeVisible();
    expect(f.reads).toBe(connections + 1);
    expect(f.lists.slice(lists).sort()).toEqual(["commits", "pull-requests"]);
    expect(issuePages).toEqual(["1"]);
    issuePages.length = 0;
    overviewReads++;
  }
  await page.route("**/github-repository/issues?*", (route) => {
    issuePages.push(new URL(route.request().url()).searchParams.get("page")!);
    return route.fulfill({
      json: { data: { ...common, items: [{ ...issue, linkedWork: linked ? work : linkedWork }] } },
    });
  });
  await page.route("**/tasks", (route) => route.fulfill({ json: { data: [task] } }));
  const destination = path + "?view=issues";
  const dialog = page.getByRole("dialog");
  for (const reply of replies) {
    linked = false;
    await openOverview(() => page.goto(project));
    await page.getByRole("link", { name: "GitHub", exact: true }).click();
    await page.getByRole("link", { name: "Issues", exact: true }).click();
    await page.getByRole("button", { name: "Link work", exact: true }).click();
    expect(issuePages).toEqual(["1"]);
    issuePages.length = 0;
    const delayed = hold(),
      done = hold();
    const endpoint = "**/github-attachments";
    await page.route(
      endpoint,
      async (route) => {
        await delayed.wait;
        if (reply === "lost") await route.abort();
        else if (reply === "conflict")
          await route.fulfill({
            status: 409,
            json: { error: { details: [{ code: "github_connection_changed" }] } },
          });
        else await route.fulfill({ status: 201, json: { data: { id: task.linkId } } });
        done.release();
      },
      { times: 1 },
    );
    const started = page.waitForRequest(endpoint);
    await dialog.getByRole("button", { name: "Link task" }).click();
    await started;
    await saving(page);
    await page.goBack();
    await expect(page.getByRole("main")).toContainText(pr.title);
    await expect(dialog).toHaveCount(0);
    await openOverview(() => page.goBack());
    linked = reply === "success" || reply === "late";
    if (reply !== "late") {
      delayed.release();
      await done.wait;
      await expect(page).toHaveURL(project);
    }
    await page.goForward();
    await expect(page.getByRole("main")).toContainText(pr.title);
    await page.goForward();
    await expect(page).toHaveURL(destination + "&page=1");
    await expect(
      page.getByRole("button", { name: linked ? /Manage links/ : "Link work" }),
    ).toBeEnabled();
    if (reply === "late") {
      delayed.release();
      await done.wait;
    }
    await expect(page).toHaveURL(destination + "&page=1");
    await expect(dialog).toHaveCount(0);
    // A new document can start with an empty Next.js route announcement.
    await expect(
      page.getByRole("alert").and(page.locator(":not(#__next-route-announcer__)")),
    ).toHaveCount(0);
    await expect(page.locator("#__next-route-announcer__")).toHaveText(/^(GitHub · DevAxis)?$/);
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
    await expect(page.getByText("Saved.", { exact: true })).toHaveCount(0);
    expect(issuePages).toEqual(["1"]);
    issuePages.length = 0;
  }
  expect(f.reads - overviewReads).toBe(8);
});

// A synthetic 401 does not end the real session. Keep the document for the
// alert checks. The revocation tests below let the server handle the reload.
async function keepDeniedDocument(page: Page) {
  await page.route(/\/github(?:\?|$)/, (route) => route.fulfill({ status: 204 }), { times: 1 });
}

test("Handles a changed connection and archive on dismissal and sign-out immediately", async ({
  page,
}) => {
  const { path, api } = await personalPage(page);
  const f = await fake(page);
  const dialog = page.getByRole("dialog");
  const main = page.getByRole("main");
  await page.route("**/tasks", (route) => route.fulfill({ json: { data: [task] } }));
  for (const code of [
    "github_connection_changed",
    "signed-out",
    "link_archived",
    "github_archived",
  ]) {
    f.connection = connected;
    await page.goto(path + "?view=issues");
    await main.getByRole("button", { name: "Link work", exact: true }).click();
    const before = f.lists.length;
    const delayed = hold();
    await page.route(
      "**/github-attachments",
      async (route) => {
        await delayed.wait;
        return route.fulfill({
          status: code === "signed-out" ? 401 : 409,
          json: { error: { details: [{ code }] } },
        });
      },
      { times: 1 },
    );
    await dialog.getByRole("button", { name: "Link task" }).click();
    await saving(page);
    if (code === "github_connection_changed") f.connection = disconnected;
    if (code === "github_archived") {
      const response = await page.request.get(api);
      const { revision } = (await response.json()).data;
      expect(
        (await page.request.patch(api, { headers, data: { archive: true, revision } })).status(),
      ).toBe(200);
    }
    if (code === "signed-out") await keepDeniedDocument(page);
    delayed.release();
    await expect(main.getByRole("alert")).toHaveCount(1);
    if (code === "signed-out") {
      await expect(dialog).toHaveCount(0);
    } else {
      await expect(dialog.getByRole("alert")).toContainText(
        code === "github_connection_changed" ? "connection or link changed" : "project is archived",
      );
      await expect(dialog.getByRole("button")).toHaveText(["Close"]);
      await dialog.getByRole("button").click();
    }
    if (code === "github_connection_changed")
      await expect(main.getByText("Not connected", { exact: true })).toBeVisible();
    else if (code === "signed-out") {
      await expect(main.getByRole("alert")).toHaveText("You are signed out. Sign in again.");
      await expect(main.getByRole("button")).toHaveCount(0);
    } else {
      await expect(main.getByText(/This project is archived/)).toHaveCount(1);
      await expect(main.getByRole("button", { name: "Disconnect", exact: true })).toBeEnabled();
    }
    await expect(
      main.getByRole("button", { name: /Check access|Change repository|Link work/ }),
    ).toHaveCount(0);
    await expect(main.getByRole("list")).toHaveCount(0);
    expect(f.lists).toHaveLength(before);
    if (code === "signed-out") await expect(main.getByRole("alert")).toBeFocused();
    else await expect(main.getByRole("region", { name: "GitHub App repository" })).toBeFocused();
    if (code === "github_connection_changed") await capture(page, "connection-focus");
    if (code === "github_archived") await capture(page, "archive-focus");
  }
  await main.getByRole("button", { name: "Disconnect", exact: true }).click();
  f.connection = disconnected;
  await main.getByRole("button", { name: "Confirm disconnect" }).click();
  await expect(main.getByText("Not connected", { exact: true })).toBeVisible();
});

test("Presence and feedback clear a loaded Team list on sign-out or workspace loss", async ({
  page,
}) => {
  await deleteE2eUsers([E2E_USERS.githubOwner.email]);
  await signUp(page, E2E_USERS.githubOwner);
  const workspace = await create(page, "/api/v1/workspaces", { name: "Private workspace" });
  const base = "/api/v1/workspaces/" + workspace;
  const project = await create(page, base + "/projects", { name: "Private project" });
  const path = "/app/workspaces/" + workspace;
  await page.goto(path + "/presence");
  await page.getByRole("switch", { name: "Share online presence" }).click();
  await expect(page.getByText("Saved. Online presence sharing is on.")).toBeVisible();
  await fake(page);

  for (const source of ["presence", "feedback"]) {
    for (const status of [401, 404]) {
      await page.goto("about:blank");
      const release = hold();
      await page.route(
        source === "presence" ? "**/workspaces/*/presence" : "**/api/v1/feedback",
        async (route) => {
          await release.wait;
          await keepDeniedDocument(page);
          if (status === 401) await route.fulfill({ status });
          else await route.fulfill({ status, json: { error: { code: "WORKSPACE_NOT_FOUND" } } });
        },
        { times: 1 },
      );
      await page.goto(path + "/projects/" + project + "/github");
      const row = page.getByRole("button", { name: /#84/ });
      await expect(row).toBeVisible();
      if (source === "feedback") {
        await (await menuItem(page, "Send feedback")).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("Message").fill("Test feedback");
        await dialog.getByRole("button", { name: "Send", exact: true }).click();
      }
      const reload = page.waitForResponse(
        (response) => response.request().isNavigationRequest() && response.status() === 204,
      );
      release.release();
      await reload;
      const alert = page.getByRole("main").getByRole("alert");
      await expect(alert).toHaveText(
        status === 401 ? "You are signed out. Sign in again." : "Checking access…",
      );
      await expect(alert).toBeFocused();
      await expect(row).toHaveCount(0);
      await expect(page.locator("dialog, aside")).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText(pr.title);
    }
  }
});

test("A repeated connection denial stops after one reload and permits manual retry", async ({
  page,
}) => {
  const { path } = await personalPage(page);
  await fake(page);
  let reads = 0;
  await page.route("**/github-repository", (route) => {
    reads++;
    return reads <= 2 ? route.fulfill({ status: 401 }) : route.fallback();
  });
  await page.goto(path);
  const retry = page.getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  await expect(page.getByRole("main").getByRole("alert")).toBeFocused();
  await expect(page.locator("aside, dialog, main li")).toHaveCount(0);
  expect(reads).toBe(2);
  await retry.click();
  await expect(page.getByRole("button", { name: /#84/ })).toBeVisible();
  expect(reads).toBe(3);
});

test("Open pull request details receive the CI result with the row", async ({ page }) => {
  const { path } = await personalPage(page);
  await fake(page);
  const release = hold();
  await page.route("**/github-repository/ci-status?*", async (route) => {
    await release.wait;
    await route.fallback();
  });
  await page.goto(path);
  await page.getByRole("button", { name: /#84/ }).click();
  const panel = page.getByRole("dialog");
  await expect(panel).toContainText("Loading…");
  release.release();
  await expect(panel).toContainText("Passed");
  await expect(panel).not.toContainText("Loading…");
  await expect(page.locator("main li").getByText("Passed").first()).toBeVisible();
});

test("A list or connection response can end access before a write", async ({ page }) => {
  const { path } = await personalPage(page);
  await fake(page);
  const main = page.getByRole("main");
  for (const target of ["github-repository/issues?*", "github-repository"]) {
    await page.route(
      "**/" + target,
      async (route) => {
        await keepDeniedDocument(page);
        await route.fulfill({ status: 401, json: { error: {} } });
      },
      { times: 1 },
    );
    // Each synthetic denial must start with a new history entry.
    await page.goto("about:blank");
    await page.goto(path + "?view=issues");
    await expect(main.getByRole("alert")).toHaveText("You are signed out. Sign in again.");
    await expect(main.getByRole("button")).toHaveCount(0);
  }
  await page.goto(path);
  const check = main.getByRole("button", { name: "Check access" });
  await expect(check).toBeEnabled();
  await page.route(
    "**/github-repository",
    (route) =>
      route.fulfill({ status: 409, json: { error: { details: [{ code: "github_archived" }] } } }),
    { times: 1 },
  );
  await check.click();
  await expect(main.getByText(/This project is archived/)).toHaveCount(1);
  await expect(check).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Disconnect", exact: true })).toBeEnabled();
});

test("Details retry the exact removal and discard a write on page restoration", async ({
  page,
}) => {
  const { path } = await personalPage(page);
  const f = await fake(page);
  const dialog = page.getByRole("dialog");
  const deletes: { url: string; body: string | null }[] = [];
  const endpoint = "**/pull-request-links/" + task.linkId;
  const delayed = hold();
  await page.route(endpoint, async (route) => {
    const request = route.request();
    expect(request.method()).toBe("DELETE");
    deletes.push({ url: request.url(), body: request.postData() });
    if (deletes.length === 1) {
      await delayed.wait;
      return route.fulfill({ status: 503, json: { error: {} } });
    }
    if (deletes.length === 2) return route.fulfill({ json: { data: {} } });
    return route.fulfill({ json: { data: { id: task.linkId } } });
  });
  await page.goto(path);
  const details = page.getByRole("button", { name: /#84/ });
  await details.click();
  await dialog.getByRole("button", { name: "Remove link" }).click();
  await saving(page);
  delayed.release();
  for (const count of [1, 2]) {
    await expect(dialog.getByRole("alert")).toContainText("Not confirmed");
    await expect(dialog.getByRole("button")).toHaveText(["Retry", "Close"]);
    expect(deletes).toHaveLength(count);
    await dialog.getByRole("button", { name: "Retry", exact: true }).click();
  }
  await expect(dialog.getByRole("status")).toHaveText("Link removed.");
  expect(deletes).toEqual([deletes[0], deletes[0], deletes[0]]);
  expect(JSON.parse(deletes[0]!.body!)).toEqual({ revision: task.revision });
  expect(f.lists).toEqual(["pull-requests"]);
  await page.keyboard.press("Escape");
  await expect.poll(() => f.lists.length).toBe(2);

  const late = hold(),
    done = hold();
  await page.route(
    endpoint,
    async (route) => {
      await late.wait;
      await route.fulfill({ json: { data: { id: task.linkId } } });
      done.release();
    },
    { times: 1 },
  );
  await details.click();
  const started = page.waitForRequest(endpoint);
  await dialog.getByRole("button", { name: "Remove link" }).click();
  await started;
  await saving(page);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => f.lists.length).toBe(3);
  late.release();
  await done.wait;
  await expect(details).toBeVisible();
  expect(f.reads).toBe(2);
  await expect(page.getByText("Link removed.")).toHaveCount(0);
});

for (const target of ["task", "Time", "manual PR", "repository", "GitHub", "disconnect"]) {
  test("History reads current links after interrupted removal on " + target, async ({ page }) => {
    const workspace = await prepareGitHubWorkspace(page);
    const base = "/api/v1/workspaces/" + workspace + "/projects";
    const projects = base.replace("/api/v1", "/app");
    const main = page.getByRole("main");
    const dialog = page.getByRole("dialog");
    const timings = ["before return", "after return", "lost"];
    if (target === "disconnect") timings.push("view");
    else if (target !== "GitHub") timings.push("restore");
    for (const timing of timings) {
      const id = await create(page, base, { name: "History " + timing });
      const project = projects + "/" + id;
      const api = base + "/" + id;
      const taskId = await create(page, api + "/tasks", { title: task.title, type: "FEATURE" });
      const taskPath = project + "/tasks/" + taskId;
      const pulls = api + "/tasks/" + taskId + "/pull-request-links";
      if (target !== "repository" && target !== "manual PR") await seedGitHubRepository(id, true);
      let from = "/app/tasks?tab=personal&project=" + id,
        to = taskPath;
      let endpoint = "**/github-attachments/*";
      let reads = 0;
      if (target === "Time") {
        from = project;
        to = project + "/time-entries";
        await page.goto(to);
        await page.getByRole("button", { name: "Start timer" }).click();
        const stop = page.getByRole("button", { name: "Stop timer" });
        await expect(stop).toBeVisible();
        await ageGitHubE2eTimer(id);
        await stop.click();
        await expect(page.getByText(/^Stopped /)).toBeVisible();
        const sessions = await page.request.get(api + "/completed-timer-sessions");
        await seedBranchAttachment(
          id,
          { sessionId: (await sessions.json()).data[0].id },
          branch,
          sha,
        );
      } else if (target === "task") {
        await seedBranchAttachment(id, { taskId }, branch, sha);
      } else if (target === "repository") {
        from = project;
        to = project + "/settings";
        endpoint =
          api + "/repository-links/" + (await create(page, api + "/repository-links", { url }));
      } else if (target === "disconnect") {
        from = project;
        to = project + "/github";
        endpoint = api + "/github-repository";
        await page.route(endpoint + "/pull-requests?*", (route) =>
          route.fulfill({ json: { data: { ...common, items: [] } } }),
        );
      } else {
        const linkId = await create(page, pulls, { url: pr.url });
        endpoint = pulls + "/" + linkId;
        if (target === "GitHub") {
          from = taskPath;
          to = project + "/github";
          await page.route(api + "/github-repository/pull-requests?*", async (route) => {
            reads++;
            const links = (await (await page.request.get(pulls)).json()).data;
            const tasks = links.map((link: { id: string; revision: number }) => ({
              ...task,
              id: taskId,
              linkId: link.id,
              revision: link.revision,
            }));
            await route.fulfill({
              json: {
                data: { ...common, items: [{ ...pr, linkedWork: { ...linkedWork, tasks } }] },
              },
            });
          });
        }
      }
      await page.goto(from);
      const origin = await page.evaluate(() => performance.timeOrigin);
      await main
        .locator('a[href="' + to + '"]')
        .first()
        .click();
      await expect(page).toHaveURL(to);
      const committed = hold(),
        release = hold(),
        done = hold();
      if (target === "GitHub") {
        await expect(main.getByRole("button", { name: /Manage links/ })).toBeVisible();
        // An older history entry can have a different URL for the same list.
        await page.evaluate(() =>
          history.pushState(null, "", "?view=pull-requests&page=1&state=open"),
        );
        await main.getByRole("button", { name: /Manage links/ }).click();
      }
      if (timing === "view") {
        await page.route(endpoint + "/issues?*", (route) =>
          route.fulfill({ json: { data: { ...common, items: [] } } }),
        );
        await main.getByRole("link", { name: "Issues", exact: true }).click();
        await expect(main.getByText("No issues.")).toBeVisible();
        page.on("request", (request) => {
          if (request.method() === "GET" && new URL(request.url()).pathname === endpoint) reads++;
        });
      }
      if (target === "disconnect")
        await main.getByRole("button", { name: "Disconnect", exact: true }).click();
      await page.route(
        endpoint,
        async (route) => {
          expect(route.request().method()).toBe(target === "disconnect" ? "POST" : "DELETE");
          const response = await route.fetch();
          expect(response.status()).toBe(200);
          committed.release();
          await release.wait;
          if (timing === "lost") await route.abort();
          else await route.fulfill({ response });
          done.release();
        },
        { times: 1 },
      );
      if (target === "disconnect")
        await main.getByRole("button", { name: "Confirm disconnect" }).click();
      else if (target === "GitHub")
        await dialog.getByRole("button", { name: "Remove link" }).click();
      else if (target === "task" || target === "Time")
        await main.getByRole("button", { name: "Remove attachment" }).click();
      else {
        await main.getByRole("button", { name: "Remove link" }).click();
        await main.getByRole("button", { name: "Confirm remove" }).click();
      }
      await committed.wait;
      if (target !== "repository" && target !== "disconnect") await saving(page);
      // Task details refresh the current document on a persisted pageshow.
      const reloadDocument = timing !== "restore" || target === "Time" || target === "repository";
      let pages = 0;
      page.on("request", (request) => {
        if (
          (reloadDocument
            ? request.isNavigationRequest() && request.frame() === page.mainFrame()
            : request.headers().rsc && !request.headers()["next-router-prefetch"]) &&
          new URL(request.url()).pathname === (target === "disconnect" ? from : to)
        )
          pages++;
      });
      if (timing === "view") {
        await page.goBack();
        await expect(page).toHaveURL(to);
        await expect(main.getByText("Not connected", { exact: true })).toBeVisible();
        await page.goForward();
        await expect(page).toHaveURL(to + "?view=issues&page=1");
        await expect(main.getByText("Not connected", { exact: true })).toBeVisible();
        expect(reads).toBe(1);
        await page.goBack();
        await expect(page).toHaveURL(to);
      }
      if (timing === "restore") {
        await page.evaluate(() => {
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        });
      } else {
        await page.goBack();
        await expect(page).toHaveURL(target === "GitHub" ? to : from);
        await expect(dialog).toHaveCount(0);
        if (timing === "before return") {
          release.release();
          await done.wait;
        }
        if (target === "GitHub") {
          await expect(main.getByRole("button", { name: "Link work", exact: true })).toBeEnabled();
          expect(reads).toBe(2);
        } else if (target === "disconnect") {
          await expect(main.locator("header:not(.page-head)").first()).toContainText(
            "Not connected",
          );
          expect(pages).toBe(1);
        }
        await page.goForward();
        await expect(page).toHaveURL(
          target === "GitHub" ? to + "?view=pull-requests&page=1&state=open" : to,
        );
      }
      if (target === "GitHub")
        await expect(main.getByRole("button", { name: "Link work", exact: true })).toBeEnabled();
      else if (target === "disconnect")
        await expect(main.getByText("Not connected", { exact: true })).toBeVisible();
      else {
        await expect(
          main.getByText(
            target === "repository"
              ? "No repository links."
              : target === "manual PR"
                ? "No pull-request links."
                : "No saved attachments.",
          ),
        ).toBeVisible();
        await expect(
          main.getByRole("button", { name: /Remove attachment|Remove link/ }),
        ).toHaveCount(0);
        expect(pages).toBe(1);
      }
      release.release();
      await done.wait;
      if (timing === "lost") await capture(page, "history-" + target);
      if (target === "GitHub") {
        expect(reads).toBe(2);
        await page.goBack();
        await expect(page).toHaveURL(to);
        await page.goBack();
        await expect(page).toHaveURL(taskPath);
        await expect(main.getByText("No pull-request links.")).toBeVisible();
      }

      if (target === "task" || target === "Time" || target === "GitHub")
        expect(
          (
            await page.request.post(api + "/github-repository", {
              headers,
              data: { action: "disconnect", revision: 1 },
            })
          ).status(),
        ).toBe(200);
      expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(origin);
      await expect(dialog).toHaveCount(0);
      await expect(main.getByText("Link removed.")).toHaveCount(0);
    }
    await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
  });
}

test("An active tab, state, page or branch keeps the current history entry", async ({ page }) => {
  const { path } = await personalPage(page);
  const f = await fake(page);
  for (const search of ["", "?state=closed&page=2", "?view=commits&branch=topic&page=2"]) {
    await page.goto(path + search);
    const tab = page
      .getByRole("navigation", { name: "GitHub views" })
      .locator('[aria-current="page"]');
    await expect(
      page.getByRole("button", { name: search ? "Back to first page" : "Reload" }),
    ).toHaveAttribute("aria-disabled", "false");
    const count = await page.evaluate(() => history.length);
    await tab.click();
    if (search.includes("commits"))
      await page.getByRole("button", { name: "Show commits" }).click();
    else await page.getByLabel("Pull request state").selectOption(search ? "closed" : "open");
    await expect(page).toHaveURL(path + search);
    expect(await page.evaluate(() => history.length)).toBe(count);
  }
  expect(f.lists).toEqual(["pull-requests", "pull-requests", "commits"]);
});

test("Forward during a repository save and Back before the reply show the saved link once", async ({
  page,
}) => {
  const { project, api } = await personalPage(page);
  const tasks = "/app/tasks?tab=personal&project=" + project.split("/").at(-1);
  await page.goto(project + "/settings");
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Tasks", exact: true }).click();
  await expect(page).toHaveURL(tasks);
  await page.goBack();
  const links = main.getByRole("region", { name: "Repository links" });
  const committed = hold(),
    release = hold(),
    done = hold();
  await page.route(
    api + "/repository-links",
    async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      committed.release();
      await release.wait;
      await route.fulfill({ response });
      done.release();
    },
    { times: 1 },
  );
  await links.getByLabel("GitHub URL").fill(url);
  await links.getByRole("button", { name: "Add link" }).click();
  await committed.wait;
  page.once("dialog", (prompt) => prompt.accept());
  await page.goForward();
  await expect(page).toHaveURL(tasks);
  await expect(main.getByRole("button", { name: "New task" })).toBeEnabled();
  await page.goBack();
  await expect(links.getByRole("link")).toHaveText([url]);
  release.release();
  await done.wait;
  await expect(links.getByRole("status")).toBeEmpty();
  await expect(page).toHaveURL(project + "/settings");
});

test("A repeated task removal reports a missing link after the first reply is lost", async ({
  page,
}) => {
  const { api, project } = await personalPage(page);
  const id = await create(page, api + "/tasks", { title: task.title, type: "FEATURE" });
  const links = api + "/tasks/" + id + "/pull-request-links";
  const link = await create(page, links, { url: pr.url });
  const attempts: string[] = [];
  await page.route(links + "/" + link, async (route) => {
    expect(route.request().method()).toBe("DELETE");
    attempts.push(route.request().postData()!);
    const response = await route.fetch();
    expect(response.status()).toBe(attempts.length === 1 ? 200 : 404);
    if (attempts.length === 1) return route.abort();
    await route.fulfill({ response });
  });
  await page.goto(project + "/tasks/" + id);
  const section = page.getByRole("region", { name: "Pull requests" });
  const dialog = page.getByRole("dialog");
  await section.getByRole("button", { name: "Remove link" }).click();
  await section.getByRole("button", { name: "Confirm remove" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Not confirmed");
  await dialog.getByRole("button", { name: "Retry" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "This link is no longer available. The first removal may have succeeded.",
  );
  await expect(dialog.getByRole("alert")).toBeFocused();
  await expect(dialog.getByRole("button")).toHaveText(["Close"]);
  await expect(section.getByRole("link")).toHaveText(pr.url);
  expect(attempts).toEqual([attempts[0], attempts[0]]);
  await capture(page, "missing-link");
  await dialog.getByRole("button").click();
  await expect(section.getByText("No pull-request links.")).toBeVisible();
});

test("Picker and CI sign-out remove the dialog and all GitHub controls", async ({ page }) => {
  const { path } = await personalPage(page);
  await fake(page);
  const main = page.getByRole("main");
  const dialog = page.getByRole("dialog");
  for (const target of ["tasks", "completed-timer-sessions", "github-repository/ci-status?*"]) {
    const ci = target.includes("ci-status");
    const release = hold();
    await page.route(
      "**/" + target,
      async (route) => {
        await release.wait;
        await keepDeniedDocument(page);
        await route.fulfill({ status: 401, json: { error: {} } });
      },
      { times: 1 },
    );
    await page.goto("about:blank");
    await page.goto(ci ? path : path + "?view=issues");
    await main
      .getByRole("button", { name: ci ? /Manage links/ : "Link work", exact: true })
      .first()
      .click();
    if (target === "completed-timer-sessions")
      await dialog.getByRole("button", { name: "Completed sessions" }).click();
    await expect(dialog).toBeVisible();
    release.release();
    await expect(main.getByRole("alert")).toHaveText(["You are signed out. Sign in again."]);
    await expect(dialog).toHaveCount(0);
    await expect(main.getByRole("button")).toHaveCount(0);
    await expect(main.getByRole("list")).toHaveCount(0);
    if (ci) await capture(page, "signed-out");
  }
});

test("GitHub dialog restrictions by source, response and dialog state", async ({ page }) => {
  test.setTimeout(240_000);
  const { path } = await personalPage(page);
  const f = await fake(page);
  const main = page.getByRole("main");
  const section = main.getByRole("region", { name: "GitHub App repository" });
  const dialog = page.getByRole("dialog");
  const close = dialog.getByRole("button", { name: "Close" });
  const retry = dialog.getByRole("button", { name: "Retry" });
  const removed = dialog.getByText("Link removed.", { exact: true });
  const unconfirmed = dialog.getByRole("alert").filter({ hasText: "Not confirmed" });
  const endpoints = {
    CI: "**/github-repository/ci-status?*",
    list: "**/github-repository/issues?*",
    picker: "**/tasks",
    write: "**/pull-request-links/*",
  };
  await page.clock.install();
  await page.route(endpoints.picker, (route) =>
    route.fulfill({ json: { data: [{ ...task, id: randomUUID() }] } }),
  );
  async function intercept(endpoint: string) {
    let receive!: (route: Route) => void;
    const pending = new Promise<Route>((resolve) => {
      receive = resolve;
    });
    await page.route(endpoint, receive, { times: 1 });
    return { pending };
  }
  const success = { json: { data: { id: task.linkId } } };
  const error = (code: string) => ({
    status: code === "signed-out" ? 401 : 409,
    json: { error: { details: [{ code }] } },
  });
  for (const source of ["CI", "list", "picker", "write"] as const) {
    for (const code of ["github_archived", "signed-out", "github_connection_changed"]) {
      const phases = ["picker", "waiting", "result", "unconfirmed"];
      if (source === "CI" && code === "github_archived")
        phases.push("timeout", "conflict", "creation");
      for (const phase of phases) {
        await test.step([source, code, phase].join(" / "), async () => {
          // Finish any refresh from the previous case before installing a one-use route.
          await page.goto("about:blank");
          const write = source === "write";
          const picker = phase === "picker";
          const timeout = phase === "unconfirmed";
          const background = write ? null : await intercept(endpoints[source]);
          await page.goto(path);
          await main.getByRole("button", { name: /Manage links/ }).click();
          await expect(dialog).toBeVisible();
          const before = f.lists.length;
          const connections = f.reads;
          // Start a second list without a popstate event, which would dismiss the dialog.
          if (source === "list")
            await page.evaluate(() => history.replaceState(null, "", "?view=issues"));
          const read = await background?.pending;
          let change: Route | undefined;
          // A write from the picker starts with a selection. Only Retry can write after a timeout.
          if (!picker || write) {
            const request = await intercept(endpoints.write);
            const create = picker || phase === "creation";
            await dialog
              .getByRole("button", { name: create ? "Link task" : "Remove link" })
              .click();
            change = await request.pending;
            await expect(close).toBeDisabled();
            if (timeout) {
              await page.clock.fastForward(15000);
              await expect(unconfirmed).toBeVisible();
              await expect(retry).toBeEnabled();
              await change.fulfill(success);
              if (write) {
                const repeated = await intercept(endpoints.write);
                await retry.click();
                change = await repeated.pending;
              }
            } else if (phase === "result" && !write) {
              await change.fulfill(success);
              await expect(removed).toBeVisible();
            }
          }
          // A picker read is cancelled as soon as the write replaces the picker.
          const stale = source === "picker" && !picker;
          if (!stale && code === "signed-out") await keepDeniedDocument(page);
          await (read ?? change!).fulfill(error(code));
          const archived = !stale && code === "github_archived";
          if (!stale && code === "signed-out") {
            await expect(main.getByRole("alert")).toHaveText([
              "You are signed out. Sign in again.",
            ]);
            await expect(main.getByRole("alert")).toBeFocused();
            await expect(dialog).toHaveCount(0);
            await expect(main.getByRole("button")).toHaveCount(0);
            await expect(main.getByRole("list")).toHaveCount(0);
            if (phase === "waiting" && !write) await change!.fulfill(success);
            expect(f.lists).toHaveLength(before);
            return;
          }
          if (archived) {
            await expect(section).toContainText("This project is archived.");
            await expect(main.getByRole("navigation", { name: "GitHub views" })).toHaveCount(0);
            await expect(retry).toHaveCount(0);
            if (source === "CI" && ["result", "waiting", "unconfirmed"].includes(phase))
              await capture(page, "archive-" + phase);
          } else if (!stale && !write) {
            if (source === "CI") await expect(main.getByText("CI unknown")).toHaveCount(2);
            if (source === "list") await expect.poll(() => f.reads).toBe(connections + 1);
            if (source === "picker")
              await expect(dialog.getByRole("alert")).toContainText("connection or link changed");
          }
          if (write) {
            await expect(dialog.getByRole("alert")).toContainText(
              archived ? "project is archived" : "connection or link changed",
            );
            await expect(dialog.getByRole("button")).toHaveText(["Close"]);
            if (archived && picker) await capture(page, "archive-write");
          } else if (picker) {
            if (archived) await expect(dialog).toHaveCount(0);
            else await expect(dialog.getByRole("button", { name: "Remove link" })).toBeEnabled();
          } else if (timeout || phase === "timeout") {
            if (!timeout) {
              await saving(page);
              await page.clock.fastForward(15000);
              await change!.fulfill(success);
            }
            await expect(unconfirmed).toBeVisible();
            if (archived) await expect(dialog.getByRole("button")).toHaveText(["Close"]);
            else await expect(retry).toBeEnabled();
          } else if (phase === "conflict") {
            await change!.fulfill(error("github_connection_changed"));
            await expect(dialog.getByRole("alert")).toContainText("connection or link changed");
          } else {
            if (phase !== "result") {
              await saving(page);
              await change!.fulfill(success);
            }
            await expect(dialog.getByRole("status")).toHaveText(
              phase === "creation" ? "Saved." : "Link removed.",
            );
            await expect(dialog.getByRole("button")).toHaveText(["Close"]);
          }
          if (!(archived && picker && !write)) await close.click();
          await expect(dialog).toHaveCount(0);
          if (archived) {
            await expect(section).toBeFocused();
            await expect(section.getByRole("button")).toHaveText(["Disconnect"]);
            await expect(section.getByRole("button")).toBeEnabled();
            expect(f.lists).toHaveLength(before);
            await expect.poll(() => f.reads).toBe(connections + 1);
          } else if (write) {
            await expect.poll(() => f.reads).toBe(connections + 1);
            await expect(section).toBeFocused();
          }
        });
      }
    }
  }
});

test("Search and details distinguish PR branches from descriptive emoji and session branches", async ({
  page,
}) => {
  const { path } = await personalPage(page);
  await fake(page);
  const title = "Release ❤️‍🔥";
  const headBranch = "topic/❤️‍🔥";
  const head = "topic/❤\\u{FE0F}\\u{200D}🔥";
  const baseBranch = "base/😀\ufe0f";
  const base = "base/😀\\u{FE0F}";
  const session = {
    id: randomUUID(),
    stoppedAt: date,
    gitContext: { state: "named", branch: "fix/1️⃣" },
  };
  await page.route("**/github-repository/pull-requests?*", (route) =>
    route.fulfill({
      json: {
        data: {
          ...common,
          items: [
            {
              ...pr,
              title,
              headBranch,
              baseBranch,
              labels: [{ ...labels[0], name: "Label 👩🏽‍💻" }],
              author: { ...author, login: "A👩🏽‍💻" },
            },
            { ...pages["pull-requests"].items[1], headBranch: null, baseBranch: null },
          ],
        },
      },
    }),
  );
  await page.route("**/tasks", (route) =>
    route.fulfill({ json: { data: [{ ...task, title: "Task 👩🏽‍💻" }] } }),
  );
  await page.route("**/completed-timer-sessions", (route) =>
    route.fulfill({ json: { data: [session] } }),
  );
  await page.goto(path);
  const main = page.getByRole("main");
  await expect(main).toContainText("Not available → Not available");
  const search = main.getByLabel("Search this page");
  for (const text of [headBranch, head, baseBranch, base, title, "Label 👩🏽‍💻", "A👩🏽‍💻"]) {
    await search.fill(text);
    await expect(main.getByRole("listitem")).toHaveCount(1);
    await expect(main.getByRole("listitem")).toContainText(head + " → " + base);
  }
  await capture(page, "branch-pair");
  await main.getByRole("button", { name: "#84 " + title }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(head + " → " + base);
  await expect(dialog).toContainText("Label 👩🏽‍💻");
  await dialog.getByRole("button", { name: "Link DevAxis work" }).click();
  await expect(dialog).toContainText("Task 👩🏽‍💻");
  await dialog.getByRole("button", { name: "Completed sessions" }).click();
  await expect(dialog).toContainText("fix/1\\u{FE0F}\u20e3");
  await capture(page, "branch-picker");
});

for (const loss of ["membership", "project", "session"] as const) {
  for (const source of ["picker", "CI", "link"] as const) {
    test(`Clears GitHub data on the first denied ${source} response after loss of ${loss}`, async ({
      page: owner,
      browser,
    }) => {
      await deleteE2eUsers([E2E_USERS.githubOwner.email, E2E_USERS.githubMember.email]);
      await signUp(owner, E2E_USERS.githubOwner);
      const workspace = await create(owner, "/api/v1/workspaces", { name: "Private workspace" });
      const base = "/api/v1/workspaces/" + workspace;
      const projectId = await create(owner, base + "/projects", { name: "Private project" });
      const api = base + "/projects/" + projectId;
      const path = api.replace("/api/v1", "/app") + "/github";
      const context = await browser.newContext({ baseURL: BASE_URL });
      const page = await context.newPage();
      let receive!: (route: Route) => void;
      const ci = new Promise<Route>((resolve) => {
        receive = resolve;
      });
      try {
        await signUp(page, E2E_USERS.githubMember);
        const membership = await addGitHubMember(workspace);
        const id = await create(owner, api + "/tasks", { title: "Private task", type: "BUG" });
        expect(
          (
            await owner.request.patch(api + "/tasks/" + id + "/assignee", {
              headers,
              data: { userId: membership.userId },
            })
          ).status(),
        ).toBe(200);
        // Only the initial repository data is synthetic. Send the denial request to the server.
        const f = await fake(page);
        await page.route("**/github-repository/ci-status?*", receive, { times: 1 });
        await page.goto(path + "?view=issues");
        await expect(page.getByText(issue.title)).toBeVisible();
        await page.getByRole("link", { name: "Pull requests", exact: true }).click();
        const title = page.getByRole("button", { name: /Search across active projects/ });
        const manage = page.getByRole("button", { name: /Manage links/ });
        await expect(title).toBeVisible();
        await expect(manage).toContainText(task.title);
        const pending = await ci;
        const dialog = page.getByRole("dialog");
        if (source === "CI") {
          await title.click();
          await expect(dialog).toContainText(sha);
        }
        const add = dialog.getByRole("button", { name: "Link task" });
        if (source === "link") {
          await manage.click();
          await expect(add).toBeEnabled();
          await expect(dialog).toContainText("Private task");
        }
        if (loss === "membership") {
          expect(
            (await owner.request.delete(base + "/members", { headers, data: membership })).status(),
          ).toBe(200);
        } else if (loss === "project") await removeGitHubProject(projectId);
        else {
          expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(
            true,
          );
        }

        // Save only the result of the DOM check before the browser leaves the page.
        await page.evaluate(() => {
          window.addEventListener(
            "beforeunload",
            () => {
              const alert = document.querySelector("main [role=alert]");
              sessionStorage.setItem(
                "denial",
                JSON.stringify({
                  notice: alert?.textContent,
                  focused: alert === document.activeElement,
                  controls: document.querySelectorAll(
                    'dialog, [aria-label="GitHub App repository"], aside, main button, main a, main li',
                  ).length,
                  privateData:
                    /Private (task|workspace|project)|Sam Rivera|northwind\/atlas|Connected|Improve project search|Search across active projects|676ae93/.test(
                      document.body.textContent,
                    ),
                }),
              );
            },
            { once: true },
          );
        });
        // A 204 keeps the old document available for late replies and Axe.
        // CI cases take the normal navigation directly.
        const reload = page.waitForRequest(
          (request) => request.isNavigationRequest() && request.url().includes(path),
        );
        if (source !== "CI") await keepDeniedDocument(page);
        const endpoint =
          source === "CI"
            ? "/github-repository/ci-status?"
            : source === "picker"
              ? "/tasks"
              : "/tasks/" + id + "/pull-request-links/from-github";
        const denied = page.waitForResponse((response) => response.url().includes(api + endpoint));
        let captured;
        if (source === "CI") captured = await responseBeforeNavigation(pending);
        else if (source === "picker") await manage.click();
        else await add.click();
        const response = await denied;
        expect(response.status()).toBe(loss === "session" ? 401 : 404);
        const body = captured ? captured.body : await response.json();
        expect(body.error.code).toBe(
          loss === "session"
            ? "UNAUTHENTICATED"
            : loss === "membership"
              ? "WORKSPACE_NOT_FOUND"
              : "NOT_FOUND",
        );
        await reload;
        if (source !== "CI") {
          const alert = page.getByRole("main").getByRole("alert");
          await expect(alert).toBeFocused();
          await pending.fulfill({ json: { data: { status: "available", items: [] } } });
          await page.keyboard.press("Escape");
          await expect(alert).toBeFocused();
          await expect(
            page.locator("dialog, [aria-label='GitHub App repository'], aside"),
          ).toHaveCount(0);
          await expect(title).toHaveCount(0);
          if (source === "picker" && loss === "membership") await capture(page, "denied");
          await page.reload();
        }
        async function finalPage() {
          await expect(
            page.getByRole("heading", {
              name: loss === "session" ? "Sign in" : "Page not found",
              exact: true,
            }),
          ).toBeVisible();
          await expect(page.locator("body")).not.toContainText(repo);
          await expect(page.locator("body")).not.toContainText(task.title);
          await expect(title).toHaveCount(0);
          expect(f.lists).toEqual(["issues", "pull-requests"]);
        }
        await finalPage();
        const state = await page.evaluate(() =>
          JSON.parse(sessionStorage.getItem("denial") ?? "null"),
        );
        expect(state).toEqual({
          notice: loss === "session" ? "You are signed out. Sign in again." : "Checking access…",
          focused: true,
          controls: 0,
          privateData: false,
        });

        await page.goBack();
        await finalPage();
        await page.goForward();
        await finalPage();
      } finally {
        await context.close();
      }
    });
  }
}

test("A missing session cursor or link keeps the GitHub dialog and repository", async ({
  page,
}) => {
  const { path } = await personalPage(page);
  await fake(page);
  const missing = { status: 404, json: { error: { code: "NOT_FOUND" } } };
  await page.route("**/completed-timer-sessions", (route) =>
    route.fulfill({ json: { data: [], pagination: { nextCursor: "second" } } }),
  );
  await page.route("**/completed-timer-sessions?cursor=second", (route) => route.fulfill(missing));
  await page.route("**/pull-request-links/" + task.linkId, (route) => route.fulfill(missing));
  await page.goto(path);
  await page.getByRole("button", { name: /Manage links/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Completed sessions" }).click();
  await dialog.getByRole("button", { name: "Next" }).click();
  const alert = dialog.getByRole("alert");
  await expect(alert).toHaveText("This action is no longer allowed. Reload the page.");
  await dialog.getByRole("button", { name: "Remove link" }).click();
  await expect(dialog.getByRole("heading", { name: "Remove link" })).toBeVisible();
  await expect(alert).toHaveText("This action is no longer allowed. Reload the page.");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("link", { name: repo })).toBeVisible();
  await expect(page.getByRole("button", { name: /Search across active projects/ })).toBeVisible();
});
