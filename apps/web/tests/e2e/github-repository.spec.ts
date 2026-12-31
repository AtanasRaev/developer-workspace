import type { Page } from "@playwright/test";
import {
  projectSettings,
  projectTab,
  changeProjectState,
  newProjectTask,
  openCreatedTask,
} from "./support/new-project";
import { newProject, openCreatedProject } from "./support/new-project";
import { prFields, issueFields, linkedWork } from "./support/github-items";
import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import {
  ageGitHubE2eTimer,
  ageSessionPullRequestMerge,
  bindE2eGitHubPullRequestWorkspace,
  deleteE2eUsers,
  processSessionPullRequestMerge,
  seedGitHubRepository,
  seedSessionPullRequest,
  seedSessionPullRequestMerge,
} from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 } });

// Let the new project's disconnected read finish before changing the saved connection.
async function connectProject(page: Page, id: string) {
  await expect(page.getByText("This project has no connected GitHub repository.")).toBeVisible();
  await seedGitHubRepository(id, true);
}

async function readOverview(
  page: Page,
  view: "pull-requests" | "issues" | "commits" | "branches",
  requests: string[],
  path?: string,
) {
  // Use the case's own list fixture. Supply empty first pages for the other lists.
  const others = ["commits", "pull-requests", "issues"].filter((list) => list !== view);
  const seen: string[] = [];
  for (const list of others) {
    await page.route("**/github-repository/" + list + "?*", (route) => {
      const query = new URL(route.request().url()).searchParams;
      seen.push(list + ":" + query.get("page"));
      return route.fulfill({ json: { data: { items: [], hasNext: false, limitReached: false } } });
    });
  }
  await expectPageCsp(page, path ? await page.goto(path) : await page.reload());
  await expect(page.getByRole("heading", { name: "Recent commits" })).toBeVisible();
  expect(seen.sort()).toEqual(others.map((list) => list + ":1").sort());
  if (view !== "branches") {
    expect(requests).toEqual(["1"]);
    requests.length = 0;
  }
  for (const list of others) await page.unroute("**/github-repository/" + list + "?*");
}

test("disconnects a saved connection on an archived project with GitHub unconfigured", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.githubRepository);
  await page.getByRole("link", { name: "Projects", exact: true }).press("Enter");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic GitHub project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name: "Synthetic GitHub project" })).toBeVisible();
  const projectPath = new URL(page.url()).pathname;
  const projectId = projectPath.split("/").at(-1)!;
  const pilot = page.getByRole("region", { name: "GitHub App repository" });
  await expect(pilot).toHaveCount(0);

  await projectSettings(page);
  const manualLinks = page.getByRole("region", { name: "Repository links" });
  await manualLinks.getByLabel("GitHub URL").fill("https://github.com/Synthetic/Manual");
  await manualLinks.getByRole("button", { name: "Add link", exact: true }).press("Enter");
  await expect(manualLinks.getByRole("link")).toHaveAttribute(
    "href",
    "https://github.com/synthetic/manual",
  );
  await seedGitHubRepository(projectId);
  await expectPageCsp(page, await page.reload());
  await expect(page.getByRole("main")).toContainText("Synthetic/Repo");
  await page.getByRole("link", { name: "GitHub", exact: true }).press("Enter");
  await expect(pilot).toContainText("Synthetic/Repo");
  await expect(pilot.getByRole("link")).toHaveCount(0);
  await expect(pilot.getByRole("button", { name: "Check access" })).toHaveCount(0);

  await page.goto(projectPath);
  await changeProjectState(page);
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole("link", { name: "GitHub", exact: true }).press("Enter");
  await expect(pilot).toContainText("This project is archived");
  await pilot.getByRole("button", { name: "Disconnect" }).press("Enter");
  await expect(pilot).toContainText("Tasks, sessions and saved links stay");
  await pilot.getByRole("button", { name: "Confirm disconnect" }).press("Enter");
  await expect(pilot).toContainText("Not connected");
  await page.goto(projectPath);
  await expect(page.getByRole("main")).not.toContainText("Synthetic/Repo");
  await projectSettings(page);
  await expect(manualLinks.getByRole("link")).toHaveAttribute(
    "href",
    "https://github.com/synthetic/manual",
  );
  await expectPageCsp(page, await page.reload());
  await expect(pilot).toHaveCount(0);
});

