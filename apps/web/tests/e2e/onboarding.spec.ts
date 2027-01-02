import { navigation, personalOverview } from "./support/overview";
import { newProjectTask, openCreatedTask } from "./support/new-project";
import { interceptEnrollment } from "./support/enrollment";
import { openCreatedProject } from "./support/new-project";
import { E2E_PASSWORD, E2E_USERS } from "./support/env";
import { capturedMail, deleteCapturedMail, expect, signUp, test } from "./support/fixtures";

test.use({ screenshot: "off" });

test("the getting started guide gives full repository links", async ({ request }) => {
  const guide = await request.get("/getting-started");
  expect(guide.ok()).toBe(true);
  const guideText = await guide.text();
  expect(guideText).toContain("workspace login --kind timer");
  const repositoryDocs = "https://github.com/AtanasRaev/developer-workspace/blob/main/docs/";
  for (const [label, target] of [
    ["Self-hosting with Docker Compose", "self-hosting.md"],
    ["reverse proxy guide", "self-hosting.md#reverse-proxy-implemented-v08"],
    ["Herdr connector setup", "v0.7-herdr.md"],
  ]) {
    expect(guideText).toContain(`[${label}](${repositoryDocs}${target})`);
  }
});

test("a new account follows the start page guide to a saved time entry", async ({ page }) => {
  const user = E2E_USERS.guide;
  const project = "Guide project";
  const link = (name: string) => page.getByRole("link", { name, exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await link("Get started").click();
  const steps = page.locator("main ol");
  await expect(steps).toBeVisible();
  const labels = await steps
    .getByRole("listitem")
    .evaluateAll((items) =>
      items.map((item) => Array.from(item.querySelectorAll("strong"), (label) => label.innerText)),
    );
  const fullGuide = await page.request.get("/getting-started?format=text");
  expect(fullGuide.ok()).toBe(true);
  const text = await fullGuide.text();
  let offset = 0;
  for (const label of labels.flat()) {
    const control = `**${label}**`;
    const index = text.indexOf(control, offset);
    expect(index, control).toBeGreaterThanOrEqual(0);
    offset = index + control.length;
  }
  const [register] = labels[0]!;
  const [setPassword] = labels[1]!;
  const [openSignIn, signIn] = labels[2]!;
  const [checklist, enterProject, projectName, createProject] = labels[3]!;
  const [openProject, tasks, newTask, title, type, createTask] = labels[4]!;
  const [time, timerName, timerProject] = labels[5]!;
  expect(labels[6]).toHaveLength(2);
  const [start, stop] = labels[6]!;

  await deleteCapturedMail("verify", user.email);
  await steps.getByRole("link", { name: register }).click();
  await page.getByLabel("Name").fill(user.name);
  await page.getByLabel("Email").fill(user.email);
  await button(register!).click();
  await expect(page).toHaveURL("/check-your-email");
  await page.goto(await capturedMail("verify", user.email));
  await page.getByLabel("Name").fill(user.name);
  await page.getByLabel("New password").fill(E2E_PASSWORD);
  await button(setPassword!).click();
  await link(openSignIn!).click();
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(E2E_PASSWORD);
  await button(signIn!).click();
  await personalOverview(page, user.name);
  await expect(page.getByRole("heading", { name: checklist })).toBeVisible();
  await link(enterProject!).click();
  await page.getByLabel(projectName!).fill(project);
  await button(createProject!).click();
  await link(`${openProject} ${project}`).click();
  const sections = page.getByRole("navigation", { name: "Project sections" });
  await sections.getByRole("link", { name: tasks, exact: true }).click();
  await button(newTask!).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(title!).fill("First task");
  await dialog.getByLabel(type!, { exact: true }).selectOption("FEATURE");
  await button(createTask!).click();
  await expect(page.getByRole("status").filter({ hasText: "Task created." })).toBeVisible();
  await page.goBack();
  await sections.getByRole("link", { name: time, exact: true }).click();
  const timer = page.getByRole("region", { name: timerName });
  await timer.getByLabel(timerProject!).selectOption({ label: project });
  await timer.getByRole("button", { name: start, exact: true }).click();
  await expect(timer.getByRole("timer")).toHaveText(/\d{2}:\d{2}:\d{2}/);
  await expect(timer.getByRole("timer")).not.toHaveText("00:00:00");
  await timer.getByRole("button", { name: stop, exact: true }).click();
  await expect(timer).toContainText("Timer stopped.");
  await page.reload();
  await expect(page.getByRole("article").getByRole("link", { name: project })).toBeVisible();
});

test("the signed-in app shows the JavaScript notice with scripts off", async ({
  baseURL,
  browser,
  page,
}) => {
  await signUp(page, E2E_USERS.onboardingNoScript);

  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  });
  try {
    const app = await context.newPage();
    for (const path of ["/app", "/app?help=get-started#get-started"]) {
      await app.goto(path);
      await expect(app).toHaveURL(path);
      await expect(
        app.getByText("Enable JavaScript to use DevAxis.", { exact: true }),
      ).toBeVisible();
    }
  } finally {
    await context.close();
  }
});

