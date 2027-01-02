import { openPersonal } from "./support/overview";
import { projectSettings } from "./support/new-project";
import { newProject, openCreatedProject } from "./support/new-project";
import { randomUUID } from "node:crypto";
import { ageGitHubE2eTimer } from "./support/test-db";
import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";

test.use({ viewport: { width: 320, height: 640 } });

test("issues a control token by keyboard, uses it to pause a timer, and issues a separate task token", async ({
  page,
  playwright,
}) => {
  await signUp(page, E2E_USERS.terminalStart);
  await expect(page).toHaveURL("/app");
  await openPersonal(page, "Projects");
  await newProject(page);
  await page.getByLabel("Project name").fill("Synthetic terminal project");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name: "Synthetic terminal project" })).toBeVisible();

  const projectUrl = new URL(page.url());
  const projectId = projectUrl.pathname.split("/").at(-1)!;
  const timerEndpoint = projectUrl.pathname
    .replace(/^\/app/, "/api/v1")
    .replace(/\/projects\/[^/]+$/, "/timer");
  await projectSettings(page);
  const section = page.getByRole("region", { name: "Terminal tokens" });
  const create = section.getByRole("button", { name: "Create timer control token" });
  const secretField = section.getByRole("textbox", { name: "New terminal token" });
  const hide = section.getByRole("button", { name: "Hide token" });
  const revoke = section.getByRole("button", { name: "Revoke terminal token" });
  const issuance = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && response.url().endsWith("/terminal-tokens"),
  );
  await create.press("Enter");
  const issued = await issuance;
  expect(issued.status()).toBe(201);
  expect(issued.headers()["cache-control"]).toBe("no-store");
  await expect(secretField).toBeVisible();
  await expectNoHorizontalScroll(page);
  const token = await secretField.inputValue();
  expect(token.startsWith("dwst_")).toBe(true);
  await hide.press("Enter");
  await expect(create).toBeFocused();
  await expect(secretField).toHaveCount(0);

  const cli = await playwright.request.newContext({ baseURL: projectUrl.origin });
  try {
    const headers = { authorization: `Bearer ${token}` };
    const read = await cli.get(`${timerEndpoint}?projectId=${projectId}`, { headers });
    expect(read.status()).toBe(200);
    expect((await read.json()).data).toMatchObject({ control: true, projectMatches: false });
    const started = await cli.patch(timerEndpoint, {
      headers,
      data: {
        action: "start",
        projectId,
        revision: 0,
        requestKey: randomUUID(),
        gitContext: { state: "named", branch: "feature/<tag>/❤️" },
      },
    });
    expect(started.status()).toBe(200);
    await ageGitHubE2eTimer(projectId, "terminalStart");
    const paused = await cli.patch(`${timerEndpoint}?projectId=${projectId}`, {
      headers,
      data: { action: "pause", revision: 1, requestKey: randomUUID() },
    });
    expect(paused.status()).toBe(200);
    await expectPageCsp(page, await page.goto(`${projectUrl.pathname}/time-entries`));
    const timer = page.getByRole("region", { name: "Project timer" });
    await expect(timer.getByRole("status")).toHaveText("Timer paused.");
    await pressEnabled(timer.getByRole("button", { name: "Stop timer" }));
    await expect(timer.getByRole("status")).toHaveText("No unfinished timer.");
    await expect(page.getByRole("list", { name: "Completed timer sessions" })).toContainText(
      "Branch feature/<tag>/❤\\u{FE0F}",
    );

    await expectPageCsp(page, await page.goto(projectUrl.pathname + "/settings"));
    await expect(secretField).toHaveCount(0);
    await expect(revoke).toHaveCount(1);
    await revoke.press("Enter");
    await expect(revoke).toHaveCount(0);
    expect((await cli.get(`${timerEndpoint}?projectId=${projectId}`, { headers })).status()).toBe(
      401,
    );
    await section.getByRole("button", { name: "Create task read token" }).press("Enter");
    await expect(secretField).toBeVisible();
    const taskToken = await secretField.inputValue();
    expect(taskToken.startsWith("dwsq_")).toBe(true);
    const taskHeaders = { authorization: `Bearer ${taskToken}` };
    const tasksEndpoint = `${projectUrl.pathname.replace(/^\/app/, "/api/v1")}/tasks`;
    expect((await cli.get(tasksEndpoint, { headers: taskHeaders })).status()).toBe(200);
    expect(
      (await cli.get(`${timerEndpoint}?projectId=${projectId}`, { headers: taskHeaders })).status(),
    ).toBe(401);
    await expectPageCsp(page, await page.reload());
    await expect(secretField).toHaveCount(0);
    await expect(section.getByText("Task read", { exact: true })).toBeVisible();
    await revoke.press("Enter");
    await expect(revoke).toHaveCount(0);
    expect((await cli.get(tasksEndpoint, { headers: taskHeaders })).status()).toBe(401);
    await expectNoHorizontalScroll(page);
  } finally {
    await cli.dispose();
  }
});
