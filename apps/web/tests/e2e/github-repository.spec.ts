import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { bindE2eGitHubPullRequestWorkspace, seedGitHubRepository } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 } });

test("disconnects a saved connection on an archived project with GitHub unconfigured", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.githubRepository);
  await page.getByRole("link", { name: "Projects", exact: true }).press("Enter");
  await page.getByLabel("Project name").fill("Synthetic GitHub project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Synthetic GitHub project" })).toBeVisible();
  const projectPath = new URL(page.url()).pathname;
  const projectId = projectPath.split("/").at(-1)!;
  const pilot = page.getByRole("region", { name: "GitHub App repository" });
  await expect(pilot).toHaveCount(0);

  const manualLinks = page.getByRole("region", { name: "Repository links" });
  await manualLinks.getByLabel("GitHub URL").fill("https://github.com/Synthetic/Manual");
  await manualLinks.getByRole("button", { name: "Add link", exact: true }).press("Enter");
  await expect(manualLinks.getByRole("link")).toHaveAttribute(
    "href",
    "https://github.com/synthetic/manual",
  );
  await seedGitHubRepository(projectId);
  await expectPageCsp(page, await page.reload());
  await expect(pilot).toContainText("Synthetic/Repo");
  await expect(pilot.getByRole("link")).toHaveCount(0);
  await expect(pilot.getByRole("button", { name: "Check access" })).toHaveCount(0);

  await page.getByRole("button", { name: "Archive project" }).press("Enter");
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await pilot.getByRole("button", { name: "Disconnect" }).press("Enter");
  await expect(pilot).toHaveCount(0);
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
  await page.getByLabel("Project name").fill("Synthetic pull request project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Synthetic pull request project" })).toBeVisible();
  const projectPath = new URL(page.url()).pathname;
  const projectId = projectPath.split("/").at(-1)!;
  await seedGitHubRepository(projectId, true);

  const requests: string[] = [];
  const hostileTitle = `<img alt="injected">${"W".repeat(160)}`;
  const firstItem = {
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
        await route.fulfill({ json: { data: { items: [], hasNext: false } } });
        return;
      case "invalid-url":
        await route.fulfill({
          json: { data: { items: [{ ...firstItem, url: "javascript:alert(1)" }], hasNext: false } },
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
                      number: 41,
                      title: "Earlier pull request",
                      draft: false,
                      url: "https://github.com/Synthetic/Repo/pull/41",
                    },
              ],
              hasNext: requestedPage === "1",
            },
          },
        });
    }
  });
  await expectPageCsp(page, await page.reload());
  const pullRequests = page.getByRole("region", { name: "Open pull requests" });
  const load = pullRequests.getByRole("button", { name: "Load pull requests", exact: true });
  const retry = pullRequests.getByRole("button", { name: "Retry loading pull requests" });
  const next = pullRequests.getByRole("button", { name: "Next", exact: true });
  const previous = pullRequests.getByRole("button", { name: "Previous", exact: true });
  await expect(load).toBeVisible();
  expect(requests).toEqual([]);
  await load.press("Enter");
  const link = pullRequests.getByRole("link", { name: /#42/ });
  await expect(link).toHaveText(`#42 ${hostileTitle}`);
  await expect(link).toHaveAttribute("href", firstItem.url);
  await expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(pullRequests.locator("img")).toHaveCount(0);
  await expect(pullRequests.getByText("Draft", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expect(previous).toBeDisabled();
  await next.press("Enter");
  await expect(pullRequests.getByRole("link", { name: "#41 Earlier pull request" })).toBeVisible();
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
    await expect(page.getByRole("button", { name: "Review repository" })).toBeVisible();
  } finally {
    releaseRequest?.();
  }
  await expect(pullRequests).toHaveCount(0);
});