test("a new verified user completes the core checklist and can hide and show it", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.onboarding);
  const heading = page.getByRole("heading", { name: "Get started", exact: true });
  const checklist = page.getByRole("list", { name: "Get started steps" });
  const done = checklist.getByText("Done", { exact: true });
  const overview = page.getByRole("link", { name: "DevAxis", exact: true });
  const help = page.getByRole("link", { name: "Get started", exact: true });
  const openSteps = () =>
    page.getByRole("region", { name: "Get started" }).locator("summary").press("Enter");
  await expect(checklist).toBeHidden();
  await expect(page.getByText("1 of 4 required")).toBeVisible();
  const card = page.getByRole("region", { name: "Get started" });
  for (const expanded of [false, true]) {
    if (expanded) await openSteps();
    const box = (await card.boundingBox())!;
    const hide = (await card.getByRole("button", { name: "Hide checklist" }).boundingBox())!;
    expect(box.x + box.width - hide.x - hide.width).toBeCloseTo(17, 0);
    expect(hide.y - box.y).toBeLessThan(16);
    expect((await card.locator("summary").boundingBox())!.height).toBeGreaterThanOrEqual(24);
    if (expanded) expect((await checklist.boundingBox())!.width).toBeCloseTo(box.width - 34, 0);
  }
  await expect(done).toHaveCount(1);

  await (await navigation(page)).getByRole("link", { name: "Team", exact: true }).press("Enter");
  await expect(page.getByText(/No teams yet/)).toBeVisible();
  await page.goBack();
  await openSteps();
  await expect(done).toHaveCount(1);

  await checklist.getByRole("link", { name: "Enter a project name" }).press("Enter");
  await expect(page.getByText("No active projects.", { exact: false })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
  await expect(page.getByLabel("Project name")).toBeFocused();
  await page.getByLabel("Project name").fill("First project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { level: 1, name: "First project" })).toBeVisible();
  const projectPath = new URL(page.url()).pathname;

  await overview.press("Enter");
  await openSteps();
  await expect(done).toHaveCount(2);
  await checklist.getByRole("link", { name: "Enter a task title" }).press("Enter");
  await expect(page.getByText("No matching tasks.", { exact: false })).toBeVisible();
  const taskDialog = await newProjectTask(page);
  await taskDialog.getByLabel("Title").fill("First change");
  await taskDialog.getByLabel("Type", { exact: true }).selectOption("FEATURE");
  await page.getByRole("button", { name: "Create task" }).press("Enter");
  await openCreatedTask(page);
  await expect(page.getByRole("heading", { level: 1, name: "First change" })).toBeVisible();

  await overview.press("Enter");
  await openSteps();
  await expect(done).toHaveCount(3);
  const timerLink = checklist.getByRole("link", { name: "Open project timer" });
  const timerStep = checklist.getByRole("listitem").filter({
    has: page.getByRole("heading", { name: "Start and stop a web timer" }),
  });
  await expect(timerStep.getByText("To do", { exact: true })).toBeVisible();
  await timerLink.press("Enter");
  await expect(page.getByText("No time entries.", { exact: false })).toBeVisible();
  const timer = page.getByRole("region", { name: "Project timer" });
  await timer.getByRole("button", { name: "Start timer" }).press("Enter");
  await expect(timer.getByRole("status")).toHaveText("Timer running.");
  await overview.press("Enter");
  await openSteps();
  await expect(done).toHaveCount(3);
  await timerLink.press("Enter");
  await expect(timer.getByText(/^Elapsed work [1-9]/)).toBeVisible();
  await timer.getByRole("button", { name: "Stop timer" }).press("Enter");
  await expect(page.getByRole("list", { name: "Time entries" }).getByRole("listitem")).toHaveCount(
    1,
  );
  await page.goto("/app/settings?tab=preferences");
  const completed = page.getByRole("switch", { name: "Show checklist" });
  await expect(completed).toBeEnabled();
  await expect(completed).not.toBeChecked();
  await overview.press("Enter");
  await expect(page.getByRole("region", { name: "Your timer" })).toBeVisible();
  await expect(heading).toHaveCount(0);
  await page.goto("/app/settings");
  await page.getByRole("link", { name: "Preferences", exact: true }).press("Enter");
  const toggle = page.getByRole("switch", { name: "Show checklist" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  const attempts: boolean[] = [];
  await page.route(
    "/api/v1/account/onboarding",
    async (route) => {
      attempts.push(route.request().postDataJSON().hidden);
      if (attempts.length === 1) return route.fulfill({ status: 403, json: {} });
      if (attempts.length === 2) {
        expect((await route.fetch()).ok()).toBe(true);
        return route.abort();
      }
      await route.continue();
    },
    { times: 3 },
  );
  await toggle.press("Space");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "You cannot make this change.",
  );
  await expect(toggle).not.toBeChecked();
  await toggle.press("Space");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("did not confirm");
  await expect(toggle).not.toBeChecked();
  await toggle.press("Space");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(attempts).toEqual([false, false, false]);
  await overview.press("Enter");
  await expect(timerStep.getByText("Done", { exact: true })).toBeVisible();

  const scripts = "**/_next/static/**/*.js";
  let releaseScripts!: () => void;
  const scriptsReady = new Promise<void>((resolve) => {
    releaseScripts = resolve;
  });
  let hideRequests = 0;
  page.on("request", (request) => {
    if (
      request.method() === "PATCH" &&
      new URL(request.url()).pathname === "/api/v1/account/onboarding"
    ) {
      hideRequests += 1;
    }
  });
  await page.route(scripts, async (route) => {
    await scriptsReady;
    await route.continue();
  });
  const hide = page.getByRole("button", { name: "Hide checklist" });
  try {
    await page.goto("/app?help=get-started#get-started", { waitUntil: "commit" });
    await expect(hide).toBeDisabled();
    await checklist.getByRole("link", { name: "Open device enrollment" }).focus();
    await page.keyboard.press("Tab");
    await expect(hide).not.toBeFocused();
    await expect(heading).toBeVisible();
    expect(hideRequests).toBe(0);
  } finally {
    releaseScripts();
  }
  await expect(hide).toBeEnabled();
  await hide.press("Enter");
  await expect.poll(() => hideRequests).toBe(1);
  await expect(heading).toHaveCount(0);
  await expect(page.locator("#menu-get-started")).toBeFocused();
  await page.reload();
  await expect(heading).toHaveCount(0);
  await page.goto(projectPath);
  const restored = page.waitForResponse(
    (response) =>
      response.ok() &&
      new URL(response.url()).pathname === "/api/v1/account/onboarding" &&
      response.request().method() === "PATCH" &&
      response.request().postDataJSON().hidden === false,
  );
  await page.locator("#menu-get-started").press("Enter");
  await help.press("Enter");
  await restored;
  await expect(heading).toBeFocused();
  await expect(done).toHaveCount(4);
  await overview.press("Enter");
  await expect(done).toHaveCount(4);

  await checklist.getByRole("link", { name: "Open repository links" }).press("Enter");
  await page.getByLabel("GitHub URL").fill("https://github.com/example/project");
  await page.getByRole("button", { name: "Add link" }).press("Enter");
  await expect(page.getByText("Link added.")).toBeVisible();
  await page.getByRole("link", { name: "Invoices", exact: true }).press("Enter");
  await expect(page).toHaveURL(projectPath.replace("/projects/", "/invoices?projectId="));
  await expect(
    page.getByText("No invoices match these filters or search.", { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Prepare invoice" })).toBeVisible();

  await page.goto(projectPath);
  await page.getByRole("link", { name: "Back to projects" }).press("Enter");
  await (
    await navigation(page)
  )
    .getByRole("link", { name: "Finances", exact: true })
    .press("Enter");
  await page.getByRole("main").getByRole("link", { name: "Clients", exact: true }).press("Enter");
  await expect(page.getByText("No clients.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create client" })).toBeHidden();
  await page.locator("summary").filter({ hasText: "New client" }).press("Enter");
  await expect(page.getByRole("button", { name: "Create client" })).toBeVisible();

  await overview.press("Enter");
  await expect(done).toHaveCount(5);
  await checklist.getByRole("link", { name: "Open device enrollment" }).press("Enter");
  await expect(page.locator("#enroll-device")).toBeInViewport();
  await expect(page.getByText("No enrolled devices.", { exact: true })).toBeVisible();
  const enrollment = await interceptEnrollment(page);
  const enrollButton = page.getByRole("button", { name: "Enroll device", exact: true });
  await expect(enrollButton).toBeEnabled();
  await enrollButton.press("Enter");
  await expect(page.getByRole("list", { name: "Herdr device list" })).toBeVisible();
  const field = page.getByLabel("New device credential", { exact: true });
  expect((await field.inputValue()) === enrollment().marker).toBe(true);
  await page.getByRole("button", { name: "Hide credential" }).press("Enter");
  await overview.press("Enter");
  await expect(done).toHaveCount(6);
});