test("loads open pull requests on demand and clears stale rows at 320 px", async ({ page }) => {
  await signUp(page, E2E_USERS.githubPullRequests);
  await expect(page).toHaveURL("/app");
  await bindE2eGitHubPullRequestWorkspace();
  await page.reload();
  await page.getByRole("link", { name: "Projects", exact: true }).press("Enter");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic pull request project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name: "Synthetic pull request project" })).toBeVisible();
  const projectPath = new URL(page.url()).pathname;
  const projectId = projectPath.split("/").at(-1)!;
  await connectProject(page, projectId);

  const requests: string[] = [];
  const hostileTitle = `<img alt="injected">${"W".repeat(160)}`;
  const firstItem = {
    ...prFields,
    number: 42,
    title: hostileTitle,
    draft: true,
    url: "https://github.com/Synthetic/Repo/pull/42",
  };
  let mode: "list" | "permission" | "access" | "temporary" | "invalid-url" | "empty" = "list";
  let hold: Promise<void> | null = null;
  let signalHeldRequest: (() => void) | undefined;
  await page.route("**/github-repository/pull-requests?*", async (route) => {
    const request = route.request();
    const query = new URL(request.url()).searchParams;
    expect(request.method()).toBe("GET");
    expect(query.get("revision")).toBe("1");
    const requestedPage = query.get("page")!;
    requests.push(requestedPage);
    if (hold) {
      signalHeldRequest?.();
      await hold;
    }

    switch (mode) {
      case "permission":
      case "access":
        await route.fulfill({
          status: 409,
          json: {
            error: {
              code: "CONFLICT",
              details: [
                { code: mode === "permission" ? "github_pr_permission" : "github_pr_access_lost" },
              ],
            },
          },
        });
        return;
      case "temporary":
        await route.fulfill({ status: 503, json: { error: { code: "SERVICE_UNAVAILABLE" } } });
        return;
      case "empty":
        await route.fulfill({ json: { data: { items: [], limitReached: false, hasNext: false } } });
        return;
      case "invalid-url":
        await route.fulfill({
          json: {
            data: {
              limitReached: false,
              items: [{ ...firstItem, url: "javascript:alert(1)" }],
              hasNext: false,
            },
          },
        });
        return;
      case "list":
        await route.fulfill({
          json: {
            data: {
              items: [
                requestedPage === "1"
                  ? firstItem
                  : {
                      ...prFields,
                      number: 41,
                      title: "Earlier pull request",
                      draft: false,
                      url: "https://github.com/Synthetic/Repo/pull/41",
                    },
              ],
              limitReached: false,
              hasNext: requestedPage === "1",
            },
          },
        });
    }
  });
  await readOverview(page, "pull-requests", requests);
  await page.getByRole("link", { name: "GitHub", exact: true }).press("Enter");
  const pullRequests = page.getByRole("region", { name: "Pull requests", exact: true });
  const load = pullRequests.getByRole("button", { name: "Reload", exact: true });
  const retry = pullRequests.getByRole("button", { name: "Retry", exact: true });
  const next = pullRequests.getByRole("button", { name: "Next", exact: true });
  const previous = pullRequests.getByRole("button", { name: "Previous", exact: true });
  await expect(load).toBeVisible();
  const link = pullRequests.getByRole("link", { name: /#42/ });
  await expect(link).toHaveAccessibleName(`Open on GitHub: #42 ${hostileTitle}`);
  await expect(pullRequests.getByRole("button", { name: /#42/ })).toHaveText(`#42 ${hostileTitle}`);
  await expect(link).toHaveAttribute("href", firstItem.url);
  await expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(pullRequests.locator("img")).toHaveCount(0);
  await expect(pullRequests.getByText("Draft", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expect(previous).toBeDisabled();
  await next.press("Enter");
  await expect(pullRequests.getByRole("link", { name: "#41 Earlier pull request" })).toBeVisible();
  await expect(
    pullRequests.getByRole("button", { name: "Back to first page", exact: true }),
  ).toBeVisible();
  await expect(next).toBeDisabled();
  await previous.press("Enter");
  await expect(link).toBeVisible();
  expect(requests).toEqual(["1", "2", "1"]);

  mode = "permission";
  await load.press("Enter");
  await expect(pullRequests.getByRole("alert")).toHaveText(
    "The GitHub App needs Pull requests: Read-only permission.",
  );
  await expect(link).toHaveCount(0);
  mode = "access";
  await retry.press("Enter");
  await expect(pullRequests.getByRole("alert")).toHaveText(
    "GitHub did not confirm access to this repository.",
  );
  mode = "temporary";
  await retry.press("Enter");
  await expect(pullRequests.getByRole("alert")).toHaveText(
    "Pull requests are temporarily unavailable. Try again later.",
  );
  mode = "empty";
  await retry.press("Enter");
  await expect(pullRequests.getByRole("status")).toHaveText("No open pull requests.");
  mode = "invalid-url";
  await load.press("Enter");
  await expect(pullRequests.getByRole("alert")).toHaveText(
    "Pull requests are temporarily unavailable. Try again later.",
  );
  await expect(pullRequests.getByRole("link")).toHaveCount(0);

  const heldRequestStarted = new Promise<void>((resolve) => {
    signalHeldRequest = resolve;
  });
  mode = "list";
  let releaseRequest: (() => void) | undefined;
  hold = new Promise<void>((resolve) => {
    releaseRequest = resolve;
  });
  try {
    await retry.press("Enter");
    await heldRequestStarted;
    await expect(pullRequests.getByRole("status")).toHaveText("Loading pull requests…");
    await page.getByRole("button", { name: "Disconnect", exact: true }).press("Enter");
    await page.getByRole("button", { name: "Confirm disconnect" }).press("Enter");
    await expect(page.getByRole("button", { name: "Review repository" })).toBeVisible();
  } finally {
    releaseRequest?.();
  }
  await expect(pullRequests).toHaveCount(0);
});

test("links a PR from a populated second page with the keyboard at 320 px", async ({ page }) => {
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
  await signUp(page, E2E_USERS.githubPullRequests);
  await expect(page).toHaveURL("/app");
  await bindE2eGitHubPullRequestWorkspace();
  await page.reload();
  await page.getByRole("link", { name: "Projects", exact: true }).press("Enter");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic picker project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name: "Synthetic picker project" })).toBeVisible();
  const projectPath = new URL(page.url()).pathname;
  await connectProject(page, projectPath.split("/").at(-1)!);
  const pages: string[] = [];
  let savedWork: object = linkedWork;
  const item = (number: number) => ({
    ...prFields,
    linkedWork: number === 22 ? savedWork : linkedWork,
    number,
    title: `Synthetic pull request ${number}`,
    draft: false,
    url: `https://github.com/Synthetic/Repo/pull/${number}`,
  });
  await page.route("**/github-repository/pull-requests?*", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("revision")).toBe("1");
    const pageNumber = query.get("page")!;
    pages.push(pageNumber);
    const first = pageNumber === "1";
    await route.fulfill({
      json: {
        data: {
          items: first ? Array.from({ length: 20 }, (_, i) => item(42 - i)) : [item(22)],
          limitReached: false,
          hasNext: first,
        },
      },
    });
  });
  await readOverview(page, "pull-requests", pages);
  await projectTab(page, "Tasks").press("Enter");
  const taskDialog = await newProjectTask(page);
  await taskDialog.getByLabel("Title").fill("Synthetic picker task");
  await taskDialog.getByLabel("Type", { exact: true }).selectOption("FEATURE");
  await page.getByRole("button", { name: "Create task" }).press("Enter");
  await openCreatedTask(page);
  await expect(page.getByRole("heading", { name: "Synthetic picker task" })).toBeVisible();
  const taskPath = new URL(page.url()).pathname;
  const savedUrl = "https://github.com/synthetic/repo/pull/22";
  const attempts: object[] = [];
  await page.route("**/pull-request-links/from-github", async (route) => {
    const request = route.request();
    expect(request.method()).toBe("POST");
    const payload = request.postDataJSON();
    expect(payload).toEqual({ number: 22, connectionRevision: 1, creationKey: expect.any(String) });
    attempts.push(payload);
    // The integration suite covers provider verification. Use the existing manual write path
    // to persist the browser fixture without making a GitHub request from the E2E server.
    const response = await route.fetch({
      url: request.url().replace(/\/from-github$/, ""),
      postData: JSON.stringify({ url: savedUrl, creationKey: payload.creationKey }),
    });
    expect(response.status()).toBe(201);
    savedWork = {
      ...linkedWork,
      tasks: [
        {
          id: taskPath.split("/").at(-1),
          linkId: (await response.json()).data.id,
          title: "Synthetic picker task",
          status: "TODO",
          archived: false,
          canRemove: true,
          revision: 1,
        },
      ],
    };
    if (attempts.length === 1) await route.abort();
    else await route.fulfill({ response });
  });

  const picker = page.getByRole("region", { name: "Pull requests", exact: true });
  const links = page.getByRole("region", { name: "Pull requests", exact: true });
  await expect(page.getByRole("link", { name: "Link work on GitHub page" })).toBeVisible();
  expect(pages).toEqual([]);
  await page.getByRole("link", { name: "Link work on GitHub page" }).press("Enter");
  await expect(picker.getByRole("listitem")).toHaveCount(20);
  await picker.getByRole("button", { name: "Next", exact: true }).press("Enter");
  await expect(picker.getByRole("listitem")).toHaveCount(1);
  await expect(picker.getByRole("link")).toHaveAttribute("href", item(22).url);
  await picker.getByRole("button", { name: "Previous", exact: true }).press("Enter");
  await expect(picker.getByRole("listitem")).toHaveCount(20);
  await picker.getByRole("button", { name: "Next", exact: true }).press("Enter");
  await expectNoHorizontalScroll(page);
  await expect(picker.getByRole("listitem")).toHaveCount(1);
  await picker.getByRole("button", { name: "Link work", exact: true }).press("Enter");
  await page.getByRole("button", { name: "Link task", exact: true }).press("Enter");
  const pickerAlert = page.getByRole("main").getByRole("alert");
  await expect(pickerAlert).toContainText("did not confirm");
  await expect(pickerAlert).toBeFocused();
  await page.getByRole("button", { name: "Retry", exact: true }).press("Enter");
  await expect(page.getByRole("dialog").getByRole("status")).toHaveText("Saved.");
  expect(pages.slice(0, 4)).toEqual(["1", "2", "1", "2"]);
  await page.keyboard.press("Escape");
  const manage = picker.getByRole("button", { name: /Manage links/ });
  await expect(manage).toContainText("Synthetic picker task");
  await manage.press("Enter");
  await expect(page.getByRole("dialog").getByRole("listitem")).toContainText("Already linked");
  await page.keyboard.press("Escape");
  await page.goto(taskPath);
  await expect(links.getByRole("link")).toHaveAttribute("href", savedUrl);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(pages).toEqual(["1", "2", "1", "2", "2"]);

  await expectPageCsp(page, await page.reload());
  await expect(links.getByRole("link")).toHaveAttribute("href", savedUrl);
  await expect(page.getByRole("button", { name: "Link work" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "GitHub App repository" })).toHaveCount(0);
  expect(pages).toEqual(["1", "2", "1", "2", "2"]);
  await links.getByRole("button", { name: "Edit link" }).press("Enter");
  await links.getByLabel("Label (optional)").fill("Reviewed");
  await links.getByRole("button", { name: "Save link" }).press("Enter");
  await expect(links.getByRole("link")).toContainText("Reviewed");
  await links.getByRole("button", { name: "Remove link" }).press("Enter");
  await links.getByRole("button", { name: "Confirm remove" }).press("Enter");
  await expect(page.getByRole("dialog").getByRole("status")).toHaveText("Link removed.");
  await expect(links.getByRole("link").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(links.getByRole("link")).toHaveCount(0);
  expect(pages).toEqual(["1", "2", "1", "2", "2"]);
  pages.length = 0;
  await readOverview(page, "pull-requests", pages, projectPath);
  await changeProjectState(page);
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await page.goto(taskPath);
  await expect(page.getByText("Links in an archived project are read-only.")).toBeVisible();
  expect(pages).toEqual([]);
  await expect(page.getByRole("link", { name: "Link work on GitHub page" })).toHaveCount(0);
});

test("links and removes a completed timer session PR with the keyboard at 320 px", async ({
  page,
}) => {
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
  await signUp(page, E2E_USERS.githubPullRequests);
  await expect(page).toHaveURL("/app");
  await bindE2eGitHubPullRequestWorkspace();
  await page.reload();
  await page.getByRole("link", { name: "Projects", exact: true }).press("Enter");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic timer session picker project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(
    page.getByRole("heading", { name: "Synthetic timer session picker project" }),
  ).toBeVisible();
  const projectPath = new URL(page.url()).pathname;
  const projectId = projectPath.split("/").at(-1)!;
  await connectProject(page, projectId);

  const pages: string[] = [];
  let savedWork: object = linkedWork;
  const item = (number: number) => ({
    ...prFields,
    linkedWork: number === 22 ? savedWork : linkedWork,
    number,
    title: `<img alt="injected">${"long title ".repeat(18)}`,
    draft: false,
    url: `https://github.com/Synthetic/Repo/pull/${number}`,
  });
  await page.route("**/github-repository/pull-requests?*", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("revision")).toBe("1");
    const pageNumber = query.get("page")!;
    pages.push(pageNumber);
    const first = pageNumber === "1";
    await route.fulfill({
      json: {
        data: {
          items: first ? Array.from({ length: 20 }, (_, i) => item(42 - i)) : [item(22)],
          limitReached: false,
          hasNext: first,
        },
      },
    });
  });
  const attempts: object[] = [];
  await page.route("**/completed-timer-sessions/*/pull-request", async (route) => {
    const request = route.request();
    if (request.method() === "DELETE") return route.continue();
    expect(request.method()).toBe("POST");
    const input = request.postDataJSON();
    expect(input).toEqual({ number: 22, connectionRevision: 1, creationKey: expect.any(String) });
    attempts.push(input);
    const sessionId = new URL(request.url()).pathname.split("/").at(-2)!;
    const id = await seedSessionPullRequest(sessionId, projectId, input.creationKey, input.number);
    savedWork = {
      ...linkedWork,
      sessions: [
        {
          id: sessionId,
          linkId: id,
          canRemove: true,
          stoppedAt: "2026-07-01T10:00:00.000Z",
          gitContext: null,
        },
      ],
    };
    if (attempts.length === 1) await route.abort();
    else await route.fulfill({ status: 201, json: { data: { id, revision: 1 } } });
  });

  await readOverview(page, "pull-requests", pages);
  await page.getByRole("link", { name: "All entries", exact: true }).press("Enter");
  const sessions = page.getByRole("region", { name: "Completed timer sessions" });
  await expect(sessions.getByText("No completed timer sessions on this page.")).toBeVisible();
  await page.getByRole("button", { name: "Start timer" }).press("Enter");
  await expect(page.getByRole("button", { name: "Stop timer" })).toBeVisible();
  await ageGitHubE2eTimer(projectId);
  await page.getByRole("button", { name: "Stop timer" }).press("Enter");
  const timePath = page.url();
  const load = sessions.getByRole("link", { name: "Link work on GitHub page" });
  await expect(load).toBeVisible();
  expect(pages).toEqual([]);
  await load.press("Enter");
  const picker = page.getByRole("region", { name: "Pull requests", exact: true });
  await expect(picker.getByRole("listitem")).toHaveCount(20);
  await picker.getByRole("button", { name: "Next", exact: true }).press("Enter");
  await expect(picker.getByRole("listitem")).toHaveCount(1);
  await expect(picker.getByRole("link")).toHaveAttribute("href", item(22).url);
  await expect(picker.locator("img")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await expect(picker.getByRole("listitem")).toHaveCount(1);
  await picker.getByRole("button", { name: "Link work", exact: true }).press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Completed sessions" }).press("Enter");
  await dialog.getByRole("button", { name: "Link session" }).press("Enter");
  await expect(dialog.getByRole("alert")).toBeFocused();
  await dialog.getByRole("button", { name: "Retry", exact: true }).press("Enter");
  await expect(dialog).toContainText("Saved.");
  expect(pages.slice(0, 2)).toEqual(["1", "2"]);
  await page.keyboard.press("Escape");
  const manage = picker.getByRole("button", { name: /Manage links/ });
  await expect(manage).toContainText("1 session");
  await manage.press("Enter");
  await dialog.getByRole("button", { name: "Completed sessions" }).press("Enter");
  await expect(dialog.getByRole("listitem")).toContainText("Already linked");
  await page.keyboard.press("Escape");
  await page.goto(timePath);
  const saved = sessions.getByRole("link", {
    name: "Open saved pull request (Synthetic/Repo #22)",
  });
  const destinationPath = /\/completed-timer-sessions\/[a-f0-9-]+\/pull-request\/[a-f0-9-]+$/;
  await expect(saved).toHaveAttribute("href", destinationPath);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  const merged = sessions.getByText(/^Merged /);
  await expect(merged).toHaveCount(0);
  await sessions.getByRole("button", { name: "Remove pull request" }).press("Enter");
  await expect(sessions.getByRole("button", { name: "Confirm remove" })).toBeVisible();
  await sessions.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(saved).toHaveAttribute("href", destinationPath);
  await seedSessionPullRequestMerge(projectId, 22);
  await expectPageCsp(page, await page.reload());
  await expect(sessions.getByText("Merge marker pending")).toBeVisible();
  await expect(merged).toHaveCount(0);
  await ageSessionPullRequestMerge(projectId);
  await expectPageCsp(page, await page.reload());
  await expect(sessions.getByText("Merge marker delayed")).toBeVisible();
  await expect(merged).toHaveCount(0);
  await processSessionPullRequestMerge();
  await expectPageCsp(page, await page.reload());
  await expect(sessions.getByText("Merge marker delayed")).toHaveCount(0);
  await expect(saved).toHaveAttribute("href", destinationPath);
  await expect(merged).toBeVisible();
  await expect(merged.locator("time")).toHaveAttribute("datetime", "2026-07-01T12:34:56.000Z");
  await expectNoHorizontalScroll(page);
  expect(pages).toEqual(["1", "2", "2"]);
  await sessions.getByRole("button", { name: "Remove pull request" }).press("Enter");
  await sessions.getByRole("button", { name: "Confirm remove" }).press("Enter");
  await expect(page.getByRole("dialog").getByRole("status")).toHaveText("Link removed.");
  await expect(sessions.getByRole("link").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(saved).toHaveCount(0);
  await expect(merged).toHaveCount(0);
  await expect(load).toBeVisible();
  await page.reload();
  await expect(saved).toHaveCount(0);
  expect(pages).toEqual(["1", "2", "2"]);
});

test("loads branches only on request, with keyboard paging at 320 px", async ({ page }) => {
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
  await signUp(page, E2E_USERS.githubPullRequests);
  await expect(page).toHaveURL("/app");
  await bindE2eGitHubPullRequestWorkspace();
  await page.reload();
  await page.getByRole("link", { name: "Projects", exact: true }).press("Enter");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic branch project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name: "Synthetic branch project" })).toBeVisible();
  const projectId = new URL(page.url()).pathname.split("/").at(-1)!;
  await connectProject(page, projectId);

  const hostileName = `feature/<img/onerror=alert(1)>-${"W".repeat(300)}`;
  const requests: string[] = [];
  let reason: string | null = null;
  let empty = false;
  await page.route("**/github-repository/branches?*", async (route) => {
    const request = route.request();
    expect(request.method()).toBe("GET");
    const query = new URL(request.url()).searchParams;
    expect(query.get("revision")).toBe("1");
    const requestedPage = query.get("page")!;
    requests.push(requestedPage);

    if (reason) {
      await route.fulfill({
        status: reason === "temporary" ? 503 : 409,
        json: { error: { details: [{ code: reason }] } },
      });
      return;
    }
    await route.fulfill({
      json: {
        data: {
          items: (empty ? [] : requestedPage === "1" ? [hostileName] : ["release/second-page"]).map(
            (name) => ({ name, linkedWork, lastCommit: null, isDefault: null, comparison: null }),
          ),
          details: "unavailable",
          names: empty ? [] : requestedPage === "1" ? [hostileName] : ["release/second-page"],
          hasNext: !empty && requestedPage === "1",
          limitReached: false,
        },
      },
    });
  });
  await readOverview(page, "branches", requests);
  expect(requests).toEqual([]);
  await expectPageCsp(
    page,
    await page.goto(new URL(page.url()).pathname + "/github?view=branches"),
  );
  const branches = page.getByRole("region", { name: "Branches", exact: true });
  const load = branches.getByRole("button", { name: "Reload", exact: true });
  const next = branches.getByRole("button", { name: "Next", exact: true });
  const previous = branches.getByRole("button", { name: "Previous", exact: true });
  const retry = branches.getByRole("button", { name: "Retry", exact: true });
  await expect(load).toBeVisible();
  await expect(branches.getByRole("listitem").getByRole("button").first()).toHaveText(hostileName);
  await expect(branches.getByRole("link")).toHaveCount(0);
  await expect(branches.locator("img")).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  await expect(previous).toBeDisabled();
  await load.press("Tab");
  await previous.press("Tab");
  await expect(next).toBeFocused();
  reason = "temporary";
  await next.press("Enter");
  await expect(branches.getByRole("alert")).toHaveText(
    "Branches are temporarily unavailable. Try again later.",
  );
  reason = null;
  await retry.press("Enter");
  await expect(branches.getByRole("listitem").getByRole("button").first()).toHaveText(
    "release/second-page",
  );
  await expect(
    branches.getByRole("button", { name: "Back to first page", exact: true }),
  ).toBeVisible();
  await expect(next).toBeDisabled();
  await previous.press("Space");
  await expect(branches.getByRole("listitem").getByRole("button").first()).toHaveText(hostileName);
  expect(requests).toEqual(["1", "2", "2", "1"]);

  reason = "github_branch_permission";
  await load.press("Enter");
  await expect(branches.getByRole("alert")).toHaveText(
    "The GitHub App needs Contents: Read-only permission.",
  );
  reason = "github_branch_access_lost";
  await retry.press("Enter");
  await expect(branches.getByRole("alert")).toHaveText(
    "GitHub did not confirm access to this repository.",
  );
  reason = "github_revision";
  await retry.press("Enter");
  await expect(branches.getByRole("alert")).toHaveText(
    "The connection or link changed. Reload the page.",
  );
  reason = null;
  empty = true;
  await retry.press("Enter");
  await expect(branches.getByRole("status")).toHaveText("No branches.");
  expect(requests).toEqual(["1", "2", "2", "1", "1", "1", "1", "1"]);

  await expectPageCsp(page, await page.reload());
  await expect(load).toBeVisible();
  await expect(branches.getByRole("listitem")).toHaveCount(0);
  await expect.poll(() => requests.length).toBe(9);
  await expectNoHorizontalScroll(page);
});

