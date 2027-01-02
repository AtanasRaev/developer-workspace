import { leaveWarning } from "./support/unsaved-sign-out";
import { menuItem } from "./support/frame";
import { openPersonal } from "./support/overview";
import {
  projectSettings,
  projectTab,
  changeProjectStateAndWait,
  newProjectTask,
  openCreatedTask,
} from "./support/new-project";
import { controlDeadline } from "./support/deadline";
import { scanAccessibility } from "./support/scan-accessibility";
import { archiveSurvey, seedTaskPages, deleteE2eUsers } from "./support/test-db";
import { newProject, openCreatedProject } from "./support/new-project";
import type { Page, Route } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import {
  expect,
  expectNoHorizontalScroll,
  expectPageCsp,
  signIn,
  signUp,
  test,
} from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";

test.use({ viewport: { width: 320, height: 640 } });

async function createProject(page: Page, user: { name: string; email: string }) {
  await signUp(page, user);
  await expect(page).toHaveURL("/app");
  await openPersonal(page, "Projects");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { level: 1, name: "Synthetic project" })).toBeVisible();
  return new URL(page.url()).pathname;
}

async function openTasks(page: Page) {
  await projectTab(page, "Tasks").press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Tasks" })).toBeVisible();
}

async function fillNewTask(page: Page, title: string) {
  await page.getByRole("dialog").getByLabel("Title").fill(title);
  await page.getByRole("dialog").getByLabel("Type", { exact: true }).selectOption("FEATURE");
}

