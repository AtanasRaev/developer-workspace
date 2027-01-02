import { leaveWarning } from "./support/unsaved-sign-out";
import { navigation, personalOverview, openPersonal } from "./support/overview";
import { projectSettings, editProject, changeProjectState } from "./support/new-project";
import { newProject, openCreatedProject } from "./support/new-project";
import { defaultProjectMark } from "@devws/contracts/project-mark";
import type { Locator, Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";
import { seedReceivedReports, withTestDatabase } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 } });

async function openProjects(page: Page, user: { name: string; email: string }) {
  await signUp(page, user);
  await expect(page).toHaveURL("/app");
  await personalOverview(page, user.name);
  await openPersonal(page, "Projects");
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  return new URL(page.url()).pathname;
}

async function createProject(page: Page, name: string) {
  await newProject(page);
  await page.getByLabel("Project name").fill(name);
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
}

test("edits a Personal project and manages its client at 320 px", async ({ page }) => {
  const path = await openProjects(page, E2E_USERS.projects);
  await expectNoHorizontalScroll(page);

  await createProject(page, "W".repeat(90));
  await projectSettings(page);
  await expectNoHorizontalScroll(page);
  await expect(page.getByLabel("Currency", { exact: true })).toHaveValue("EUR");
  await expect(page.getByText("No hourly rate set.", { exact: true })).toBeVisible();
  const history = page.getByRole("list", { name: "Rate history" });

  await page.getByLabel("Hourly rate", { exact: true }).fill("0");
  await page.getByRole("button", { name: "Save rate" }).press("Enter");
  await expect(history.getByText("0.0000 EUR", { exact: true })).toBeVisible();

  await page.getByLabel("Hourly rate", { exact: true }).fill("0");
  await page.getByLabel("Currency", { exact: true }).selectOption("USD");
  await page.getByRole("button", { name: "Save rate" }).press("Enter");
  await expect(history.getByText("0.0000 USD", { exact: true })).toBeVisible();
  await expect(history.getByText("0.0000 EUR", { exact: true })).toBeVisible();

  const budgetAmount = page.getByLabel("Budget amount");
  const budgetCurrency = page.getByLabel("Budget currency");
  const saveBudget = page.getByRole("button", { name: "Save budget" });
  const clearBudget = page.getByRole("button", { name: "Clear budget" });
  await expect(budgetAmount).toHaveValue("");
  await budgetAmount.fill("1250.5");
  await budgetCurrency.selectOption("USD");
  await saveBudget.press("Enter");
  await expect(budgetAmount).toHaveValue("1250.50");
  await page.reload();
  await expect(budgetAmount).toHaveValue("1250.50");
  await expect(budgetCurrency).toHaveValue("USD");
  await budgetAmount.fill("2400");
  await budgetCurrency.selectOption("JPY");
  const budgetChange = page.waitForResponse(
    (response) => response.request().method() === "PATCH" && response.ok(),
  );
  await saveBudget.press("Enter");
  await budgetChange;
  await page.reload();
  await expect(budgetAmount).toHaveValue("2400");
  await expect(budgetCurrency).toHaveValue("JPY");
  await clearBudget.press("Enter");
  await expect(budgetAmount).toHaveValue("");
  await page.reload();
  await expect(budgetAmount).toHaveValue("");
  await budgetAmount.fill("3600");
  await budgetCurrency.selectOption("JPY");
  await saveBudget.press("Enter");
  await expect(clearBudget).toBeEnabled();

  const renamed = "Personal website";
  await editProject(page);
  await page.getByLabel("Project name").fill(renamed);
  await page.getByRole("button", { name: "Save changes" }).press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(renamed);
  await expect(budgetAmount).toHaveValue("3600");
  await expect(budgetCurrency).toHaveValue("JPY");

  await expect(page.getByLabel("Client", { exact: true })).toHaveValue("");
  await page.getByRole("link", { name: "Back to projects" }).press("Enter");
  await page.getByRole("link", { name: "Clients", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "Finances", exact: true })).toBeVisible();
  await page.locator("summary").filter({ hasText: "New client" }).press("Enter");
  let resume!: () => void;
  const totals = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route(
    "**/client-totals",
    async (route) => {
      await totals;
      await route.continue();
    },
    { times: 1 },
  );
  await page.getByLabel("New client name").fill("First client");
  await pressEnabled(page.getByRole("button", { name: "Create client" }));
  const firstClient = page.getByRole("link", { name: "First client", exact: true });
  try {
    await expect(page.getByRole("status").filter({ hasText: "Client created." })).toBeVisible();
    await expect(firstClient).toBeFocused();
  } finally {
    resume();
  }
  await expect(page.getByRole("row").filter({ has: firstClient })).toContainText("No currency");
  await expect(firstClient).toBeFocused();
  await page.keyboard.press("Enter");
  const clientName = page.getByLabel("Client name", { exact: true });
  await expect(clientName).toHaveValue("First client");
  await clientName.fill("Renamed client");
  await pressEnabled(page.getByRole("button", { name: "Save client name" }));
  await expect(page.getByRole("button", { name: "Save client name" })).toBeEnabled();
  await page.reload();
  await expect(clientName).toHaveValue("Renamed client");

  const clientApi = path.replace(/^\/app\//, "/api/v1/").replace(/\/projects$/, "/clients");
  async function addClient(name: string) {
    const response = await page.request.post(clientApi, {
      headers: { origin: BASE_URL },
      data: { name },
    });
    expect(response.status()).toBe(201);
    const { data } = await response.json();
    expect(data.name).toBe(name);
    return data.id as string;
  }
  function label(name: string, id: string) {
    return name.replace(/\s+/gu, " ").trim() + " · " + id.slice(-8);
  }
  const choices: [string, string][] = [];
  for (const name of [
    "Duplicate client",
    "Duplicate client",
    "No client",
    "No  client",
    "No \u200bclient",
    "Café",
    "Cafe\u0301",
    "Max\u0301\u200d\u0323",
    "Max\u0323\u0301",
    "No \ufe0fclient",
    "No \u034fclient",
  ]) {
    const id = await addClient(name);
    choices.push([label(name, id), id]);
  }
  const generatedLabel = choices[0]![0];
  choices[0]![0] = "Duplicate client · " + choices[0]![1].slice(-9);
  const generatedLabelId = await addClient(generatedLabel);
  choices.push([label(generatedLabel, generatedLabelId), generatedLabelId]);
  await page.getByRole("link", { name: "Clients", exact: true }).press("Enter");
  const table = page.getByRole("table", { name: "Client directory" });
  await expect(table.getByRole("link")).toHaveCount(choices.length + 1);
  for (const [expected, id] of choices) {
    await expect(table.locator('a[href$="/' + id + '"]')).toHaveText(expected);
  }
  await expectNoHorizontalScroll(page);

  await (
    await navigation(page)
  )
    .getByRole("link", { name: "Projects", exact: true })
    .press("Enter");
  await page.getByRole("link", { name: renamed }).press("Enter");
  await projectSettings(page);
  const client = page.getByLabel("Client", { exact: true });
  const saveClient = page.getByRole("button", { name: "Save client", exact: true });
  const renamedOption = client.getByRole("option", { name: /^Renamed client$/ });
  await client.selectOption({ label: await renamedOption.innerText() });
  await saveClient.press("Enter");
  await expect(saveClient).toBeEnabled();
  await page.reload();
  await expect(client.locator("option:checked")).toHaveText(/^Renamed client$/);
  const projectApi = new URL(page.url()).pathname
    .replace("/settings", "")
    .replace(/^\/app\//, "/api/v1/");
  for (const [label, id] of [...choices, ["No client", null]] as const) {
    await expect(client.getByRole("option", { name: label, exact: true })).toHaveCount(1);
    await client.selectOption(id ?? "");
    await saveClient.press("Enter");
    await expect(saveClient).toBeEnabled();
    await page.reload();
    await projectSettings(page);
    await expect(client).toHaveValue(id ?? "");
    await expect(client.locator("option:checked")).toHaveText(label);
    const response = await page.request.get(projectApi);
    expect(response.status()).toBe(200);
    expect((await response.json()).data.clientId).toBe(id);
  }

  await test.step("duplicate clients keep their selector labels across directory pages", async () => {
    const projectPath = new URL(page.url()).pathname;
    for (let index = 0; index < 19; index++) {
      await addClient(`000 Client ${index}`);
    }
    const duplicate = "001 Boundary";
    const ids = [await addClient(duplicate), await addClient(duplicate)].sort();
    await page.reload();
    for (const id of ids) {
      await expect(client.locator(`option[value="${id}"]`)).toHaveText(label(duplicate, id));
    }

    await withTestDatabase(async (db) => {
      await db.query(
        `INSERT INTO "Client" (id,"workspaceId",name,"updatedAt")
       SELECT gen_random_uuid(),$1,'ZZ '||n,now() FROM generate_series(1,501) n`,
        [path.split("/")[3]],
      );
    });
    await page.goto(path.replace(/\/projects$/, "/clients"));
    const directory = page.getByRole("list", { name: "Client directory" });
    const rows = directory.getByRole("listitem");
    await expect(rows).toHaveCount(20);
    const first = rows.last().getByRole("link");
    await expect(first).toHaveText(label(duplicate, ids[0]!));
    await expect(first).toHaveAttribute("href", path.replace(/projects$/, "clients/") + ids[0]!);
    await expect(directory.getByText(label(duplicate, ids[1]!), { exact: true })).toHaveCount(0);

    await first.press("Enter");
    await expect(clientName).toHaveValue(duplicate);
    await expect(clientName).toHaveAccessibleDescription(label(duplicate, ids[0]!));
    await page.goBack();
    await page.getByRole("link", { name: "Next client page" }).press("Enter");
    await expect(page).toHaveURL(/[?]cursor=/);
    const second = rows.first().getByRole("link");
    await expect(second).toHaveText(label(duplicate, ids[1]!));
    await expect(second).toHaveAttribute("href", path.replace(/projects$/, "clients/") + ids[1]!);
    await expect(directory.getByText(label(duplicate, ids[0]!), { exact: true })).toHaveCount(0);
    await second.press("Enter");
    await expect(clientName).toHaveValue(duplicate);
    await expect(clientName).toHaveAccessibleDescription(label(duplicate, ids[1]!));
    await page.goto(projectPath);
  });

  const tokens = page.getByRole("region", { name: "Terminal tokens" });
  const secret = tokens.getByRole("textbox", { name: "New terminal token" });
  await pressEnabled(tokens.getByRole("button", { name: "Create terminal token", exact: true }));
  await expect(secret).toBeVisible();
  await changeProjectState(page);
  await expect(page.getByRole("button", { name: "Restore project" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Save rate" })).toHaveCount(0);
  await expect(secret).toHaveCount(0);
  await expect(saveBudget).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Project budget" }).getByText("3600 JPY"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit project" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Rate history" })).toBeVisible();
  await expect(history.getByText("0.0000 USD", { exact: true })).toBeVisible();
  await expect(history.getByText("0.0000 EUR", { exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.getByRole("link", { name: "Back to projects" }).press("Enter");
  await expect(page).toHaveURL(`${path}?archived=true`);
  const projectLink = page.getByRole("link", { name: renamed });
  await expect(projectLink).toBeVisible();
  await page.getByRole("link", { name: /^Active \d+$/ }).press("Enter");
  await expect(page).toHaveURL(path);
  await expect(projectLink).toHaveCount(0);
  await page.getByRole("link", { name: /^Archived \d+$/ }).press("Enter");
  await expect(projectLink).toBeVisible();
  await projectLink.press("Enter");
  await projectSettings(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(renamed);
  await expect(history.getByText("0.0000 USD", { exact: true })).toBeVisible();
  await expect(history.getByText("0.0000 EUR", { exact: true })).toBeVisible();

  await changeProjectState(page, true);
  await expect(page.getByRole("button", { name: "Archive project" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Edit project" })).toBeVisible();
  await expect(tokens.getByText("Revoked", { exact: true })).toBeVisible();
  await expect(secret).toHaveCount(0);
  await expect(budgetAmount).toHaveValue("3600");
  await expect(budgetCurrency).toHaveValue("JPY");
  await expectNoHorizontalScroll(page);
  await page.getByRole("link", { name: "Back to projects" }).press("Enter");
  await expect(page).toHaveURL(path);
  await expect(projectLink).toBeVisible();
});

test("shows both the draft and the winning values after a stale edit", async ({ page }) => {
  const path = await openProjects(page, E2E_USERS.projectConflict);
  await createProject(page, "Original project");
  await projectSettings(page);

  const projectApi = new URL(page.url()).pathname
    .replace("/settings", "")
    .replace(/^\/app/, "/api/v1");
  const tokens = page.getByRole("region", { name: "Terminal tokens" });
  const secret = tokens.getByRole("textbox", { name: "New terminal token" });
  await pressEnabled(tokens.getByRole("button", { name: "Create terminal token", exact: true }));
  await expect(secret).toBeVisible();

  await editProject(page);
  const mark = defaultProjectMark(projectApi.split("/").at(-1)!);
  const color = mark.color === "blue" ? "orange" : "blue";
  const icon = mark.icon === "logo" ? "layers" : "logo";
  const response = await page.request.patch(projectApi, {
    headers: { origin: BASE_URL },
    data: { revision: 0, name: "Other tab edit", color, icon },
  });
  expect(response.status()).toBe(200);

  for (const archive of [true, false]) {
    const result = await page.request.patch(projectApi, {
      headers: { origin: BASE_URL },
      data: { revision: archive ? 1 : 2, archive },
    });
    expect(result.status()).toBe(200);
  }
  await expect(secret).toBeVisible();
  await page.getByLabel("Project name").fill("Stale edit");
  await page.getByRole("button", { name: "Save changes" }).press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toBeFocused();
  await expect(dialog).toContainText("Other tab edit");
  await expect(page.getByLabel("Project name")).toHaveValue("Stale edit");
  page.once("dialog", (prompt) => prompt.accept());
  await page.keyboard.press("Escape");
  await editProject(page);
  await expect(page.getByLabel("Project name")).toHaveValue("Other tab edit");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Other tab edit");
  await expect(tokens.getByText("Revoked", { exact: true })).toBeVisible();
  await expect(secret).toHaveCount(0);
  await expect(tokens.getByText(/Copy it into the terminal prompt/)).toHaveCount(0);

  async function expectMark(container: Locator) {
    await expect(container).toHaveText("Other tab edit");
    const svg = container.locator("svg");
    await expect(svg).toHaveClass(color === "blue" ? /295dc1/ : /a54908/);
    await expect(svg.locator("path")).toHaveAttribute("d", icon === "logo" ? /^M1 6/ : /^m2 7/);
  }
  await expectMark(page.getByRole("heading", { level: 1 }));
  await page.getByRole("link", { name: "GitHub", exact: true }).press("Enter");
  await expectMark(page.getByRole("heading", { level: 1 }));
  await page.goto(path);
  await expectMark(page.getByRole("link", { name: "Other tab edit" }));
});

test("retries a create with the original key when the first response is lost", async ({ page }) => {
  const path = await openProjects(page, E2E_USERS.projectRetry);
  const endpoint = path.replace(/^\/app/, "/api/v1");
  let firstKey: string | undefined;
  await page.route(
    endpoint,
    async (route) => {
      firstKey = route.request().postDataJSON().creationKey;
      const saved = await route.fetch();
      expect(saved.status()).toBe(201);
      await route.abort();
    },
    { times: 1 },
  );

  const name = "Retry project";
  const search = page.getByRole("searchbox");
  await search.fill("Other");
  await expect(page.getByRole("link", { name: "Active 0" })).toBeVisible();
  await newProject(page);
  await page.getByLabel("Project name").fill(name);
  const create = page.getByRole("button", { name: "Create project" });
  await create.press("Enter");
  const alert = page.getByRole("alert").filter({ hasText: /result|saved/i });
  await expect(alert).toBeVisible();
  expect(firstKey).toEqual(expect.any(String));

  const retryResult = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === endpoint,
  );
  await create.press("Enter");
  const response = await retryResult;
  expect(response.request().postDataJSON().creationKey).toBe(firstKey);
  expect(response.status()).toBe(409);

  const discard = page.waitForEvent("dialog").then(async (question) => {
    await question.accept();
    expect(question.message()).toBe(leaveWarning + " Discard your project details?");
  });
  await page.getByRole("button", { name: "Reload projects" }).press("Enter");
  await discard;
  await expect(search).toHaveValue("");
  await expect(page.getByRole("link", { name, exact: true })).toHaveCount(1);
});

test("shows received reports and links to the task from a processed report", async ({ page }) => {
  await openProjects(page, E2E_USERS.receivedReports);
  await createProject(page, "Project reports");
  const projectPath = new URL(page.url()).pathname;
  const reports = page.getByRole("link", { name: "Reports", exact: true });
  await reports.press("Enter");
  await expect(page.getByText("No reports on this page.")).toBeVisible();

  await seedReceivedReports(projectPath.split("/").at(-1)!);
  const response = await page.reload();
  await expect(page.getByRole("heading", { name: "Received reports" })).toBeVisible();
  const list = page.getByRole("list", { name: "Received reports" });
  const pending = list.getByRole("listitem").filter({ hasText: "Pending report" });
  await expect(pending.getByText("case:43", { exact: true })).toBeVisible();
  await expect(pending.getByText("Pending", { exact: true })).toBeVisible();
  await expect(pending.getByRole("link")).toHaveCount(0);
  const processed = list.getByRole("listitem").filter({ hasText: "Report with a task" });
  await expect(processed.getByText("case:42", { exact: true })).toBeVisible();
  await expect(processed.getByText("Processed", { exact: true })).toBeVisible();
  await expect(list.getByText("BUG task created.", { exact: false })).toHaveCount(1);
  await expect(processed.getByText("Notification", { exact: true })).toBeVisible();
  expect(await response?.text()).not.toContain("Synthetic report payload");
  await expectNoHorizontalScroll(page);

  await processed.getByRole("link", { name: "Open task for Report with a task" }).press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Report with a task" })).toBeVisible();
});
