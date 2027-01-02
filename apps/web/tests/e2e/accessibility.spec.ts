import { editProject, newProjectTask } from "./support/new-project";
import { enrollDevice, sendObservation } from "./support/enrollment";
import { prFields } from "./support/github-items";
import { randomUUID } from "node:crypto";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { herdrBaseline, herdrSignal } from "../fixtures/herdr-monitoring";
import { BASE_URL, E2E_GITHUB_BINDING, E2E_PASSWORD, E2E_USERS } from "./support/env";
import { capturedMail, expect, signIn, signUp, submitRegistration, test } from "./support/fixtures";
import {
  bindE2eGitHubPullRequestWorkspace,
  deleteE2eUsers,
  seedGitHubRepository,
  seedInvoiceProject,
  seedReceivedReports,
} from "./support/test-db";
import { scanAccessibility } from "./support/scan-accessibility";

const testUser = E2E_USERS.accessibility;
const authUser = E2E_USERS.accessibilityAuth;
const workStart = "2024-12-30T09:00:00Z";
const workEnd = "2024-12-30T10:00:00Z";
const colorSchemes = ["light", "dark"] as const;

async function expectFocusIndicator(control: Locator, timeout?: number) {
  await expect(control).toBeFocused({ timeout });
  await expect(control).toHaveCSS("outline-style", "solid");
  await expect(control).toHaveCSS("outline-width", "2px");
}

async function expectTabOrder(
  page: Page,
  controls: [Locator, ...Locator[]],
  preceding: Locator,
  timeout?: number,
) {
  await expect(preceding).toBeEnabled();
  await preceding.focus();
  await expect(preceding).toBeFocused();
  for (const control of controls) {
    await page.keyboard.press("Tab");
    await expectFocusIndicator(control, timeout);
  }
}

const scanPage =
  '<!doctype html><html lang="en"><body><main><h1>Test page</h1></main></body></html>';

test("the accessibility scan waits for a delayed title", async ({ page }) => {
  await page.setContent(scanPage);
  await page.evaluate(() => {
    document.title = "   ";
    setTimeout(() => {
      document.title = "Test page";
    }, 500);
  });

  expect(await scanAccessibility(page)).toEqual([]);
});

test("the accessibility scan reports a missing title after the wait", async ({ page }) => {
  await page.setContent(scanPage);

  const violations = await scanAccessibility(page);
  expect(violations.map(({ id }) => id)).toContain("document-title");
});

test("the keyboard check detects a first field outside the tab order", async ({ page }) => {
  await page.goto("/sign-in");
  const home = page.getByRole("main").getByRole("link", { name: "DevAxis" });
  const email = page.getByLabel("Email", { exact: true });
  const password = page.getByLabel("Password", { exact: true });
  await email.evaluate((element) => element.setAttribute("tabindex", "-1"));

  await expect(expectTabOrder(page, [email, password], home, 250)).rejects.toThrow("toBeFocused");
  await expect(password).toBeFocused();
});

async function openMailWithDelayedScripts(page: Page, url: string) {
  // Start a new document so any earlier mail visit cannot reuse loaded scripts.
  await page.goto("about:blank");
  const scripts = "**/_next/static/**/*.js";
  let releaseScripts!: () => void;
  const scriptsReady = new Promise<void>((resolve) => {
    releaseScripts = resolve;
  });
  await page.route(scripts, async (route) => {
    await scriptsReady;
    await route.continue();
  });
  try {
    await Promise.all([page.waitForRequest(scripts), page.goto(url, { waitUntil: "commit" })]);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("main").locator("form")).toHaveCount(0);
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    if (await skip.evaluateAll((links) => links.some((link) => link === document.activeElement))) {
      await page.keyboard.press("Enter");
    }
    expect(new URL(page.url()).hash === new URL(url).hash, "Mail token fragment is preserved").toBe(
      true,
    );
  } finally {
    releaseScripts();
    await page.unrouteAll({ behavior: "wait" });
  }
  await expect(page.getByRole("main").locator("form")).toBeVisible();
}

