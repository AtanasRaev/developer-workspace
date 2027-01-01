import type { Route } from "@playwright/test";
import { E2E_USERS } from "./support/env";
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

test("A project link and the reload after archive protect closed feedback on clean Settings", async ({
  page,
}) => {
  const p = await personal(page);
  await page.goto(p.settings);
  const feedback = page.getByRole("button", { name: "Send feedback" });
  const message = page.getByRole("dialog").getByLabel("Message");
  await feedback.click();
  await message.fill("Keep after archive");
  await page.keyboard.press("Escape");
  for (const leave of [
    () => projectTab(page, "Overview").click(),
    () => changeProjectState(page),
  ]) {
    const question = page.waitForEvent("dialog", { timeout: 5000 }).then(async (prompt) => {
      await prompt.dismiss();
      expect(prompt.type()).toBe("beforeunload");
    });
    await Promise.all([question, leave()]);
    await expect(page).toHaveURL(p.settings);
    await page.keyboard.press("Escape");
    await feedback.click();
    await expect(message).toHaveValue("Keep after archive");
    await page.keyboard.press("Escape");
  }
});