test("creates, edits, completes, reopens, and reads archived tasks at 320 px", async ({ page }) => {
  const projectPath = await createProject(page, E2E_USERS.tasks);
  await projectSettings(page);
  const history = page.getByRole("list", { name: "Rate history" });
  for (const amount of ["15", "20"]) {
    await page.getByLabel("Hourly rate", { exact: true }).fill(amount);
    await page.getByRole("button", { name: "Save rate" }).press("Enter");
    await expect(history.getByText(`${amount}.0000 EUR`, { exact: true })).toBeVisible();
  }

  await openTasks(page);
  const dialog = await newProjectTask(page);
  await expectNoHorizontalScroll(page);
  await expect(dialog.getByLabel("Priority")).toHaveValue("NORMAL");
  await expect(dialog.getByLabel("Status", { exact: true })).toHaveValue("TODO");
  await expect(dialog.getByLabel("Type", { exact: true })).toHaveValue("");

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
  await openCreatedTask(page);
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
  await page.getByRole("link", { name: "Back to Tasks" }).press("Enter");
  const taskLink = page.getByRole("link", { name: "Rename task", exact: true });
  await expect(page).toHaveURL("/app/tasks?tab=personal&project=" + projectPath.split("/").at(-1));
  const taskRow = page.getByRole("row").filter({ has: taskLink });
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
  await page.getByRole("link", { name: "Back to Tasks" }).press("Enter");
  await expect(taskRow).toContainText("In progress");
  await taskLink.press("Enter");
  await pressEnabled(page.getByRole("button", { name: "Archive task" }));
  await expect(page.getByText("Archived task", { exact: true })).toBeVisible();
  await expect(edit).toHaveCount(0);
  await expect(page.getByText("Archived. Find this task in Archived.")).toBeFocused();
  await expect(page.getByRole("main").getByRole("button")).toHaveText(["Restore task"]);
  await expect(page.getByRole("link", { name: "Link work on GitHub page" })).toHaveCount(0);
  await page.getByRole("link", { name: "Back to Tasks" }).press("Enter");
  const projectId = projectPath.split("/").at(-1)!;
  const project = page.getByRole("combobox", { name: "Project" });
  await expect(page).toHaveURL("/app/tasks?tab=archived&project=" + projectId);
  await expect(project).toHaveValue(projectId);
  await expect(project.locator("option:checked")).toHaveText("Synthetic project");
  await expect(taskRow).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Personal", exact: true }).press("Enter");
  await expect(page).toHaveURL("/app/tasks?tab=personal");
  await expect(taskLink).toHaveCount(0);
  await page.goto(projectPath + "/tasks");
  await expect(page).toHaveURL("/app/tasks?tab=personal&project=" + projectId);
  await expect(taskLink).toHaveCount(0);
  await page.goto("/app/tasks?tab=archived&project=" + projectId);
  await expect(taskRow).toBeVisible();
  await taskLink.press("Enter");
  await pressEnabled(page.getByRole("button", { name: "Restore task" }));
  await expect(status).toHaveValue("IN_PROGRESS");
  await expect(page.getByText("Restored.")).toBeFocused();
  await page.getByRole("link", { name: "Back to Tasks" }).press("Enter");
  await expect(taskRow).toContainText("In progress");
  await page.goto(projectPath + "/tasks");
  await expect(taskRow).toBeVisible();
  await expect(taskRow).not.toContainText("Archived");
  await page.goto(projectPath);
  await projectSettings(page);
  await expect(history.getByText("20.0000 EUR", { exact: true })).toBeVisible();
  await expect(history.getByText("15.0000 EUR", { exact: true })).toBeVisible();
  await changeProjectStateAndWait(page);
  await expect(page.getByText("Archived", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save rate" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Archive project" })).toHaveCount(0);
  await expect(history.getByText("20.0000 EUR", { exact: true })).toBeVisible();
  await expect(history.getByText("15.0000 EUR", { exact: true })).toBeVisible();

  await openTasks(page);
  await expect(page).toHaveURL("/app/tasks?tab=archived&project=" + projectId);
  await expect(taskRow.locator("summary")).toHaveCount(0);
  const opener = page.getByRole("button", { name: "New task", exact: true });
  await expect(opener).toBeEnabled();
  await opener.press("Enter");
  await expect(dialog).toContainText("Synthetic project is archived. Choose another project.");
  await expect(dialog.getByLabel("Workspace")).toHaveValue("");
  await expect(dialog.getByRole("combobox", { name: "Project", exact: true })).toHaveValue("");
  await fillNewTask(page, "Cannot create here");
  await expect(create).toBeDisabled();
  page.once("dialog", (dialog) => dialog.accept());
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await taskLink.press("Enter");
  await expect(page).toHaveURL(taskPath);
  await expect(page.getByRole("button", { name: "Save task" })).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("button")).toHaveCount(0);
  await page.getByRole("link", { name: "Back to Tasks" }).press("Enter");
  await expect(page).toHaveURL("/app/tasks?tab=archived&project=" + projectId);
  await expect(project).toHaveValue(projectId);
  await expect(project.locator("option:checked")).toHaveText("Synthetic project (archived)");
  await expect(taskRow).toBeVisible();
  await expect(taskRow.locator("summary")).toHaveCount(0);
  await taskLink.press("Enter");
  await expect(displayedDescription).toBeVisible();
  expect(await displayedDescription.textContent()).toBe(description);
  await expectNoHorizontalScroll(page);
  await page.getByRole("link", { name: "Back to Tasks" }).press("Enter");
  await page.getByRole("main").getByRole("link", { name: "Personal", exact: true }).press("Enter");
  await expect(page).toHaveURL("/app/tasks?tab=personal");
  await expect(project.locator("option")).toHaveText(["Project"]);
});

async function reloadTask(page: Page) {
  await Promise.all([
    page.waitForEvent("load", { timeout: 10_000 }),
    page.getByRole("button", { name: "Reload task" }).press("Enter"),
  ]);
  const navigation = await page.evaluate(
    () => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).type,
  );
  expect(navigation).toBe("reload");
}

async function openConflictTask(page: Page) {
  await deleteE2eUsers([E2E_USERS.taskConflict.email]);
  await createProject(page, E2E_USERS.taskConflict);
  await openTasks(page);
  await newProjectTask(page);
  await fillNewTask(page, "Original task");
  await page.getByRole("button", { name: "Create task" }).press("Enter");
  await openCreatedTask(page);
  await expect(page.getByRole("heading", { level: 1, name: "Original task" })).toBeVisible();

  return new URL(page.url()).pathname.replace(/^\/app/, "/api/v1");
}