async function visit(page: Page, path: string, heading: string | RegExp, info: TestInfo) {
  // Chromium can reuse the document when the mail link has the same fragment.
  const response = (await page.goto(path)) ?? (await page.reload());
  expect(response?.status()).toBe(200);
  await expect(page.locator("h1")).toHaveCount(1);
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveText(heading);
  if (path === "/app") {
    await expect(page.locator(".sidebar-profile")).toContainText("Accessibility Tester");
    await expect(page.getByRole("region", { name: "Your timer" })).toBeVisible();
  }

  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { level: 1 })).toHaveCount(1);
  // Current confirmations are inline. A new modal needs its own trap and restoration test.
  await expect(page.locator("dialog[open], [role=dialog], [role=alertdialog]")).toHaveCount(0);
  if (new URL(path, BASE_URL).hash.startsWith("#token=")) {
    await expect(main.locator("form")).toBeVisible();
  }
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await expect(skip).toHaveAttribute("href", "#main-content");
  await page.keyboard.press("Tab");
  await expectFocusIndicator(skip);
  await page.keyboard.press("Enter");
  await expect(main).toBeFocused();

  const timing = await page.evaluate(() => {
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    return {
      ttfbMs: Math.round(navigation.responseStart - navigation.requestStart),
      responseMs: Math.round(navigation.responseEnd - navigation.requestStart),
    };
  });
  const label = typeof heading === "string" ? heading : await title.innerText();
  const route = new URL(path, BASE_URL).pathname.replace(/[a-f0-9-]{36}/g, "[id]");
  await info.attach(label + " response time", {
    body: JSON.stringify({ route, ...timing }),
    contentType: "application/json",
  });
}

async function scan(page: Page, label: string) {
  return test.step(label, async () => {
    const violations = await scanAccessibility(page);
    expect
      .soft(
        violations.map(({ id, nodes }) => ({
          id,
          nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
        })),
        label,
      )
      .toEqual([]);
    return page.evaluate(() =>
      matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    );
  });
}

async function create<T = { id: string }>(
  page: Page,
  path: string,
  data: Record<string, unknown>,
): Promise<T> {
  const result = await page.request.post(path, { data, headers: { origin: BASE_URL } });
  expect(
    result.ok(),
    `Fixture request for ${path.replace(/[a-f0-9-]{36}/g, ":id")}: ${result.status()}`,
  ).toBe(true);
  return (await result.json()).data as T;
}

test("authentication states have accessible controls and keyboard order", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  async function check(path: string, heading: string, fields: string[]) {
    await visit(page, path, heading, info);
    await expect(page).toHaveTitle(heading + " · DevAxis");
    for (const name of fields) {
      const field = page.getByLabel(name, { exact: true });
      const autocomplete =
        name === "Password"
          ? "current-password"
          : name === "New password"
            ? "new-password"
            : name.toLowerCase();
      await expect(field).toHaveAttribute("autocomplete", autocomplete);
      if (name.includes("assword")) await expect(field).toHaveAttribute("type", "password");
    }
    if (path !== "/sign-in") {
      await expect(page.locator('main a[href="/sign-in"]')).toBeVisible();
    }
    const controls = fields.map((name) => page.getByLabel(name, { exact: true }));
    const [first, ...following] = controls;
    const submit = page.locator("form button[type=submit]");
    if (first) {
      const home = page.getByRole("main").getByRole("link", { name: "DevAxis" });
      await expectTabOrder(page, [first, ...following, submit], home);
    }
    await scan(page, heading + " blank");
    for (const [index, name] of fields.entries()) {
      await controls[index]!.fill(
        name === "Name" ? authUser.name : name === "Email" ? authUser.email : E2E_PASSWORD,
      );
    }
    await scan(page, heading + " filled");
  }

  for (const colorScheme of colorSchemes) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await visit(page, "/", "DevAxis", info);
    await expect(page).toHaveTitle("DevAxis");
    const links = page.getByRole("main").getByRole("link");
    await expect(links).toHaveText(["Sign in", "Create account", "Get started", "Beta notice"]);
    await expect(links.first()).toHaveAttribute("href", "/sign-in");
    await expect(links.last()).toHaveAttribute("href", "/beta");
    await expectTabOrder(page, [links.nth(1), links.nth(2), links.nth(3)], links.first());
    await scan(page, "Start page");
    await links.nth(2).press("Enter");
    await expect(page.getByRole("heading", { name: "Get started" })).toBeVisible();
    await visit(page, "/beta", "Beta notice", info);
    await expect(page).toHaveTitle("Beta notice · DevAxis");
    await expect(page.locator('main a[href="/sign-in"]')).toBeVisible();
    await scan(page, "Beta notice");
    await check("/sign-in", "Sign in", ["Email", "Password"]);
    await check("/sign-up", "Create account", ["Name", "Email"]);
    await check("/check-your-email", "Check your email", ["Email"]);
    await check("/verify-email", "Set password", []);
    await check("/forgot-password", "Forgot password", ["Email"]);
    await check("/reset-password", "Reset password", []);
    await visit(page, "/getting-started", "Get started", info);
    await expect(page).toHaveTitle("Get started · DevAxis");
    await expect(page.locator('main a[href="/sign-in"]')).toBeVisible();
    await scan(page, "Public getting-started guide");
  }

  await submitRegistration(page, authUser);
  await expect(page).toHaveURL("/check-your-email");
  const verification = await capturedMail("verify", authUser.email);
  for (const colorScheme of colorSchemes) {
    await page.emulateMedia({ colorScheme });
    await check(verification, "Set password", ["Name", "New password"]);
  }
  await openMailWithDelayedScripts(page, verification);
  await page.getByLabel("Name", { exact: true }).fill(authUser.name);
  await page.getByLabel("New password").fill(E2E_PASSWORD);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByRole("heading", { name: "Email verified" })).toBeVisible();
  await expect(page).toHaveURL("/verify-email?result=success");
  // The success heading can render before the streamed page metadata arrives.
  await expect(page).toHaveTitle("Set password · DevAxis");
  await scan(page, "Email verified");

  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(authUser.email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("status")).toContainText(/reset link/i);
  await scan(page, "Reset link requested");
  const reset = await capturedMail("reset", authUser.email);
  for (const colorScheme of colorSchemes) {
    await page.emulateMedia({ colorScheme });
    await check(reset, "Reset password", ["New password"]);
  }
  await openMailWithDelayedScripts(page, reset);
  const newPassword = `${E2E_PASSWORD}-reset`;
  await page.getByLabel("New password").fill(newPassword);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page).toHaveURL("/sign-in?reset=success");
  await expect(page.getByRole("main")).toBeFocused();
  await signIn(page, authUser.email, newPassword);
  await expect(page).toHaveURL("/app");
});