test("loads issues on demand and keeps a filtered page navigable at 320 px", async ({ page }) => {
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
  await signUp(page, E2E_USERS.githubPullRequests);
  await expect(page).toHaveURL("/app");
  await bindE2eGitHubPullRequestWorkspace();
  await page.reload();
  await page.getByRole("link", { name: "Projects", exact: true }).press("Enter");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic issue project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name: "Synthetic issue project" })).toBeVisible();
  const projectId = new URL(page.url()).pathname.split("/").at(-1)!;
  await connectProject(page, projectId);

  const hostileTitle = `<img alt="injected">${"W".repeat(180)}`;
  const firstItem = {
    ...issueFields,
    number: 42,
    title: hostileTitle,
    state: "open",
    url: "https://github.com/Synthetic/Repo/issues/42",
  };
  const lastItem = {
    ...issueFields,
    number: 11,
    title: "An earlier issue",
    state: "closed",
    url: "https://github.com/Synthetic/Repo/issues/11",
  };
  const requests: string[] = [];
  let mode: "list" | "unsafe" | "empty" = "list";
  await page.route("**/github-repository/issues?*", async (route) => {
    const request = route.request();
    expect(request.method()).toBe("GET");
    const query = new URL(request.url()).searchParams;
    const requestedPage = query.get("page")!;
    expect([...query.entries()].sort()).toEqual([
      ["page", requestedPage],
      ["revision", "1"],
    ]);
    requests.push(requestedPage);

    const first = requestedPage === "1";
    const middle = requestedPage === "2";
    const items = first ? [firstItem] : middle ? [] : [lastItem];
    await route.fulfill({
      json: {
        data: {
          items:
            mode === "unsafe"
              ? [{ ...firstItem, url: "javascript:alert(1)" }]
              : mode === "empty"
                ? []
                : items,
          hasNext: mode === "list" && (first || middle),
          limitReached: false,
          filteredPullRequests: mode === "list" ? (middle ? 20 : first ? 19 : 0) : 0,
        },
      },
    });
  });

  await readOverview(page, "issues", requests);
  await expectPageCsp(page, await page.goto(new URL(page.url()).pathname + "/github?view=issues"));
  const issues = page.getByRole("region", { name: "Issues", exact: true });
  const load = issues.getByRole("button", { name: "Reload", exact: true });
  const status = issues.getByRole("status");
  const previous = issues.getByRole("button", { name: "Previous", exact: true });
  const next = issues.getByRole("button", { name: "Next", exact: true });
  const rows = issues.getByRole("listitem");
  await expect(load).toBeVisible();
  await expect(status).toContainText("Issues page 1");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(hostileTitle);
  await expect(rows.first()).toContainText("#42");
  await expect(rows.first()).toContainText("Open");
  const link = rows.first().getByRole("link");
  await expect(link).toHaveAttribute("href", firstItem.url);
  await expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(issues.locator("img")).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  await expect(previous).toBeDisabled();
  await previous.focus();
  await page.keyboard.press("Tab");
  await expect(next).toBeFocused();
  await page.keyboard.press("Space");
  await expect(status).toContainText("Issues page 2");
  await expect(issues).toContainText("No issues on this page.");
  await expect(rows).toHaveCount(0);
  await expect(previous).toBeEnabled();
  await expect(next).toBeEnabled();
  await expect(next).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status).toContainText("Issues page 3");
  await expect(rows.first()).toContainText(lastItem.title);
  await expect(rows.first()).toContainText("Closed");
  await expect(next).toBeDisabled();
  await page.keyboard.press("Shift+Tab");
  await expect(previous).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status).toContainText("Issues page 2");
  expect(requests).toEqual(["1", "2", "3", "2"]);

  mode = "unsafe";
  await issues.getByRole("button", { name: "Back to first page", exact: true }).press("Enter");
  await expect(issues.getByRole("alert")).toBeVisible();
  await expect(issues.getByRole("link")).toHaveCount(0);
  mode = "empty";
  await issues.getByRole("button", { name: "Retry", exact: true }).press("Enter");
  await expect(issues).toContainText("No issues.");
  await expect(next).toBeDisabled();
  expect(requests).toEqual(["1", "2", "3", "2", "1", "1"]);

  await expectPageCsp(page, await page.reload());
  await expect(load).toBeVisible();
  await expect(rows).toHaveCount(0);
  await expect.poll(() => requests.length).toBe(7);
  await expectNoHorizontalScroll(page);
});

