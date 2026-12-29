import { newProject, openCreatedProject } from "./support/new-project";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";

test.use({ viewport: { width: 320, height: 640 } });

async function createProject(page: Page, user: { name: string; email: string }) {
  await signUp(page, user);
  await expect(page).toHaveURL("/app");
  await page.getByRole("link", { name: "Projects", exact: true }).press("Enter");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { level: 1, name: "Synthetic project" })).toBeVisible();
  return new URL(page.url()).pathname;
}

async function openTasks(page: Page) {
  await page.getByRole("link", { name: "Tasks", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Tasks" })).toBeVisible();
}

async function fillNewTask(page: Page, title: string) {
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Type", { exact: true }).selectOption("FEATURE");
}

test("creates, edits, completes, reopens, and reads archived tasks at 320 px", async ({ page }) => {
  const projectPath = await createProject(page, E2E_USERS.tasks);
  const history = page.getByRole("list", { name: "Rate history" });
  for (const amount of ["15", "20"]) {
    await page.getByLabel("Hourly rate", { exact: true }).fill(amount);
    await page.getByRole("button", { name: "Save rate" }).press("Enter");
    await expect(history.getByText(`${amount}.0000 EUR`, { exact: true })).toBeVisible();
  }

  await openTasks(page);
  await expectNoHorizontalScroll(page);
  await expect(page.getByLabel("Priority")).toHaveValue("NORMAL");
  await expect(page.getByLabel("Status", { exact: true })).toHaveValue("TODO");
  await expect(page.getByLabel("Type", { exact: true })).toHaveValue("");

  const title = "W".repeat(200);
  const beginning = 'First line\n<strong data-test-task="marker">Still plain text</strong>\n';
  const description = beginning + "🦊".repeat(4_000 - [...beginning].length);
  await fillNewTask(page, title);
  const descriptionField = page.getByLabel("Description");
  await descriptionField.fill(description + "🦊");
  const create = page.getByRole("button", { name: "Create task" });
  await create.press("Enter");
  const alert = page.getByRole("main").getByRole("alert");
  await expect(alert).toContainText("4,000 Unicode code points");
  await expect(alert).toBeFocused();
  await expect(descriptionField).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("link", { name: title, exact: true })).toHaveCount(0);

  await descriptionField.fill(description);
  await create.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
  const taskPath = new URL(page.url()).pathname;
  await expectPageCsp(page, await page.reload());
  await expect(descriptionField).toHaveValue(description);
  const displayedDescription = page.getByRole("definition").filter({ hasText: "Still plain text" });
  await expect(displayedDescription).toBeVisible();
  expect(await displayedDescription.textContent()).toBe(description);
  await expect(displayedDescription).toHaveCSS("white-space", "pre-wrap");
  await expect(page.locator('[data-test-task="marker"]')).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  await page.getByLabel("Title").fill("Rename task");
  await page.getByLabel("Status", { exact: true }).selectOption("DONE");
  await page.getByLabel("Priority").selectOption("HIGH");
  await page.getByLabel("Type", { exact: true }).selectOption("BUG");
  await page.getByRole("button", { name: "Save task" }).press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Rename task" })).toBeVisible();
  await page.getByRole("link", { name: "Back to tasks" }).press("Enter");
  const taskLink = page.getByRole("link", { name: "Rename task", exact: true });
  const taskRow = page.getByRole("listitem").filter({ has: taskLink });
  await expect(taskRow).toContainText("Bug");
  await expect(taskRow).toContainText("High");
  await expect(taskRow).toContainText("Done");

  await taskLink.press("Enter");
  await expect(page).toHaveURL(taskPath);
  const edit = page.getByRole("region", { name: "Edit task" });
  const status = edit.getByLabel("Status", { exact: true });
  await expect(status).toHaveValue("DONE");
  await status.selectOption("IN_PROGRESS");
  await edit.getByRole("button", { name: "Save task" }).press("Enter");
  await expect(page.getByRole("definition").filter({ hasText: /^In progress$/ })).toBeVisible();
  await page.getByRole("link", { name: "Back to tasks" }).press("Enter");
  await expect(taskRow).toContainText("In progress");
  await taskLink.press("Enter");
  await page.getByRole("button", { name: "Archive task" }).press("Enter");
  await expect(page.getByText("Archived task", { exact: true })).toBeVisible();
  await expect(edit).toHaveCount(0);
  await page.getByRole("link", { name: "Back to tasks" }).press("Enter");
  await expect(taskRow.getByText("Archived", { exact: true })).toBeVisible();
  await taskLink.press("Enter");
  await page.getByRole("button", { name: "Restore task" }).press("Enter");
  await expect(status).toHaveValue("IN_PROGRESS");
  await page.getByRole("link", { name: "Back to tasks" }).press("Enter");
  await expect(taskRow).not.toContainText("Archived");
  await page.getByRole("link", { name: "Back to project" }).press("Enter");
  await expect(page).toHaveURL(projectPath);
  await expect(history.getByText("20.0000 EUR", { exact: true })).toBeVisible();
  await expect(history.getByText("15.0000 EUR", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Archive project" }).press("Enter");
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save rate" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Archive project" })).toHaveCount(0);
  await expect(history.getByText("20.0000 EUR", { exact: true })).toBeVisible();
  await expect(history.getByText("15.0000 EUR", { exact: true })).toBeVisible();

  await openTasks(page);
  await expect(page.getByText("This project is archived. Tasks are read-only.")).toBeVisible();
  await expect(create).toHaveCount(0);
  await taskLink.press("Enter");
  await expect(page).toHaveURL(taskPath);
  await expect(page.getByRole("button", { name: "Save task" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Archive task" })).toHaveCount(0);
  await expect(displayedDescription).toBeVisible();
  expect(await displayedDescription.textContent()).toBe(description);
  await expectNoHorizontalScroll(page);
});

test("reloads the winning task edit after a stale save", async ({ page }) => {
  await createProject(page, E2E_USERS.taskConflict);
  await openTasks(page);
  await fillNewTask(page, "Original task");
  await page.getByRole("button", { name: "Create task" }).press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Original task" })).toBeVisible();

  const taskApi = new URL(page.url()).pathname.replace(/^\/app/, "/api/v1");
  const winner = await page.request.patch(taskApi, {
    headers: { origin: BASE_URL },
    data: { revision: 0, title: "Other tab edit", description: "Winning description" },
  });
  expect(winner.status()).toBe(200);

  await page.getByLabel("Title").fill("Stale edit");
  await page.getByRole("button", { name: "Save task" }).press("Enter");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Reload the task");
  const reload = page.getByRole("button", { name: "Reload task" });
  await expect(reload).toBeVisible();
  await reload.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Other tab edit" })).toBeVisible();
  await expect(page.getByLabel("Title")).toHaveValue("Other tab edit");
  await expect(page.getByLabel("Description")).toHaveValue("Winning description");
});

test("keeps the original create key and creates one task when the response is lost", async ({
  page,
}) => {
  await createProject(page, E2E_USERS.taskRetry);
  await openTasks(page);
  const endpoint = new URL(page.url()).pathname.replace(/^\/app/, "/api/v1");
  let firstKey: string | undefined;
  await page.route(
    endpoint,
    async (route) => {
      firstKey = route.request().postDataJSON().creationKey;
      expect((await route.fetch()).status()).toBe(201);
      await route.abort();
    },
    { times: 1 },
  );
  const title = "Retry task";
  await fillNewTask(page, title);
  const create = page.getByRole("button", { name: "Create task" });
  await create.press("Enter");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Retry");
  expect(firstKey).toEqual(expect.any(String));

  const retryResult = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === endpoint,
  );
  await create.press("Enter");
  const response = await retryResult;
  expect(response.request().postDataJSON().creationKey).toBe(firstKey);
  expect(response.status()).toBe(409);

  await page.getByRole("button", { name: "Reload tasks" }).press("Enter");
  await expect(page.getByRole("link", { name: title, exact: true })).toHaveCount(1);
});