test("reloads the winning task edit after a stale save", async ({ page }) => {
  test.setTimeout(120000);
  const taskApi = await openConflictTask(page);
  const title = page.getByLabel("Title");
  const description = page.getByLabel("Description");
  const save = page.getByRole("button", { name: "Save task" });
  const alert = page.getByRole("main").getByRole("alert");
  await expect(page.getByText("Private. Only you can see this task.")).toBeVisible();
  await expect(page.getByText("No description.")).toBeVisible();
  await expect(page.getByRole("main").locator("time")).toHaveCount(2);
  const archive = page.getByRole("button", { name: "Archive task" });
  const cancel = page
    .getByRole("region", { name: "Edit task" })
    .getByRole("button", { name: "Cancel" });
  await expect(archive).toBeEnabled();
  await title.fill("Draft title");
  await expect(archive).toBeDisabled();
  await title.fill("   ");
  await description.fill("Keep these notes");
  await expect(archive).toBeDisabled();
  await expect(archive).toHaveAccessibleDescription("Save or cancel your edits first.");
  await expect(page.getByText("Save or cancel your edits first.")).toBeVisible();
  await save.press("Enter");
  await expect(alert).toHaveText("Enter a valid title.");
  await expect(alert).toBeFocused();
  await expect(title).toHaveValue("   ");
  await expect(description).toHaveValue("Keep these notes");
  await title.fill("Prepare the release notes");
  await page.route(
    taskApi,
    (route) => route.fulfill({ status: 400, json: { error: { code: "VALIDATION_ERROR" } } }),
    { times: 1 },
  );
  await save.press("Enter");
  await expect(alert).toHaveText("Check the values and try again.");
  await expect(alert).toBeFocused();
  await expect(title).toHaveValue("Prepare the release notes");
  await expect(description).toHaveValue("Keep these notes");
  page.once("dialog", (dialog) => dialog.accept());
  await cancel.press("Enter");
  await expect(archive).toBeEnabled();
  await expect(title).toHaveValue("Original task");
  await expect(description).toHaveValue("");
  await expect(page.getByText("Edits canceled.")).toBeFocused();

  await title.fill("Discard this too");
  page.once("dialog", (dialog) => dialog.accept());
  await cancel.press("Enter");
  await expect(archive).toBeEnabled();
  await expect(page.getByText("Edits canceled.")).toBeFocused();
  await expect(title).toHaveValue("Original task");

  await title.fill("Original task ");
  await save.press("Enter");
  await expect(page.getByText("No changes to save.")).toBeFocused();
  await expect(title).toHaveValue("Original task");
  await expect(archive).toBeEnabled();

  await title.fill("Discard on leave");
  await description.fill("Private draft");
  const origin = await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    return performance.timeOrigin;
  });
  await expect(title).toHaveValue("Original task");
  await expect(description).toHaveValue("");
  await expect(save).toBeEnabled();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);

  const winner = await page.request.patch(taskApi, {
    headers: { origin: BASE_URL },
    data: { revision: 0, title: "Other tab edit", description: "Winning description" },
  });
  expect(winner.status()).toBe(200);

  await expect(page.locator("form").filter({ has: title })).toHaveAttribute("autocomplete", "off");
  await title.fill("Stale edit");
  await description.fill("Keep this draft");
  await page.getByLabel("Status", { exact: true }).selectOption("DONE");
  await page.getByLabel("Priority").selectOption("HIGH");
  await page.getByLabel("Type", { exact: true }).selectOption("BUG");
  await page.getByRole("button", { name: "Save task" }).press("Enter");
  await expect(alert).toHaveText(
    "The server reported a conflict. Reload task replaces your entries with the saved values.",
  );
  await expect(alert).toBeFocused();
  await expect(title).toHaveValue("Stale edit");
  await expect(description).toHaveValue("Keep this draft");
  await expect(save).toBeDisabled();
  await expect(cancel).toBeDisabled();
  await captureTask(page, "conflict");
  page.once("dialog", (dialog) => dialog.accept());
  await reloadTask(page);
  await expect(page.getByRole("heading", { level: 1, name: "Other tab edit" })).toBeVisible();
  await expect(title).toHaveValue("Other tab edit");
  await expect(alert).toHaveCount(0);
  await expect(description).toHaveValue("Winning description");
  await expect(page.getByLabel("Status", { exact: true })).toHaveValue("TODO");
  await expect(page.getByLabel("Priority")).toHaveValue("NORMAL");
  await expect(page.getByLabel("Type", { exact: true })).toHaveValue("FEATURE");

  await title.fill("Prepare the release notes");
  const sent = page.waitForRequest(taskApi);
  await save.press("Enter");
  expect((await sent).postDataJSON()).toEqual({ revision: 1, title: "Prepare the release notes" });
  await expect(page.getByText("Task saved.")).toBeFocused();
  await expect(archive).toBeEnabled();
  await expect(save).toBeEnabled();
  await description.fill("Check headings and links.");
  const expire = await controlDeadline(page);
  let attempts = 0;
  let accepted = false;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === taskApi && request.method() === "PATCH") attempts++;
  });
  let finish!: () => void;
  let released!: () => void;
  const settled = new Promise<void>((resolve) => {
    released = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route(
    taskApi,
    async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      accepted = true;
      await wait;
      await route.fulfill({ response }).catch(() => {});
      released();
    },
    { times: 1 },
  );
  await save.press("Enter");
  await expect.poll(() => accepted).toBe(true);
  await expect(page.getByRole("button", { name: "Archive task" })).toBeDisabled();
  await expire();
  await expect(alert).toHaveText(
    "We could not confirm the change. Reload the task to see the result.",
  );
  await expect(alert).toBeFocused();
  await expect(description).toHaveValue("Check headings and links.");
  await expect(save).toBeDisabled();
  await expect(cancel).toBeDisabled();
  page.once("dialog", (dialog) => dialog.accept());
  await reloadTask(page);
  await expect(save).toBeEnabled();
  await expect(description).toHaveValue("Check headings and links.");
  await title.fill("Newer entry");
  finish();
  await settled;
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Newer entry");
  await expect(alert).toHaveCount(0);
  expect(attempts).toBe(1);

  await page.route(taskApi, (route) => route.abort(), { times: 1 });
  await save.press("Enter");
  await expect(alert).toBeFocused();
  await expect(title).toHaveValue("Newer entry");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("link", { name: "Back to Tasks" }).press("Enter");
  await expect(page.getByRole("link", { name: "Prepare the release notes" })).toBeVisible();
  await page.goBack();
  await expect(title).toHaveValue("Prepare the release notes");
});

