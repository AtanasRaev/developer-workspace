import { checkDraftSignOut, leaveWarning } from "./support/unsaved-sign-out";
import { menuItem } from "./support/frame";
import type { Dialog, Locator, Page } from "@playwright/test";
import { BASE_URL, E2E_PASSWORD, E2E_USERS } from "./support/env";
import { expect, signUp, test } from "./support/fixtures";
import { seed } from "./support/finance";
import { withTestDatabase } from "./support/test-db";

import { beforeReady } from "./support/before-ready";
async function keepDraft(page: Page, field: Locator, direction?: "back" | "forward") {
  await field.press("End");
  const typed = await field.inputValue();
  const question = page.waitForEvent("dialog", { timeout: 3000 }).then(async (dialog) => {
    await dialog.dismiss();
    expect(dialog.type()).toBe("beforeunload");
  });
  const url = page.url();
  await Promise.all([
    question,
    page.evaluate((step) => {
      if (step) history[step]();
      else location.reload();
    }, direction),
  ]);
  await expect(page).toHaveURL(url);
  await expect(field).toHaveValue(typed);
}

async function leaveClean(page: Page) {
  const questions: string[] = [];
  const record = async (dialog: Dialog) => {
    questions.push(dialog.type());
    await dialog.accept();
  };
  page.on("dialog", record);
  await page.reload();
  page.off("dialog", record);
  expect(questions).toEqual([]);
}