test("primary signed-in routes pass in empty and populated workspaces", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(240_000);
  await signUp(page, testUser);
  await bindE2eGitHubPullRequestWorkspace("accessibility");
  const workspace = `/app/workspaces/${E2E_GITHUB_BINDING.workspaceId}`;
  const api = workspace.replace("/app/", "/api/v1/");
  const projects = `${workspace}/projects`;
  const projectApi = `${api}/projects`;
  const monitor = `${workspace}/herdr-monitoring`;
  const projectName = "Accessibility project";
  let projectId: string;
  let taskId: string;
  let entryId: string;
  let invoiceId: string;

  const requiredScans = new Set<string>();

  async function scanEmptyState(
    path: string,
    heading: string | RegExp,
    state: string,
    assertState: () => Promise<void>,
  ) {
    for (const colorScheme of colorSchemes) {
      await page.emulateMedia({ colorScheme });
      await visit(page, path, heading, info);
      await assertState();
      const scheme = await scan(page, `${state} ${colorScheme}`);
      requiredScans.add(`${state} ${scheme}`);
    }
  }

  async function checkRoutes(populated: boolean, sendHeartbeat?: () => Promise<void>) {
    const project = `${projects}/${projectId}`;
    const routes: [string, string | RegExp, (string | RegExp)?][] = [
      ["/app", "Overview"],
      ["/app/settings", "Settings"],
      ["/app/teams/invitations", "Teams", populated ? "Accessibility team" : undefined],
      [`${workspace}/settings`, "Workspace settings"],
      [`${workspace}/finances?month=2024-12`, "Finances"],
      [`${workspace}/clients`, "Finances"],
      [projects, "Projects"],
      [project, projectName],
      [`${project}/tasks`, "Tasks", populated ? "Accessibility task" : undefined],
      [`${project}/settings`, projectName, "Rate history"],
      [`${project}/time-entries`, projectName, populated ? "Timer running." : undefined],
      [`${project}/invoices`, "Finances", "Prepare invoice"],
      [
        `${project}/invoices/new`,
        "Prepare invoice",
        populated ? "Select entries in one currency" : undefined,
      ],
      [`${project}/reports`, projectName, populated ? "Report with a task" : undefined],
      [`${workspace}/time?date=2024-12-30`, "Time tracking"],
      [`${workspace}/development-cost-report?start=2024-12-30&end=2024-12-30`, "Finances"],
      [`${workspace}/herdr-devices`, "AI agents"],
      [monitor, "AI agents"],
      [monitor + "/names", "AI agents"],
      [monitor + "/history", "AI agents"],
      ["/getting-started", "Get started"],
    ];
    if (populated) {
      routes.push(
        [`${project}/tasks/${taskId}`, "Accessibility task"],
        [`${project}/time-entries/${entryId}`, "Time entry"],
        [`${project}/invoices/${invoiceId}`, /^INV-|Draft invoice/],
        [`${project}/invoices/${invoiceId}/print`, /^INV-|Draft invoice/],
      );
    }
    for (const [colorScheme, reducedMotion] of [
      ["light", "no-preference"],
      ["dark", "reduce"],
    ] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion });
      for (const [path, heading, evidence] of routes) {
        const label = `${heading} ${populated ? "populated" : "empty"} ${colorScheme}`;
        await test.step(label, async () => {
          if (populated && path === monitor) await sendHeartbeat?.();
          await visit(page, path, heading, info);
          if (evidence) {
            await expect(page.getByRole("main").getByText(evidence, { exact: true })).toBeVisible();
          }
          if (populated && path === monitor) {
            await expect(page.getByRole("columnheader", { name: "Last observed" })).toBeVisible();
            await expect(
              page.getByRole("combobox", { name: "Agent session", exact: true }),
            ).toBeVisible();
            await expect(page.getByRole("combobox", { name: "Target", exact: true })).toBeVisible();
            await expect(page.getByRole("button", { name: "Link agent session" })).toBeVisible();
          }
          const scheme = await scan(page, label);
          if (populated && path === monitor) requiredScans.add(`Agent link form ${scheme}`);
        });
      }
    }
  }

  try {
    await scanEmptyState("/app", "Overview", "Initial checklist", async () => {
      await page.getByRole("region", { name: "Get started" }).locator("summary").press("Enter");
      const steps = page.getByRole("list", { name: "Get started steps" });
      await expect(steps.getByRole("link", { name: "Enter a project name" })).toBeVisible();
      await expect(steps.getByRole("link", { name: "Create a project first" })).toHaveCount(4);
    });
    await scanEmptyState(projects, "Projects", "Empty project list", async () => {
      await expect(
        page.getByText("No active projects. Create a project to add tasks and track time.", {
          exact: true,
        }),
      ).toBeVisible();
    });
    ({ id: projectId } = await create(page, projectApi, {
      name: projectName,
      creationKey: randomUUID(),
    }));
    await checkRoutes(false);
    await page.goto(`${projects}/${projectId}`);
    await page.getByRole("link", { name: "GitHub", exact: true }).press("Enter");
    const repository = page.getByRole("region", { name: "GitHub App repository" });
    const review = repository.getByRole("button", { name: "Review repository" });
    await expect(review).toBeVisible();
    await page.route("**/github-repository", (route) =>
      route.fulfill({
        json: { data: { preview: { name: "Synthetic/Repo", confirmation: "fixture" } } },
      }),
    );
    await review.press("Enter");
    await expectFocusIndicator(repository.getByRole("button", { name: "Connect repository" }));
    await page.keyboard.press("Tab");
    await expectFocusIndicator(repository.getByRole("button", { name: "Cancel" }));
    await page.keyboard.press("Enter");
    await expectFocusIndicator(review);
    await page.unroute("**/github-repository");

    const instanceApi = `${projectApi}/${projectId}`;
    ({ id: taskId } = await create(page, `${instanceApi}/tasks`, {
      title: "Accessibility task",
      type: "FEATURE",
      creationKey: randomUUID(),
    }));
    const client = await create(page, `${api}/clients`, { name: "Accessibility client" });
    const project = `${projects}/${projectId}`;
    await seedInvoiceProject(projectId, workStart.slice(0, 10), "accessibility");
    const assignment = await page.request.patch(instanceApi, {
      headers: { origin: BASE_URL },
      data: { revision: 0, clientId: client.id },
    });
    expect(assignment.ok()).toBe(true);
    ({ id: entryId } = await create(page, `${instanceApi}/time-entries`, {
      startsAt: workStart,
      endsAt: workEnd,
      billable: true,
      creationKey: randomUUID(),
    }));
    ({ id: invoiceId } = await create(page, `${instanceApi}/invoices`, {
      clientId: client.id,
      entryIds: [entryId],
    }));
    await create(page, `${instanceApi}/time-entries`, {
      startsAt: workEnd,
      endsAt: "2024-12-30T11:00:00Z",
      billable: true,
      creationKey: randomUUID(),
    });
    await create(page, "/api/v1/workspaces", {
      name: "Synthetic workspace",
      creationKey: randomUUID(),
    });
    await seedReceivedReports(projectId, "accessibility");
    await seedGitHubRepository(projectId, true, "accessibility");

    const device = await enrollDevice(page, api + "/herdr-devices");
    const baseline = herdrBaseline([randomUUID()]);
    const sendHerdr = (data: typeof baseline | ReturnType<typeof herdrSignal>) =>
      sendObservation(device.credential, data);
    await sendHerdr(baseline);

    await page.goto("/app/teams/invitations");
    await page.getByRole("button", { name: "Send verification code" }).press("Enter");
    await page
      .getByLabel("Verification code")
      .fill(await capturedMail("invitation", testUser.email));
    await page.getByRole("button", { name: "Verify email" }).press("Enter");
    await expect(
      page.getByText("No pending invitations for your verified email address."),
    ).toBeVisible();
    await scanEmptyState("/app/teams/invitations", "Teams", "Verified empty inbox", async () => {
      await expect(
        page.getByText("No pending invitations for your verified email address.", {
          exact: true,
        }),
      ).toBeVisible();
    });
    const owner = await browser.newContext({ baseURL: BASE_URL });
    try {
      const ownerPage = await owner.newPage();
      await signUp(ownerPage, E2E_USERS.accessibilityTeam);
      const team = await create(ownerPage, "/api/v1/workspaces", {
        name: "Accessibility team",
        creationKey: randomUUID(),
      });
      await create(ownerPage, `/api/v1/workspaces/${team.id}/invitations`, {
        email: testUser.email,
      });
    } finally {
      await owner.close();
    }

    await page.goto(`${project}/time-entries`);
    await page.getByRole("button", { name: "Start timer" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Timer running." })).toBeVisible();
    let sequence = 0;
    await checkRoutes(true, () => sendHerdr(herdrSignal(baseline, ++sequence)));
    expect([...requiredScans].sort()).toEqual(
      ["Initial checklist", "Empty project list", "Verified empty inbox", "Agent link form"]
        .flatMap((state) => colorSchemes.map((colorScheme) => `${state} ${colorScheme}`))
        .sort(),
    );
    await page.goto(project);
    const repositoryUrl = "https://github.com/Synthetic/Repo";
    await page.route("**/github-repository/pull-requests?*", (route) =>
      route.fulfill({
        json: {
          data: {
            items: [
              {
                ...prFields,
                number: 1,
                title: "Synthetic pull request",
                url: `${repositoryUrl}/pull/1`,
                draft: false,
              },
            ],
            limitReached: false,
            hasNext: false,
          },
        },
      }),
    );
    await page.getByRole("link", { name: "GitHub", exact: true }).press("Enter");
    await expect(repository.getByRole("link", { name: "Synthetic/Repo" })).toHaveAttribute(
      "href",
      repositoryUrl,
    );
    await expect(page.getByRole("link", { name: "#1 Synthetic pull request" })).toBeVisible();
    await scan(page, "GitHub pull requests loaded");
    await page.goto(project + "/settings");
    await editProject(page);
    const editor = page.getByRole("dialog");
    const nameField = editor.getByLabel("Project name");
    await expectFocusIndicator(nameField);
    await expectTabOrder(
      page,
      [
        editor.getByRole("group", { name: "Icon" }).getByRole("radio", { name: "Default" }),
        editor.getByRole("group", { name: "Color" }).getByRole("radio", { name: "Default" }),
        editor.getByRole("button", { name: "Cancel" }),
        editor.getByRole("button", { name: "Save changes" }),
      ],
      nameField,
    );
    await page.keyboard.press("Escape");
    await expectFocusIndicator(page.getByRole("button", { name: "Edit project" }));
    await page.goto(project + "/tasks");
    const taskEditor = await newProjectTask(page);
    await expectTabOrder(
      page,
      [
        taskEditor.getByLabel("Title", { exact: true }),
        ...["Description", "Type", "Priority", "Status"].map((name) =>
          taskEditor.getByLabel(name, { exact: true }),
        ),
        taskEditor.getByRole("button", { name: "Cancel" }),
        taskEditor.getByRole("button", { name: "Create task" }),
      ],
      taskEditor.getByRole("combobox", { name: "Project", exact: true }),
    );
    await page.keyboard.press("Escape");
    await page.goto(`${project}/time-entries`);
    const newEntry = page.getByRole("region", { name: "New time entry" });
    await expectTabOrder(
      page,
      [
        newEntry.getByRole("button", { name: "Select task", exact: true }),
        newEntry.getByLabel("Description · Optional", { exact: true }),
        newEntry.getByLabel("Start", { exact: true }),
        newEntry.getByLabel("End", { exact: true }),
        newEntry.getByLabel("Billable", { exact: true }),
        newEntry.getByRole("button", { name: "Create time entry" }),
      ],
      page.getByRole("button", { name: "Stop timer" }),
    );
    await page.goto(`${workspace}/clients`);
    const newClient = page.locator("summary").filter({ hasText: "New client" });
    await expectTabOrder(page, [newClient], page.locator(".connection-status summary").last());
    await newClient.press("Enter");
    await expectTabOrder(
      page,
      [
        page.getByLabel("New client name", { exact: true }),
        page.getByRole("button", { name: "Create client" }),
      ],
      page.getByRole("link", { name: "Reports", exact: true }),
    );
    await page.goto(projects);
    const main = page.getByRole("main");
    const launch = main.getByRole("button", { name: "New project" });
    await expectTabOrder(
      page,
      [
        launch,
        main.getByRole("link", { name: /^Active \d+$/ }),
        main.getByRole("link", { name: /^Archived \d+$/ }),
        main.getByRole("link", { name: "Grid" }),
        main.getByRole("link", { name: "List", exact: true }),
        main.getByRole("searchbox"),
        main.locator('summary[aria-label^="Filter"]'),
        main.locator('summary[aria-label^="Tracked time"]'),
        main.locator('summary[aria-label^="Sort"]'),
        main.getByRole("link", { name: projectName, exact: true }),
        main.locator('summary[aria-label^="Actions for"]').first(),
      ],
      page.locator(".connection-status summary").last(),
    );
    await launch.press("Enter");
    const dialog = page.getByRole("dialog", { name: "New project" });
    const field = dialog.getByLabel("Project name");
    await expectFocusIndicator(field);
    await expectTabOrder(
      page,
      [
        dialog.getByRole("group", { name: "Icon" }).getByRole("radio", { name: "Default" }),
        dialog.getByRole("group", { name: "Color" }).getByRole("radio", { name: "Default" }),
        dialog.getByRole("button", { name: "Cancel" }),
        dialog.getByRole("button", { name: "Create project" }),
      ],
      field,
    );
    await page.keyboard.press("Escape");
    await expectFocusIndicator(launch);
    await page.goto(`${project}/invoices/new`);
    await expectTabOrder(
      page,
      [page.getByRole("button", { name: /Select all/ }), page.getByRole("checkbox")],
      page.getByRole("link", { name: "Reports", exact: true }),
    );
    await page.keyboard.press("Space");
    await expectTabOrder(page, [page.getByLabel("Draft due date")], page.getByRole("checkbox"));
    await expect(page.getByRole("button", { name: "Create draft" })).toBeEnabled();
    // Chromium gives each date segment a tab stop.
    for (
      let n = 0;
      n < 4 &&
      (await page
        .getByLabel("Draft due date")
        .evaluate((input) => document.activeElement === input));
      n++
    )
      await page.keyboard.press("Tab");
    await expectFocusIndicator(page.getByRole("button", { name: "Create draft" }));
    await page.getByRole("checkbox").uncheck();
    await page.goto(`${project}/invoices/${invoiceId}`);
    const discard = page.getByRole("button", { name: "Discard draft" });
    await discard.press("Enter");
    await expectFocusIndicator(page.getByRole("button", { name: "Cancel" }));
    await page.keyboard.press("Shift+Tab");
    await expectFocusIndicator(page.getByRole("button", { name: "Confirm discard" }));
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expectFocusIndicator(discard);
    const transitionSeconds = await discard.evaluate((button) =>
      Number.parseFloat(getComputedStyle(button).transitionDuration),
    );
    expect(transitionSeconds).toBeLessThan(0.001);
    await page.getByRole("link", { name: "Print view" }).press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
    await page.emulateMedia({ media: "print", colorScheme: "dark" });
    const printHeading = page.getByRole("columnheader", { name: "Draft invoice" });
    await expect(printHeading).toBeVisible();
    await expect(printHeading).toHaveCSS("color", "rgb(0, 0, 0)");
    await scan(page, "Invoice print media");
  } finally {
    await deleteE2eUsers([testUser.email, E2E_USERS.accessibilityTeam.email]);
  }
});