test("keeps the original create key and creates one task when the response is lost", async ({
  page,
}) => {
  const projectPath = await createProject(page, E2E_USERS.taskRetry);
  await openTasks(page);
  await newProjectTask(page);
  const endpoint = projectPath.replace(/^\/app/, "/api/v1") + "/tasks";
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
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Try again to send the same request.",
  );
  expect(firstKey).toEqual(expect.any(String));

  const retryResult = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === endpoint,
  );
  await page.getByRole("button", { name: "Try again" }).press("Enter");
  const response = await retryResult;
  expect(response.request().postDataJSON().creationKey).toBe(firstKey);
  expect(response.status()).toBe(409);

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(page.getByRole("link", { name: title, exact: true })).toHaveCount(1);
});

async function captureTask(page: Page, name: string) {
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [360, 1440]) {
      await page.setViewportSize({ width, height: width === 360 ? 800 : 960 });
      await expectNoHorizontalScroll(page);
      await page.screenshot({
        path: test.info().outputPath(`detail-${name}-${width}-${colorScheme}.png`),
        fullPage: true,
        animations: "disabled",
      });
      expect.soft(await scanAccessibility(page)).toEqual([]);
    }
  }
}

test("task details show current Team rights, handle a competing claim and keep archived links", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const owner = await browser.newPage({
    baseURL: BASE_URL,
    viewport: { width: 1440, height: 960 },
  });
  const accounts = [E2E_USERS.taskDraftOwner.email, E2E_USERS.taskDraft.email];
  await deleteE2eUsers(accounts);
  try {
    await signUp(owner, E2E_USERS.taskDraftOwner);
    await signUp(page, E2E_USERS.taskDraft);
    const team = await seedTaskPages("taskDraft");
    const directory = "/app/tasks?tab=team&team=" + team.workspaceId;
    const main = page.getByRole("main");
    const button = (name: string) => main.getByRole("button", { name, exact: true });
    await page.goto(directory);
    await main.getByRole("link", { name: "Check sign-in" }).press("Enter");
    await expect(button("Take task")).toBeVisible();
    await expect(main.getByRole("button")).toHaveText(["Take task"]);
    await expect(main.getByRole("link", { name: "Back to Tasks" })).toHaveAttribute(
      "href",
      directory + "&project=" + team.id,
    );
    await owner.goto(page.url());
    const picker = owner.getByLabel("Assign to");
    await expect(owner.locator("form").filter({ has: picker })).toHaveAttribute(
      "autocomplete",
      "off",
    );
    const choices = await picker.locator("option").allTextContents();
    expect(choices).toHaveLength(3);
    expect(new Set(choices).size).toBe(3);
    const me = (await (await owner.request.get("/api/v1/me")).json()).data.user;
    await picker.selectOption(me.id);
    const assign = owner.getByRole("button", { name: "Save assignment" });
    await assign.press("Enter");
    await expect(owner.getByText("Assigned to Kim Park.")).toBeFocused();
    await expect(picker).toHaveValue(me.id);
    await pressEnabled(button("Take task"));
    await expect(main.getByRole("alert")).toBeFocused();
    await expect(main.getByRole("alert")).toContainText("conflict");
    await reloadTask(page);
    await expect(
      main.getByText("Only the assignee or the Owner can change the status."),
    ).toBeVisible();
    await expect(main.getByRole("button")).toHaveCount(0);
    await owner.getByLabel("Title").fill("Unsaved title");
    await picker.selectOption("");
    await owner.route("**/tasks/*/assignee", (route) => route.abort(), { times: 1 });
    await assign.press("Enter");
    await expect(owner.getByRole("main").getByRole("alert")).toContainText("could not confirm");
    owner.once("dialog", (dialog) => dialog.accept());
    await reloadTask(owner);
    await expect(picker).toHaveValue(me.id);
    await expect(assign).toBeDisabled();
    await expect(owner.getByLabel("Title")).toHaveValue("Check sign-in");
    await picker.selectOption("");
    await assign.press("Enter");
    await expect(owner.getByText("Task is unassigned.")).toBeFocused();
    await page.reload();
    await pressEnabled(button("Take task"));
    await expect(main.getByText("Assigned to Kim Park.")).toBeFocused();
    await expect(main.getByText("Shared with everyone in Atlas Studio.")).toBeVisible();
    await expect(button("Archive task")).toHaveCount(0);
    await expect(button("Save task")).toHaveCount(0);
    const status = page.getByLabel("Change status");
    await expect(page.locator("form").filter({ has: status })).toHaveAttribute(
      "autocomplete",
      "off",
    );
    await status.selectOption("DONE");
    await page.route("**/tasks/*/status", (route) => route.abort(), { times: 1 });
    await button("Save status").press("Enter");
    await expect(main.getByRole("alert")).toContainText("could not confirm");
    await reloadTask(page);
    await expect(status).toHaveValue("TODO");
    await expect(button("Save status")).toBeDisabled();
    await status.selectOption("DONE");
    await button("Save status").press("Enter");
    await expect(main.getByText("Status saved.")).toBeFocused();
    await expect(main.getByRole("definition").filter({ hasText: "Done" })).toBeVisible();
    await captureTask(page, "member");
    await button("Give back").press("Enter");
    await expect(main.getByText("Task is unassigned.")).toBeFocused();
    await expect(button("Take task")).toBeVisible();
    await owner.getByLabel("Description").fill("Private pending text");
    await (await menuItem(owner, "Sign out")).click();
    await expect(owner.getByText(leaveWarning, { exact: true })).toBeVisible();
    await owner.getByRole("button", { name: "Sign out anyway" }).click();
    await expect(owner).toHaveURL("/sign-in");
    await signIn(owner, E2E_USERS.taskDraft.email);
    await expect(owner).toHaveURL("/app");
    await owner.goto(page.url());
    await expect(owner.getByRole("button", { name: "Take task" })).toBeVisible();
    await expect(owner.getByLabel("Description")).toHaveCount(0);
    await expect(owner.getByText("Private pending text")).toHaveCount(0);

    await page.goto("/app/tasks?tab=personal");
    await main.getByRole("link", { name: "Fix map labels" }).press("Enter");
    await expect(main.getByRole("region", { name: "Pull requests" }).getByRole("link")).toHaveCount(
      4,
    );
    await captureTask(page, "personal");
    await pressEnabled(button("Archive task"));
    await expect(button("Restore task")).toBeEnabled();
    await expect(main.getByRole("link", { name: /github.com/ })).toHaveCount(4);
    await expect(main.getByRole("button")).toHaveText(["Restore task"]);
    await captureTask(page, "archived");
    await button("Restore task").press("Enter");
    await page.setViewportSize({ width: 360, height: 800 });
    await page.getByLabel("Title").fill("W".repeat(200));
    await page.getByLabel("Description").fill("Word".repeat(1000));
    await button("Save task").press("Enter");
    await expect(main.getByRole("heading", { level: 1 })).toHaveText("W".repeat(200));
    await expect(main.getByRole("region", { name: "Pull requests" }).getByRole("link")).toHaveCount(
      4,
    );
    await expectNoHorizontalScroll(page);
  } finally {
    await owner.close();
    await deleteE2eUsers(accounts);
  }
});