test("forms keep early input and ask before leaving only while a draft differs", async ({
  page,
}) => {
  test.setTimeout(120000);
  const user = E2E_USERS.forms;
  await signUp(page, user);
  const path = (await page
    .getByRole("link", { name: "Finances", exact: true })
    .getAttribute("href"))!.replace(/\/finances$/, "");
  const workspace = path.split("/")[3]!;
  const { client, project } = await seed(workspace);
  const projectPath = path + "/projects/" + project;
  const { invoice, entry } = await withTestDatabase(async (db) => {
    const row = await db.query(
      'SELECT (SELECT id FROM "Invoice" WHERE "projectId"=$1 AND "finalizedAt" IS NULL) invoice, (SELECT id FROM "TimeEntry" WHERE "projectId"=$1 ORDER BY "startsAt" LIMIT 1) entry',
      [project],
    );
    return row.rows[0];
  });
  const result = await page.request.post(projectPath.replace("/app/", "/api/v1/") + "/tasks", {
    headers: { origin: BASE_URL },
    data: { creationKey: crypto.randomUUID(), title: "Plan", type: "BUG" },
  });
  expect(result.ok()).toBe(true);
  const task = projectPath + "/tasks/" + (await result.json()).data.id;
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  await page.goto(path + "/projects");
  await page
    .locator('main a[href="' + projectPath + '"]')
    .first()
    .click();
  await button("New task").click();
  const title = page.getByRole("dialog").getByLabel("Title", { exact: true });
  await title.fill("Draft task");
  await keepDraft(page, title, "back");
  await title.clear();
  await page.keyboard.press("Escape");
  await page.goBack();
  await button("New project").click();
  const name = page.getByRole("dialog").getByLabel("Project name");
  await name.fill("Draft project");
  await keepDraft(page, name, "forward");
  await name.clear();
  await page.keyboard.press("Escape");
  await page.goto(task);
  await page.getByRole("link", { name: "Back to tasks" }).click();
  await expect(button("New task")).toBeEnabled();
  await page.goBack();
  await field("Title").fill("Draft title");
  await keepDraft(page, field("Title"), "forward");
  await field("Title").fill("Plan");

  const description = field("Description · Optional");
  const settings = projectPath + "/settings";
  const time = projectPath + "/time-entries";
  const cases: [string, Locator, string, Locator[]?][] = [
    [time, description, "Notes", [field("Start"), button("Start timer")]],
    [time + "/" + entry, description, "Correction", [field("End")]],
    [task, field("Title"), "Edit", [field("Description")]],
    [
      settings,
      field("GitHub URL"),
      "https://github.com/example/example",
      [field("Hourly rate"), field("Budget amount"), field("Client")],
    ],
    [projectPath + "/invoices/" + invoice, field("Line 1 text"), "New text"],
    [projectPath + "/invoices/new", field("Draft due date"), "2027-03-07"],
    ["/app/settings", field("Display name"), "New name"],
  ];
  for (const [url, input, value, others = []] of cases) {
    await test.step(url, async () => {
      await beforeReady(page, url, async () => {
        for (const control of [input, ...others]) await expect(control).toBeDisabled();
      });
      await expect(input).toBeEnabled();
      const original = await input.inputValue();
      await input.fill(value);
      await keepDraft(page, input);
      await input.fill(original);
      await leaveClean(page);
    });
  }
  for (const name of ["Hourly rate", "Budget amount"]) {
    await page.goto(settings);
    const input = field(name);
    await input.fill("120");
    await keepDraft(page, input);
    await input.clear();
    await leaveClean(page);
  }
  async function enterEarly(input: Locator, text: string, label: string) {
    await expect(button(label)).toBeDisabled();
    await input.fill(text);
    await input.press("Enter");
    await expect(input).toHaveValue(text);
  }
  const code = field("Verification code");
  await beforeReady(page, "/app/settings", async () => {
    await expect(button("Send verification code")).toBeDisabled();
    await enterEarly(code, "000000", "Verify email");
  });
  await expect(field("Display name")).toBeEnabled();
  await expect(button("Verify email")).toBeEnabled();
  await expect(code).toHaveValue("000000");
  await keepDraft(page, code);
  await code.clear();
  await leaveClean(page);

  const rename = field("Client name");
  await beforeReady(page, path + "/clients/" + client, () =>
    enterEarly(rename, "Spring", "Save client name"),
  );
  await expect(rename).toHaveValue("Spring");
  await keepDraft(page, rename);
  await button("Save client name").click();
  await expect(page.getByRole("heading", { name: "Spring" })).toBeFocused();
  await leaveClean(page);
  await expect(rename).toHaveValue("Spring");
  const search = field("Search clients");
  const newName = field("New client name");
  await beforeReady(page, path + "/clients", async () => {
    await page.locator("summary").filter({ hasText: "New client" }).click();
    await enterEarly(newName, "Summer", "Create client");
    await search.fill("Spring");
  });
  await expect(button("Create client")).toBeEnabled();
  await expect(newName).toHaveValue("Summer");
  await keepDraft(page, newName);
  const toggle = page.locator("summary").filter({ hasText: "New client" });
  await toggle.click();
  await expect(newName).toBeHidden();
  await checkDraftSignOut(page);
  await toggle.click();
  await expect(newName).toHaveValue("Summer");
  await newName.clear();
  await expect(page.getByRole("table").getByRole("link")).toHaveText(["Spring", "Spring"]);
  await expect(search).toHaveValue("Spring");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const endpoint = path.replace("/app/", "/api/v1/") + "/clients";
  await page.route(
    endpoint,
    async (route) => {
      const response = await route.fetch();
      await held;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await newName.fill("Blue Sky");
  const started = page.waitForRequest(endpoint);
  await button("Create client").click();
  await started;
  try {
    await search.fill("Blue");
  } finally {
    release();
  }
  await expect(
    page.getByRole("main").getByRole("status").filter({ hasText: "Client created." }),
  ).toContainText("Blue Sky");
  await expect(page.getByRole("link", { name: "Blue Sky", exact: true })).toBeVisible();
  await expect(search).toHaveValue("Blue");
  await expect(search).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(path + "/clients");
  await beforeReady(page, "/app", async () => {
    await expect(field("Activity day")).toBeDisabled();
    for (const name of ["By project", "Billable"])
      await expect(
        field("Group work by").getByRole("button", { name, exact: true }),
      ).toBeDisabled();
  });
  await expect(field("Activity day")).toBeEnabled();
  for (const name of ["By project", "Billable"])
    await expect(field("Group work by").getByRole("button", { name, exact: true })).toBeEnabled();
  await beforeReady(page, "/app/settings?tab=preferences", () =>
    expect(button("Dark")).toBeDisabled(),
  );
  await expect(button("Dark")).toBeEnabled();

  for (const [url, open, label] of [
    ["/app", "New project", "Project name"],
    [path + "/projects", "New project", "Project name"],
    [projectPath, "New task", "Title"],
    ["/app/tasks", "New task", "Title"],
    [settings, "Edit project", "Project name"],
  ] as const) {
    await test.step(url + " " + open, async () => {
      await page.goto(url);
      await button(open).click();
      const input = page.getByRole("dialog").getByLabel(label, { exact: true });
      const original = await input.inputValue();
      await input.fill("Draft");
      await keepDraft(page, input);
      const discard = page.waitForEvent("dialog").then(async (dialog) => {
        await dialog.dismiss();
        expect(dialog.message()).toContain(leaveWarning);
      });
      await page.keyboard.press("Escape");
      await discard;
      await expect(input).toHaveValue("Draft");
      await input.fill(original);
      await page.keyboard.press("Escape");
      await expect(input).toBeHidden();
      await leaveClean(page);
    });
  }
  for (const [url, endpoint, input, save, value] of [
    [task, task.replace("/app/", "/api/v1/"), field("Title"), "Save task", "Saved title"],
    ["/app/settings", "/api/v1/me", field("Display name"), "Save changes", "Saved name"],
  ] as const) {
    await page.goto(url);
    await input.fill(value);
    await page.route(endpoint, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      const saved = await route.fetch();
      expect(saved.status()).toBe(200);
      await route.abort();
    });
    await button(save).click();
    await expect(
      page
        .getByRole("main")
        .getByRole("alert")
        .filter({ hasText: /(?:could|did) not confirm/ }),
    ).toBeVisible();
    await checkDraftSignOut(page);
    if (save === "Save changes") {
      const question = page.waitForEvent("dialog").then(async (dialog) => {
        await dialog.dismiss();
        expect(dialog.message()).toContain(leaveWarning);
      });
      await button("Cancel").click();
      await question;
    }
    await expect(input).toHaveValue(value);
    await page.unroute(endpoint);
    page.once("dialog", (dialog) => dialog.accept());
    await page.reload();
    await expect(input).toHaveValue(value);
  }
  await field("Display name").fill("Draft name");
  const opener = page.locator("summary[aria-label^='Switch workspace']");
  for (const narrow of [false, true]) {
    if (narrow) {
      await page.setViewportSize({ width: 390, height: 800 });
      await button("Open menu").click();
    }
    await opener.press("Enter");
    const stay = page.waitForEvent("dialog").then(async (dialog) => {
      await dialog.dismiss();
      expect(dialog.type()).toBe("beforeunload");
    });
    await page
      .getByRole("group", { name: "Workspace choices" })
      .getByRole("link", { name: "Personal", exact: true })
      .press("Enter");
    await stay;
    await expect(opener).toBeFocused();
    if (narrow) {
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 1280, height: 800 });
    }
    await expect(field("Display name")).toHaveValue("Draft name");
  }
  await (await menuItem(page, "Sign out")).click();
  await expect(page.getByText(leaveWarning, { exact: true })).toBeVisible();
  await page.route("/api/auth/sign-out", (route) => route.abort(), { times: 1 });
  await button("Sign out anyway").click();
  await expect(button("Sign out")).toBeEnabled();
  await keepDraft(page, field("Display name"));
  await (await menuItem(page, "Sign out")).click();
  const extra: string[] = [];
  const dismiss = async (dialog: Dialog) => {
    extra.push(dialog.type());
    await dialog.dismiss();
  };
  page.on("dialog", dismiss);
  await button("Sign out anyway").press("Enter");
  await expect(page).toHaveURL("/sign-in");
  page.off("dialog", dismiss);
  expect(extra).toEqual([]);
  expect((await page.request.get("/api/v1/me")).status()).toBe(401);
  await beforeReady(page, "/sign-in", async () => {
    await field("Email").fill(user.email);
    await enterEarly(field("Password"), E2E_PASSWORD, "Sign in");
  });
  await expect(button("Sign in")).toBeEnabled();
  await expect(field("Email")).toHaveValue(user.email);
  await expect(field("Password")).toHaveValue(E2E_PASSWORD);
  await field("Password").press("Enter");
  await expect(page).toHaveURL("/app");
});