test("loads default branch commits on demand, with keyboard paging at 320 px", async ({ page }) => {
  await deleteE2eUsers([E2E_USERS.githubPullRequests.email]);
  await signUp(page, E2E_USERS.githubPullRequests);
  await expect(page).toHaveURL("/app");
  await bindE2eGitHubPullRequestWorkspace();
  await page.reload();
  await page.getByRole("link", { name: "Projects", exact: true }).press("Enter");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic commit project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name: "Synthetic commit project" })).toBeVisible();
  const projectId = new URL(page.url()).pathname.split("/").at(-1)!;
  await connectProject(page, projectId);

  const hostileSubject = `<img alt="injected">${"W".repeat(180)}`;
  const committedAt = "2026-09-11T12:34:56.000Z";
  const commit = (number: number, subject: string) => {
    const sha = number.toString(16).padEnd(40, "a");
    return {
      linkedWork,
      author: null,
      sha,
      subject,
      committedAt,
      url: `https://github.com/Synthetic/Repo/commit/${sha}`,
    };
  };
  const firstCommit = commit(42, hostileSubject);
  const secondPageCommit = commit(22, "An older commit");
  const requests: string[] = [];
  let mode: "list" | "empty" | "unsafe" = "list";
  await page.route("**/github-repository/commits?*", async (route) => {
    const request = route.request();
    expect(request.method()).toBe("GET");
    const query = new URL(request.url()).searchParams;
    const requestedPage = query.get("page")!;
    expect([...query.entries()].sort()).toEqual([
      ["page", requestedPage],
      ["revision", "1"],
    ]);
    requests.push(requestedPage);
    const first = requestedPage === "1";
    const items = first
      ? [
          firstCommit,
          ...Array.from({ length: 19 }, (_, i) => commit(41 - i, `Synthetic commit ${41 - i}`)),
        ]
      : [secondPageCommit];
    await route.fulfill({
      json: {
        data: {
          items:
            mode === "unsafe"
              ? [{ ...firstCommit, url: "javascript:alert(1)" }]
              : mode === "empty"
                ? []
                : items,
          hasNext: mode === "list" && first,
          limitReached: false,
        },
      },
    });
  });

  await readOverview(page, "commits", requests);
  await expectPageCsp(page, await page.goto(new URL(page.url()).pathname + "/github?view=commits"));
  const commits = page.getByRole("region", { name: "Commits", exact: true });
  const load = commits.getByRole("button", { name: "Reload", exact: true });
  const controls = commits.getByRole("navigation", { name: "Commits pages" });
  const previous = controls.getByRole("button", { name: "Previous", exact: true });
  const next = controls.getByRole("button", { name: "Next", exact: true });
  await expect(load).toBeVisible();
  await expect(commits.getByRole("status")).toContainText("Commits page 1");
  await expect(commits).toContainText(/live view/i);
  const rows = commits.getByRole("listitem");
  await expect(rows).toHaveCount(20);
  const firstRow = rows.first();
  await expect(firstRow).toContainText(hostileSubject);
  await expect(firstRow).toContainText(firstCommit.sha.slice(0, 7));
  await expect(firstRow).toContainText("Committed");
  await expect(firstRow.locator("time")).toHaveAttribute("datetime", committedAt);
  const link = firstRow.getByRole("link", { name: /Open commit on GitHub/ });
  await expect(link).toHaveAttribute("href", firstCommit.url);
  await expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(commits.locator("img")).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  await expect(previous).toBeDisabled();
  await previous.focus();
  await page.keyboard.press("Tab");
  await expect(next).toBeFocused();
  await page.keyboard.press("Space");
  await expect(commits.getByRole("status")).toContainText("Commits page 2");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(secondPageCommit.subject);
  await expect(commits.getByRole("button", { name: "Back to first page" })).toBeVisible();
  await expect(next).toBeDisabled();
  await page.keyboard.press("Shift+Tab");
  await expect(previous).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(20);
  expect(requests).toEqual(["1", "2", "1"]);

  mode = "unsafe";
  await load.press("Enter");
  await expect(commits.getByRole("alert")).toHaveText(
    "Commits are temporarily unavailable. Try again later.",
  );
  await expect(commits.getByRole("link")).toHaveCount(0);
  mode = "empty";
  await commits.getByRole("button", { name: "Retry", exact: true }).press("Enter");
  await expect(commits.getByRole("status")).toContainText("No commits on the default branch.");
  expect(requests).toEqual(["1", "2", "1", "1", "1"]);

  await expectPageCsp(page, await page.reload());
  await expect(load).toBeVisible();
  await expect(rows).toHaveCount(0);
  await expect.poll(() => requests.length).toBe(6);
  await expectNoHorizontalScroll(page);
});
