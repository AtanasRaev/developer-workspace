import { randomUUID } from "node:crypto";
import type { Page, Route } from "@playwright/test";
import { seed } from "./support/finance";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, test } from "./support/fixtures";
import { changeProjectState, projectTab } from "./support/new-project";
import { personal, team } from "./support/project-pages";
import { deleteE2eUsers } from "./support/test-db";
import { checkDraftSignOut } from "./support/unsaved-sign-out";

test.beforeEach(async () => {
  await deleteE2eUsers([E2E_USERS.teamPageOwner.email, E2E_USERS.teamPageMember.email]);
});

async function loseReply(route: Route) {
  if (route.request().method() !== "PATCH") return route.continue();
  expect((await route.fetch()).status()).toBe(200);
  await route.abort();
}

test("A lost assignment reply keeps the warning for an unsent title", async ({ page, browser }) => {
  await personal(page);
  const t = await team(browser);
  await t.guest.close();
  await page.goto(t.path + "/tasks");
  await page.getByRole("link", { name: "Check sign-in" }).click();
  const title = page.getByLabel("Title", { exact: true });
  await title.fill("Unsent title");
  const owner = (await (await page.request.get("/api/v1/me")).json()).data.user;
  await page.getByLabel("Assign to").selectOption(owner.id);
  await page.route("**/tasks/*/assignee", loseReply);
  await page.getByRole("button", { name: "Save assignment" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("could not confirm");
  await checkDraftSignOut(page);
  await expect(title).toHaveValue("Unsent title");
  await closeFeedback(page);
  const questions = watchQuestions(page);
  await page.getByRole("button", { name: "Reload task" }).click();
  await expect.poll(() => questions).toEqual(["beforeunload"]);
  await expect(title).toHaveValue("Unsent title");
  await page.getByRole("button", { name: "Send feedback" }).click();
  await expect(page.getByRole("dialog").getByLabel("Message")).toHaveValue("Unsent feedback");
});

test("A lost Pause reply keeps the warning for an unsent description", async ({ page }) => {
  const p = await personal(page);
  await page.goto(p.root + "/time");
  const timer = page.getByRole("region", { name: "Your timer" });
  const button = (name: string) => timer.getByRole("button", { name, exact: true });
  const description = timer.getByRole("textbox", { name: /Description/ });
  await timer.getByRole("combobox").selectOption(p.id);
  await description.fill("First description");
  await button("Start timer").click();
  await button("Edit details").click();
  await description.fill("Unsent description");
  await page.route(p.api + "/timer", loseReply);
  await button("Pause").click();
  await expect(timer.getByRole("alert")).toContainText("did not confirm");
  await checkDraftSignOut(page);
  await expect(description).toHaveValue("Unsent description");
});

async function closeFeedback(page: Page) {
  await page.getByRole("button", { name: "Send feedback" }).click();
  await page.getByRole("dialog").getByLabel("Message").fill("Unsent feedback");
  await page.keyboard.press("Escape");
}

function watchQuestions(page: Page) {
  const questions: string[] = [];
  page.on("dialog", async (prompt) => {
    questions.push(prompt.type());
    await prompt.dismiss();
  });
  return questions;
}

test("Closed feedback lets Team creation open the new Team", async ({ page }) => {
  await personal(page);
  await page.goto("/app/teams");
  await closeFeedback(page);
  const questions = watchQuestions(page);
  await page.getByLabel("Team workspace name").fill("Survey team");
  await page.getByRole("button", { name: "Create team workspace" }).click();
  await expect(page).toHaveURL(/\/team$/);
  await expect(
    page.getByRole("status").filter({ hasText: "Team workspace created." }),
  ).toBeVisible();
  await expect(page.getByRole("banner")).toContainText("Survey team");
  expect(questions).toEqual([]);
});

for (const trigger of ["timeout", "key", "pointer", "input"]) {
  test(`Feedback warning returns after a 204 response (${trigger})`, async ({ page }) => {
    await personal(page);
    await page.clock.install();
    await page.goto("/app/teams");
    await closeFeedback(page);
    await page.getByLabel("Team workspace name").fill("Survey team");
    await page.clock.pauseAt(new Date(Date.now() + 2000));
    const questions = watchQuestions(page);
    const target = "**/app/workspaces/*/team";
    await page.route(target, (route) => route.fulfill({ status: 204 }));
    const response = page.waitForResponse(target);
    await page.getByRole("button", { name: "Create team workspace" }).click();
    expect((await response).status()).toBe(204);
    await expect(page).toHaveURL("/app/teams");
    // A browser can dispatch beforeunload in a later task.
    const allowed = await page.evaluate(() =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    );
    expect(allowed).toBe(true);
    expect(questions).toEqual([]);
    if (trigger === "timeout") await page.clock.fastForward(1000);
    if (trigger === "key") await page.keyboard.press("Shift");
    if (trigger === "pointer") await page.mouse.click(1, 1);
    if (trigger === "input") await page.getByLabel("Team workspace name").dispatchEvent("input");
    await page.evaluate(() => location.reload());
    await expect.poll(() => questions).toEqual(["beforeunload"]);
  });
}

test("Closed feedback lets an interrupted invoice request open the draft list", async ({
  page,
}) => {
  const p = await personal(page);
  const { project } = await seed(p.workspaceId);
  const path = "/projects/" + project + "/invoices";
  await page.goto(p.root + path + "/new");
  await closeFeedback(page);
  const questions = watchQuestions(page);
  await page.getByRole("button", { name: "Select all EUR" }).click();
  await page.getByLabel("Draft due date").fill("2028-08-20");
  await page.route(p.api + path, (route) => route.abort(), { times: 1 });
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page).toHaveURL(
    p.root + "/invoices?projectId=" + project + "&status=draft#check-drafts",
  );
  await expect(page.getByText(/result is unknown/)).toBeVisible();
  expect(questions).toEqual([]);
});

test("Closed feedback lets a correction reload and protect the next edit", async ({ page }) => {
  const p = await personal(page);
  const entry = await page.request.post(p.project + "/time-entries", {
    headers: { origin: BASE_URL },
    data: {
      creationKey: randomUUID(),
      startsAt: "2026-01-02T01:00:00Z",
      endsAt: "2026-01-02T02:00:00Z",
      billable: false,
      description: "First description",
    },
  });
  expect(entry.status()).toBe(201);
  await page.goto(p.path + "/time-entries/" + (await entry.json()).data.id);
  const description = page.getByLabel("Description · Optional");
  await description.fill("Corrected description");
  await closeFeedback(page);
  const questions = watchQuestions(page);
  const loaded = page.waitForEvent("load", { timeout: 10000 });
  await page.getByRole("button", { name: "Save correction" }).click();
  await loaded;
  await expect(description).toHaveValue("Corrected description");
  expect(questions).toEqual([]);
  await description.fill("First description");
  await page.evaluate(() => location.reload());
  await expect.poll(() => questions).toEqual(["beforeunload"]);
  await expect(description).toHaveValue("First description");
});

test("Sending feedback after session expiry opens Sign in", async ({ page }) => {
  await personal(page);
  await page.goto("/app/settings");
  await closeFeedback(page);
  const questions = watchQuestions(page);
  await page.getByRole("button", { name: "Send feedback" }).click();
  await page.context().clearCookies();
  const response = page.waitForResponse("**/api/v1/feedback");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  expect((await response).status()).toBe(401);
  await expect(page).toHaveURL("/sign-in");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sign in");
  expect(questions).toEqual([]);
});

test("A project link protects closed feedback and archive reloads Settings", async ({ page }) => {
  const p = await personal(page);
  await page.goto(p.settings);
  await closeFeedback(page);
  const questions = watchQuestions(page);
  await projectTab(page, "Overview").click();
  await expect.poll(() => questions).toEqual(["beforeunload"]);
  await expect(page).toHaveURL(p.settings);
  await page.getByRole("button", { name: "Send feedback" }).click();
  await expect(page.getByRole("dialog").getByLabel("Message")).toHaveValue("Unsent feedback");
  await page.keyboard.press("Escape");
  await changeProjectState(page);
  await expect(page.getByRole("button", { name: "Restore project" })).toBeEnabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(questions).toEqual(["beforeunload"]);
});