async function causeTaskConflict(page: Page) {
  const taskApi = await openConflictTask(page);
  const winner = await page.request.patch(taskApi, {
    headers: { origin: BASE_URL },
    data: { revision: 0, title: "Other tab edit" },
  });
  expect(winner.ok()).toBe(true);
  await page.getByLabel("Title").fill("Stale edit");
  await page.getByRole("button", { name: "Save task" }).press("Enter");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("conflict");
}

for (const name of ["Back to Tasks", "Tasks"]) {
  test(`Reload task keeps the new title after following ${name}`, async ({ page }) => {
    await causeTaskConflict(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    const link = page.getByRole("link", { name, exact: true });
    const destination = await link.evaluate((element) => (element as HTMLAnchorElement).href);
    await link.focus();
    let hold!: (route: Route) => void;
    const delayed = new Promise<Route>((resolve) => {
      hold = resolve;
    });
    page.once("dialog", (dialog) => dialog.accept());
    await page.route(page.url(), hold, { times: 1 });
    // Keep focus on the link. Locator actions wait for pending navigation.
    await page
      .getByRole("button", { name: "Reload task" })
      .evaluate((button) => (button as HTMLButtonElement).click());
    const reload = await delayed;
    expect(reload.request().isNavigationRequest()).toBe(true);
    const response = await reload.fetch();
    expect(response.ok()).toBe(true);

    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(destination);
    await expect(page.getByRole("button", { name: "New task" })).toBeEnabled();
    await page.getByRole("button", { name: "New task" }).press("Enter");
    const title = page.getByRole("dialog").getByLabel("Title");
    await title.fill("New task draft");
    await reload.fulfill({ response });
    const reply = await reload.request().response();
    await reply?.finished();

    await expect(page).toHaveURL(destination);
    await expect(title).toHaveValue("New task draft");
  });
}

test("Reload task opens sign-in when the session ends after a conflict", async ({ page }) => {
  await causeTaskConflict(page);
  await page.context().clearCookies();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Reload task" }).press("Enter");
  await expect(page).toHaveURL(/\/sign-in/);
});

test("Reload task hides Team data after the Owner removes the Member", async ({
  page,
  browser,
}) => {
  const owner = await browser.newPage({ baseURL: BASE_URL });
  const accounts = [E2E_USERS.taskDraftOwner.email, E2E_USERS.taskDraft.email];
  await deleteE2eUsers(accounts);
  try {
    await signUp(owner, E2E_USERS.taskDraftOwner);
    await signUp(page, E2E_USERS.taskDraft);
    const team = await seedTaskPages("taskDraft");
    await page.goto("/app/tasks?tab=team&team=" + team.workspaceId);
    await page.getByRole("link", { name: "Check sign-in" }).press("Enter");
    await pressEnabled(page.getByRole("button", { name: "Take task" }));
    await expect(page.getByText("Assigned to Kim Park.")).toBeFocused();
    await page.getByLabel("Change status").selectOption("DONE");
    await page.route("**/tasks/*/status", (route) => route.abort(), { times: 1 });
    await page.getByRole("button", { name: "Save status" }).press("Enter");
    await expect(page.getByRole("main").getByRole("alert")).toContainText("could not confirm");

    const members = "/api/v1/workspaces/" + team.workspaceId + "/members";
    const { userId, membershipVersion } = (
      await (await owner.request.get(members)).json()
    ).data.find((item: { role: string }) => item.role === "MEMBER");
    const removal = await owner.request.delete(members, {
      headers: { origin: BASE_URL },
      data: { userId, membershipVersion },
    });
    expect(removal.ok()).toBe(true);
    await page.getByRole("button", { name: "Reload task" }).press("Enter");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
    expect(await page.content()).not.toMatch(
      /Atlas Studio|Atlas mobile|Check sign-in|Design a route planner|Repair offline sync|Publish beta notes|Translate the guide/,
    );
  } finally {
    await owner.close();
    await deleteE2eUsers(accounts);
  }
});

test("Back to tasks selects the Team and project in Archived", async ({ page, browser }) => {
  const owner = await browser.newPage({ baseURL: BASE_URL });
  const accounts = [E2E_USERS.taskDraftOwner.email, E2E_USERS.taskDraft.email];
  await deleteE2eUsers(accounts);
  try {
    await signUp(owner, E2E_USERS.taskDraftOwner);
    await signUp(page, E2E_USERS.taskDraft);
    const team = await seedTaskPages("taskDraft");
    const headers = { origin: BASE_URL };
    const projects = "/api/v1/workspaces/" + team.workspaceId + "/projects";
    const duplicate = await owner.request.post(projects, {
      headers,
      data: { name: "Atlas mobile", creationKey: crypto.randomUUID() },
    });
    expect(duplicate.status()).toBe(201);
    const other = (await duplicate.json()).data.id as string;
    const created = await owner.request.post(projects + "/" + other + "/tasks", {
      headers,
      data: { title: "Other project", type: "BUG", creationKey: crypto.randomUUID() },
    });
    expect(created.status()).toBe(201);
    const archived = "/app/tasks?tab=archived&team=" + team.workspaceId;
    await page.goto(archived);
    await expect(page.getByText("There are no archived tasks in this Team.")).toBeVisible();
    await archiveSurvey(team.id, "Check sign-in");
    const main = page.getByRole("main");
    const project = main.getByRole("combobox", { name: "Project" });
    for (const [id, title] of [
      [other, "Check sign-in"],
      [team.id, "Translate the guide"],
    ] as const) {
      const result = await owner.request.patch(projects + "/" + id, {
        headers,
        data: { revision: 0, archive: true },
      });
      expect(result.ok()).toBe(true);
      await page.goto("/app/tasks?tab=archived");
      const link = main.getByRole("link", { name: title });
      await link.press("Enter");
      await main.getByRole("link", { name: "Back to Tasks" }).press("Enter");
      await expect(page).toHaveURL(archived + "&project=" + team.id);
      await expect(main.getByRole("link", { name: "Atlas Studio" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(project).toHaveValue(team.id);
      await expect(link).toBeVisible();
      await expect(main.getByRole("link", { name: "Other project" })).toHaveCount(0);
      if (id === other) await expect(project.locator("option:checked")).toHaveText("Atlas mobile");
    }
    const labels = await project.locator("option").allTextContents();
    for (const id of [team.id, other]) {
      expect(
        labels.some(
          (label) =>
            label.includes("Atlas mobile (archived)") && label.endsWith(" UTC · " + id.slice(-8)),
        ),
      ).toBe(true);
    }
    await main.getByRole("link", { name: "Team", exact: true }).press("Enter");
    await expect(page).toHaveURL("/app/tasks?tab=team&team=" + team.workspaceId);
    await expect(project).toHaveValue("");
    await expect(project.locator("option")).toHaveText(["Project"]);
  } finally {
    await owner.close();
    await deleteE2eUsers(accounts);
  }
});
