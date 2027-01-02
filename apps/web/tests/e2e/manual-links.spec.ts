import { checkDraftSignOut } from "./support/unsaved-sign-out";
import { openPersonal } from "./support/overview";
import {
  projectSettings,
  projectTab,
  changeProjectState,
  newProjectTask,
  openCreatedTask,
} from "./support/new-project";
import { newProject, openCreatedProject } from "./support/new-project";
import type { Locator, Page } from "@playwright/test";
import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";

test.use({ viewport: { width: 320, height: 640 } });

async function createProject(page: Page, user: { name: string; email: string }) {
  await signUp(page, user);
  await expect(page).toHaveURL("/app");
  await openPersonal(page, "Projects");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic links project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(
    page.getByRole("heading", { level: 1, name: "Synthetic links project" }),
  ).toBeVisible();
  const path = new URL(page.url()).pathname;
  await projectSettings(page);
  return path;
}

async function createTask(page: Page) {
  await projectTab(page, "Tasks").press("Enter");
  const taskDialog = await newProjectTask(page);
  await taskDialog.getByLabel("Title").fill("Synthetic review task");
  await taskDialog.getByLabel("Type", { exact: true }).selectOption("FEATURE");
  await page.getByRole("button", { name: "Create task" }).press("Enter");
  await openCreatedTask(page);
  await expect(
    page.getByRole("heading", { level: 1, name: "Synthetic review task" }),
  ).toBeVisible();
  return new URL(page.url()).pathname;
}

function savedLink(section: Locator, url: string) {
  return section.getByRole("link").filter({ hasText: url });
}

async function add(section: Locator, url: string, label: string) {
  await section.getByLabel("GitHub URL").fill(url);
  await section.getByLabel("Label (optional)").fill(label);
  await section.getByRole("button", { name: "Add link", exact: true }).press("Enter");
}

async function edit(section: Locator, url: string, label: string) {
  await pressEnabled(section.getByRole("button", { name: "Edit link", exact: true }));
  const field = section.getByLabel("GitHub URL");
  await expect(field).toBeFocused();
  await field.fill(url);
  await section.getByLabel("Label (optional)").fill(label);
  await section.getByRole("button", { name: "Save link", exact: true }).press("Enter");
}

async function remove(section: Locator, url: string, page?: Page) {
  const remove = section.getByRole("button", { name: "Remove link", exact: true });
  await pressEnabled(remove);
  const cancel = section.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeFocused();
  await cancel.press("Enter");
  await expect(savedLink(section, url)).toBeVisible();
  await expect(section.getByRole("heading")).toBeFocused();
  await remove.press("Enter");
  await section.getByRole("button", { name: "Confirm remove", exact: true }).press("Enter");
  if (page) {
    await expect(page.getByRole("dialog").getByRole("status")).toHaveText("Link removed.");
    await expect(savedLink(section, url)).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await expect(savedLink(section, url)).toHaveCount(0);
}

test("edits project and task links by keyboard at 320 px and keeps archived links readable", async ({
  page,
}) => {
  let destinationRequests = 0;
  await page.route("https://github.com/**", async (route) => {
    destinationRequests += 1;
    await route.abort();
  });
  const projectPath = await createProject(page, E2E_USERS.manualLinks);
  const repositories = page.getByRole("region", { name: "Repository links" });
  await expect(repositories.getByText("No repository links.")).toBeVisible();
  await add(repositories, "http://github.com/devws/repo", "");
  const alert = repositories.getByRole("alert");
  await expect(alert).toContainText("Enter a valid GitHub repository URL.");
  await expect(alert).toBeFocused();
  await expect(repositories.getByLabel("GitHub URL")).toHaveAttribute("aria-invalid", "true");
  await expect(repositories.getByRole("link")).toHaveCount(0);

  const raw = `HTTPS://GitHub.COM/DevWS/${"W".repeat(90)}/`;
  const url = raw.toLowerCase().slice(0, -1);
  const markup = "<b>release notes</b>";
  await add(repositories, raw, markup);
  const repo = savedLink(repositories, url);
  await expect(repo).toHaveText(markup + url);
  await expect(repo).toHaveAttribute("href", url);
  await expect(repo).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(repo).not.toHaveAttribute("target", "_blank");
  await expect(repositories.locator("b")).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  const replacement = "https://github.com/devws/edited";
  await edit(repositories, replacement, "Updated repository");
  await expect(savedLink(repositories, replacement)).toContainText("Updated repository");
  await expect(repo).toHaveCount(0);
  await expectPageCsp(page, await page.reload());
  await expect(savedLink(repositories, replacement)).toBeVisible();
  await remove(repositories, replacement);
  await add(repositories, replacement, "");
  await expect(savedLink(repositories, replacement)).toBeVisible();

  const taskPath = await createTask(page);
  const pullRequests = page.getByRole("region", { name: "Pull requests" });
  await add(pullRequests, "https://github.com/devws/another/pull/42", "Review");
  await expect(savedLink(pullRequests, "https://github.com/devws/another/pull/42")).toBeVisible();
  const review = "https://github.com/devws/another/pull/43";
  await edit(pullRequests, review, "W".repeat(120));
  await expect(savedLink(pullRequests, review)).toBeVisible();
  await expectNoHorizontalScroll(page);
  await remove(pullRequests, review, page);
  await add(pullRequests, review, "Keep after archive");
  await expect(savedLink(pullRequests, review)).toBeVisible();

  await page.goto(projectPath);
  await changeProjectState(page);
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await expect(savedLink(repositories, replacement)).toBeVisible();
  await expect(repositories.getByRole("button")).toHaveCount(0);
  await page.goto(taskPath);
  await expect(savedLink(pullRequests, review)).toBeVisible();
  await expect(pullRequests.getByRole("button")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  expect(destinationRequests).toBe(0);
});

test("retries the same request after the first response is lost", async ({ page }) => {
  const projectPath = await createProject(page, E2E_USERS.manualLinksRetry);
  const endpoint = projectPath.replace(/^\/app/, "/api/v1") + "/repository-links";
  let firstBody: unknown;
  await page.route(
    endpoint,
    async (route) => {
      firstBody = route.request().postDataJSON();
      expect((await route.fetch()).status()).toBe(201);
      await route.abort();
    },
    { times: 1 },
  );
  const section = page.getByRole("region", { name: "Repository links" });
  const url = "https://github.com/devws/retry";
  await add(section, url, "Saved once");
  const retry = section.getByRole("button", { name: "Retry add", exact: true });
  await expect(retry).toBeVisible();
  await expect(section.getByLabel("GitHub URL")).toBeDisabled();
  await checkDraftSignOut(page, true);
  expect(firstBody).toMatchObject({ creationKey: expect.any(String), url, label: "Saved once" });

  const retryResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === endpoint,
  );
  await retry.press("Enter");
  const response = await retryResponse;
  expect(response.request().postDataJSON()).toEqual(firstBody);
  expect(response.status()).toBe(201);
  await expect(savedLink(section, url)).toHaveCount(1);
  await expect(savedLink(section, url)).toHaveText("Saved once" + url);

  const {
    data: [link],
  } = await (await page.request.get(endpoint)).json();
  for (const [path, allow] of [
    [endpoint, "GET, HEAD, OPTIONS, POST"],
    [`${endpoint}/${link.id}`, "OPTIONS, PATCH, DELETE"],
  ] as const) {
    const options = await page.request.fetch(path, { method: "OPTIONS" });
    expect(options.status()).toBe(204);
    expect(options.headers().allow).toBe(allow);
    const unsupported = await page.request.put(path);
    expect(unsupported.status()).toBe(405);
    expect(unsupported.headers().allow).toBe(allow);
  }
});
