import { checkDraftSignOut, leaveWarning } from "./support/unsaved-sign-out";
import { menuItem } from "./support/frame";
import { goBackAndSignOut } from "./support/go-back-and-sign-out";
import { randomUUID } from "node:crypto";
import type { Dialog, Page, Route } from "@playwright/test";
import type { ClientTotals, ProjectBudgets } from "@devws/contracts";
import { formatDuration } from "../../src/components/app/time-entries/duration";
import { BASE_URL, E2E_USERS } from "./support/env";
import { seed } from "./support/finance";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";
import { scanAccessibility } from "./support/scan-accessibility";
import { withTestDatabase } from "./support/test-db";

const headers = { origin: BASE_URL };
const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const link = (p: Page, name: string) => p.getByRole("link", { name, exact: true });

async function start(page: Page, user: { name: string; email: string }, team = false) {
  await signUp(page, user);
  const personal = (await link(page, "Finances").getAttribute("href"))!.replace("/finances", "");
  const path: string = team
    ? "/app/workspaces/" +
      (
        await (
          await page.request.post("/api/v1/workspaces", {
            headers,
            data: { name: "Studio", creationKey: randomUUID() },
          })
        ).json()
      ).data.id
    : personal;
  return { path, id: path.split("/")[3]!, api: path.replace("/app/", "/api/v1/"), personal };
}

test("Team client and budget figures agree with both reports and keep saved invoice names", async ({
  page,
}, info) => {
  const { id, path, api, personal } = await start(page, E2E_USERS.ledger, true);
  const { client, project, archived, other } = await seed(id, true);
  await withTestDatabase(async (db) => {
    await db.query(`UPDATE "Client" SET name='Vale' WHERE id=$1`, [other]);
    await db.query(
      `UPDATE "Project" SET "budgetAmount"=100,"budgetCurrency"='EUR' WHERE id=$1 OR id=$2`,
      [project, archived],
    );
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId","creationKey",name,"updatedAt") VALUES(gen_random_uuid(),$1,gen_random_uuid(),'Oak',now())`,
      [id],
    );
    await db.query(
      `INSERT INTO "Client" (id,"workspaceId",name,"updatedAt") VALUES(gen_random_uuid(),$1,'North',now())`,
      [id],
    );
  });
  const main = page.getByRole("main");
  const table = main.getByRole("table");
  const rows = table.locator("tbody tr");
  const label = "Vale · " + client.slice(-8);
  async function capture(view: string) {
    for (const width of [1440, 360]) {
      await page.setViewportSize({ width, height: 840 });
      if (view !== "dialog")
        await expect(rows.first()).toHaveCSS("display", width === 360 ? "grid" : "table-row");
      for (const colorScheme of ["dark", "light"] as const) {
        await page.emulateMedia({ colorScheme });
        await expectNoHorizontalScroll(page);
        expect(await scanAccessibility(page)).toEqual([]);
        await page.screenshot({
          path: info.outputPath(view + "-" + width + "-" + colorScheme + ".png"),
          fullPage: view !== "dialog",
        });
      }
    }
  }
  const clients = path + "/clients";
  await expectPageCsp(page, await page.goto(clients));
  await expect(
    main.getByRole("navigation", { name: "Finance views" }).getByRole("link"),
  ).toHaveText(["Overview", "Invoices", "Clients", "Budgets", "Reports"]);
  const totals: ClientTotals = (await (await page.request.get(api + "/client-totals")).json()).data;
  await expect(rows).toHaveCount(totals.rows.length);
  for (const [index, r] of totals.rows.entries()) {
    const row = rows.nth(index);
    await expect(row.locator("th p")).toHaveText(r.currency ?? "No currency");
    if (r.client)
      await expect(row.getByRole("link")).toHaveAttribute("href", clients + "/" + r.client.id);
    const m = r.amounts;
    await expect(row.locator("td > div")).toHaveText([
      String(r.projectCount),
      ...[m?.estimated, m?.invoiced, m?.received, m?.outstanding, m?.overdue].map(
        (n) => n ?? "No amount",
      ),
      String(r.invoiceCount),
    ]);
  }
  await expect(rows.last()).toContainText("No client");
  await expect(rows.last().getByRole("link")).toHaveCount(0);
  await expect(link(page, label)).toHaveCount(2);
  await capture("clients");
  const search = main.getByRole("searchbox");
  await search.fill("north");
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(clients);
  await main.getByLabel("Currency").selectOption("JPY");
  await button(page, "Apply").click();
  await expect(page).toHaveURL(clients + "?currency=JPY");
  await expect(table).not.toContainText("EUR");
  await expect(table).toContainText("North");
  const documentRead = page.waitForRequest((r) => r.isNavigationRequest());
  await link(page, label).press("Enter");
  expect((await documentRead).url()).toBe(BASE_URL + clients + "/" + client);
  await expect(main.getByRole("heading", { name: label })).toBeVisible();
  await expect(page.locator(".page-head")).toContainText("Clients");
  await page.setViewportSize({ width: 1440, height: 840 });
  await expect(link(page, "Finances")).toHaveAttribute("aria-current", "location");
  await expect(rows).toHaveCount(2);
  await expect(main).toContainText("Unpaid");
  await expect(main).toContainText("Partially paid · Overdue");
  await expect(main).toContainText("Valley");
  await expect(link(page, "INV-3")).toHaveAttribute(
    "href",
    new RegExp("/projects/" + project + "/invoices/"),
  );
  await expect(main.locator('a[href*="/invoices/"]')).toHaveText([
    "INV-3",
    "INV-2",
    "INV-1",
    "Draft",
    "Draft",
  ]);
  await capture("client");
  await link(page, "Budgets").press("Enter");
  await expect(page).toHaveURL(path + "/budgets");
  await expect(link(page, "Budgets")).toHaveAttribute("aria-current", "page");
  const budgets: ProjectBudgets = (await (await page.request.get(api + "/project-budgets")).json())
    .data;
  await expect(rows).toHaveCount(2);
  for (const p of budgets.projects) {
    const row = rows.filter({ has: page.locator('a[href$="/' + p.projectId + '"]') });
    const money = (n: string) => n + " " + p.budget.currency;
    await expect(row.locator("td > div").first()).toHaveText(money(p.budget.amount));
    await expect(row.locator("td").nth(1)).toContainText(money(p.used));
    await expect(row.locator("td").nth(2)).toContainText(
      p.remaining.startsWith("-")
        ? "Over budget by " + money(p.remaining.slice(1))
        : money(p.remaining),
    );
    await expect(row.locator("td").nth(3)).toContainText(p.usagePercent + "%");
    await expect(row.locator("rect[height='6']")).toHaveAttribute(
      "width",
      String(Math.min(Number(p.usagePercent), 100)),
    );
    for (const c of p.otherCurrencies) await expect(row).toContainText(c.amount + " " + c.currency);
    await expect(row).toContainText(
      (formatDuration(p.unratedSeconds) || "0 s") + " without a rate",
    );
    await expect(row.locator('a[href$="#current-hourly-rate"]')).toHaveAttribute(
      "href",
      path + "/projects/" + p.projectId + "/settings#current-hourly-rate",
    );
  }
  await expect(rows.first()).toContainText("Over budget by");
  await expect(rows.last()).toContainText("Archived");
  await expect(rows.last().getByRole("button")).toHaveCount(0);
  await expect(button(page, "Set budget for Oak")).toBeVisible();
  await capture("budgets");
  await button(page, "Change budget for Harbour").press("Enter");
  await expect(page.getByLabel("Budget amount")).toBeFocused();
  await capture("dialog");
  await page.keyboard.press("Escape");
  await search.fill(label);
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(path + "/budgets");
  await main.getByLabel("Currency").selectOption("JPY");
  await button(page, "Apply").click();
  await expect(page).toHaveURL(path + "/budgets?currency=JPY");
  await expect(table).toHaveCount(0);
  await withTestDatabase(async (db) => {
    await db.query(`UPDATE "Project" SET "clientId"=$1 WHERE id=$2`, [other, project]);
    await db.query(`UPDATE "Client" SET name=repeat('C',200) WHERE id=$1`, [other]);
    await db.query(
      `UPDATE "Project" SET name=repeat('P',200),"budgetAmount"=999999999999999.99 WHERE id=$1`,
      [project],
    );
  });
  await page.goto(clients + "/" + client);
  await expect(main).toContainText("Open a project and assign a client in Settings");
  await expect(link(page, "INV-3")).toBeVisible();
  await expect(rows.locator("td > div")).toHaveText([
    "0",
    "0.00",
    "300.00",
    "120.00",
    "180.00",
    "80.00",
    "3",
  ]);
  await page.getByLabel("Client name", { exact: true }).fill("Renamed");
  await pressEnabled(button(page, "Save client name"));
  await expect(main.getByRole("heading", { name: "Renamed" })).toBeVisible();
  await expect(main).toContainText("Valley");
  await page.goto(clients + "/" + other);
  await expect(main).toContainText("Archived");
  await expect(main).toContainText("No invoices");
  await expect(main.locator('a[href$="/' + project + '"]')).toContainText("P".repeat(200));
  await expectNoHorizontalScroll(page);
  for (const url of [clients, path + "/budgets"]) {
    await page.goto(url);
    await expect(main).toContainText("C".repeat(200));
    await expectNoHorizontalScroll(page);
  }
  await expect(table).toContainText("999999999999999.99 EUR");
  for (const url of [
    personal + "/clients/" + client,
    clients + "/" + randomUUID(),
    clients + "/bad",
  ]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("Renamed");
  }
  await page.goto(clients);
  await link(page, "Renamed").click();
  await link(page, "Budgets").click();
  await page.goBack();
  await expect(main).toContainText("Valley");
  expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
  for (const visit of [
    () => page.goForward(),
    () => page.goBack(),
    () => page.goBack(),
    () => page.reload(),
  ]) {
    await visit();
    await expect(page).toHaveURL(/\/sign-in/);
    await expect(page.locator("body")).not.toContainText(/Valley|Renamed|999999999999999/);
  }
});

async function question(
  page: Page,
  action: () => Promise<unknown>,
  accept = false,
  type = "beforeunload",
) {
  const prompt = page.waitForEvent("dialog", { timeout: 3000 });
  const [kind] = await Promise.all([
    prompt.then(async (d) => {
      if (accept) await d.accept();
      else await d.dismiss();
      return d.type();
    }),
    action(),
  ]);
  expect(kind).toBe(type);
}

async function savedNotice(page: Page, text: string) {
  const status = page.getByRole("main").getByRole("status");
  await expect(status).toContainText(text);
  await expect(status).toBeFocused();
  await expect(status).toBeInViewport();
  await page.keyboard.press("Tab");
}

async function refuse(route: Route) {
  await route.fulfill({ status: 400, json: { error: { code: "BAD_REQUEST" } } });
}

async function loseAnswer(route: Route) {
  const response = await route.fetch();
  expect(response.ok()).toBe(true);
  await route.abort();
}

test("Personal creation and rename keep confirmed names and never repeat an unknown change", async ({
  page,
}) => {
  const { path, api } = await start(page, E2E_USERS.clientWrites);
  await page.goto(path + "/clients");
  const main = page.getByRole("main");
  await expect(main).toContainText("No clients. Create a client");
  const create = button(page, "Create client");
  const save = button(page, "Save client name");
  await expect(create).toBeHidden();
  const open = main.locator("summary").filter({ hasText: "New client" });
  await open.press("Enter");
  const name = page.getByLabel("New client name");
  const rename = page.getByLabel("Client name", { exact: true });
  let writes = 0;
  page.on("request", (r) => {
    if (r.url().includes(api + "/clients") && r.method() !== "GET") writes++;
  });
  const failed = page.waitForEvent("requestfailed", (request) =>
    request.url().includes("/client-totals"),
  );
  await page.route("**/client-totals*", (route) => route.abort());
  await page.route("**" + api + "/clients", refuse, { times: 1 });
  await name.fill("East");
  await create.click();
  await expect(main.getByRole("alert")).toContainText("Check the values");
  await expect(name).toBeEditable();
  await question(page, () => link(page, "Budgets").click());
  await expect(name).toHaveValue("East");
  await name.fill("Quartz");
  await create.dblclick();
  await failed;
  await expect(link(page, "Quartz")).toBeVisible();
  expect(writes).toBe(2);
  await expect(main.getByRole("row").last()).toContainText("Unknown");
  await expect(main.getByRole("status")).toContainText("Client created.");
  await expect(link(page, "Quartz")).toBeFocused();
  await expect(link(page, "Refresh figures")).toBeVisible();
  await create.click();
  await expect(main.getByRole("status")).toHaveCount(0);
  await name.fill("Ocean");
  await expect(main.getByRole("status")).toHaveCount(0);
  await page.route("**/clients", loseAnswer, { times: 1 });
  await create.press("Enter");
  await expect(main.getByRole("alert")).toContainText("check whether the client was created");
  await expect(create).toBeDisabled();
  await expect(name).toHaveValue("Ocean");
  await expect(name).toHaveJSProperty("readOnly", true);
  await expect(name).toBeEnabled();
  await name.press("Enter");
  expect(writes).toBe(3);
  await checkDraftSignOut(page);
  await question(page, () => link(page, "Budgets").click());
  await question(page, () => button(page, "Reload clients").click());
  await expect(name).toHaveValue("Ocean");
  await expect(main.getByRole("status")).toHaveCount(0);
  await question(page, () => button(page, "Reload clients").click(), true);
  await link(page, "Ocean").click();
  await expect(main).toContainText("No invoices");
  await page.route(
    "**" + api + "/clients/*",
    (route) => route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND" } } }),
    { times: 1 },
  );
  await rename.fill("West");
  await save.click();
  await expect(main.getByRole("alert")).toContainText("You cannot make this change.");
  await expect(rename).toBeEditable();
  await question(page, () => page.evaluate(() => location.reload()));
  await expect(rename).toHaveValue("West");
  await rename.fill("Forest");
  await save.dblclick();
  await expect(main.getByRole("heading", { name: "Forest" })).toBeVisible();
  expect(writes).toBe(5);
  await expect(main.getByRole("status")).toContainText("Client name saved.");
  await expect(main.getByRole("heading", { name: "Forest" })).toBeFocused();
  await expect(link(page, "Refresh figures")).toBeVisible();
  await page.route("**/api/v1/workspaces/*/clients/*", loseAnswer, { times: 1 });
  await rename.fill("Lake");
  await expect(main.getByRole("status")).toHaveCount(0);
  await save.press("Enter");
  await expect(main.getByRole("alert")).toContainText("check whether the client name changed");
  await expect(save).toBeDisabled();
  await expect(main.getByRole("status")).toHaveCount(0);
  await expect(rename).toHaveValue("Lake");
  await expect(rename).toBeEnabled();
  await expect(rename).toHaveJSProperty("readOnly", true);
  await question(page, () => page.evaluate(() => history.back()));
  await expect(rename).toHaveValue("Lake");
  await question(page, () => button(page, "Reload clients").click(), true);
  await expect(main.getByRole("heading", { name: "Lake" })).toBeVisible();
  await link(page, "Clients").click();
  await expect(link(page, "Lake")).toBeVisible();
  expect(writes).toBe(6);
});

async function addProject(page: Page, api: string, name = "Oak") {
  const response = await page.request.post(api + "/projects", {
    headers,
    data: { name, creationKey: randomUUID() },
  });
  expect(response.status()).toBe(201);
  return api + "/projects/" + (await response.json()).data.id;
}

test("budget edits use the displayed revision, preserve drafts and recover from lost replies", async ({
  page,
  context,
}) => {
  const { id, path, api } = await start(page, E2E_USERS.budgetWrites);
  const endpoint = await addProject(page, api);
  await withTestDatabase(async (db) => {
    await db.query(
      `UPDATE "UserPreferences" SET currency='USD' WHERE "userId"=(SELECT "ownerId" FROM "Workspace" WHERE id=$1)`,
      [id],
    );
  });
  const url = path + "/budgets";
  await page.goto(url);
  const tab = await context.newPage();
  await tab.goto(url);
  let writes = 0;
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().endsWith(endpoint)) writes++;
  });
  const set = "Set budget for Oak",
    change = "Change budget for Oak",
    remove = "Remove budget for Oak";
  const dialog = page.getByRole("dialog");
  const amount = dialog.getByLabel("Budget amount");
  const currency = dialog.getByLabel("Budget currency");
  const save = button(page, "Save budget");
  const reload = link(page, "Reload budgets");
  const alert = dialog.getByRole("alert");
  await button(page, set).press("Enter");
  await expect(currency).toHaveValue("USD");
  await amount.fill("37");
  const questions: string[] = [];
  const answer = async (prompt: Dialog) => {
    questions.push(prompt.message());
    if (questions.length === 1) await prompt.dismiss();
    else await prompt.accept();
  };
  page.on("dialog", answer);
  await amount.press("Escape");
  await expect(amount).toHaveValue("37");
  expect(questions).toEqual([leaveWarning + " Discard the unsaved budget?"]);
  await amount.fill("38");
  await amount.press("Escape");
  await expect(dialog).toHaveCount(0);
  page.off("dialog", answer);
  expect(questions).toEqual([
    leaveWarning + " Discard the unsaved budget?",
    leaveWarning + " Discard the unsaved budget?",
  ]);
  await expect(button(page, set)).toBeFocused();
  await button(page, set).press("Enter");
  await expect(amount).toHaveValue("");
  // A native close can occur even when the parent has not dismissed the dialog.
  await amount.fill("39");
  await dialog.evaluate((node: HTMLDialogElement) => node.close());
  await expect(dialog).toBeVisible();
  await expect(amount).toHaveValue("39");
  for (const [code, value] of [
    ["JPY", "1.1"],
    ["KRW", "1.00"],
    ["EUR", "0"],
    ["USD", "1.234"],
    ["USD", "1000000000000000"],
    ["USD", "01"],
  ] as const) {
    await currency.selectOption(code);
    await amount.fill(value);
    await save.click();
    await expect(alert).toContainText("Check the budget currency and amount");
  }
  expect(writes).toBe(0);
  await amount.fill("");
  await amount.pressSequentially("999999999999999.99");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(amount).toHaveValue("999999999999999.99");
  await question(page, () => page.evaluate(() => location.reload()));
  await expect(amount).toHaveValue("999999999999999.99");
  await page.route("**/project-budgets?*", (r) => r.abort(), { times: 1 });
  await save.dblclick();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("table")).toContainText("999999999999999.99 USD");
  await expect(page.getByRole("table")).toContainText("Unknown");
  expect(writes).toBe(1);
  await button(tab, set).click();
  await tab.getByLabel("Budget amount").fill("5");
  await button(tab, "Save budget").click();
  await expect(tab.getByRole("dialog").getByRole("alert")).toContainText("changed elsewhere");
  await expect(tab.getByLabel("Budget amount")).toHaveValue("5");
  await question(tab, () => link(tab, "Reload budgets").click());
  await expect(tab.getByLabel("Budget amount")).toHaveValue("5");
  await expect(tab.getByLabel("Budget currency")).toHaveValue("USD");
  await question(tab, () => link(tab, "Reload budgets").click(), true);
  await expect(tab.getByRole("table")).toContainText("999999999999999.99 USD");
  await tab.close();
  await page.setViewportSize({ width: 360, height: 650 });
  await button(page, change).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await button(page, change).click();
  await amount.fill("50");
  await currency.selectOption("JPY");
  await save.click();
  await expect(page.getByRole("table")).toContainText("50 JPY");
  await expect(page.getByRole("table")).toContainText("0.00%");
  await savedNotice(page, "Budget saved.");
  await expect(link(page, "Oak")).toBeFocused();
  await button(page, remove).click();
  await expect(dialog).toHaveAccessibleName("Remove budget for Oak?");
  await expect(dialog).toContainText("Work and invoices stay");
  await button(page, "Cancel").click();
  expect(writes).toBe(2);
  await button(page, remove).click();
  await button(page, "Remove budget").click();
  await expect(button(page, set)).toBeVisible();
  await savedNotice(page, "Budget removed.");
  await expect(link(page, "Oak")).toBeFocused();
  for (const action of [set, change, remove]) {
    const submit = button(page, action === remove ? "Remove budget" : "Save budget");
    await page.route("**" + endpoint, refuse, { times: 1 });
    await button(page, action).click();
    if (action !== remove) {
      await amount.fill("98");
      await currency.selectOption("JPY");
    }
    await submit.click();
    await expect(alert).toContainText("Check the values");
    await expect(submit).toBeDisabled();
    if (action !== remove) {
      await expect(dialog).toHaveJSProperty("open", true);
      expect(await dialog.evaluate((node) => node.matches(":modal"))).toBe(true);
      await question(page, () => page.evaluate(() => history.back()));
      await question(page, () => page.evaluate(() => location.reload()));
      await question(page, () => button(page, "Cancel").click(), false, "confirm");
      await expect(amount).toHaveValue("98");
      await expect(currency).toHaveValue("JPY");
      await question(page, () => page.keyboard.press("Escape"), true, "confirm");
    } else await button(page, "Cancel").click();
    await expect(dialog).toHaveCount(0);
    await page.route("**" + endpoint, loseAnswer, { times: 1 });
    await button(page, action).click();
    if (action !== remove) await amount.fill(action === set ? "0.01" : "0.02");
    await submit.press("Enter");
    await expect(alert).toContainText("did not confirm");
    await expect(submit).toBeDisabled();
    if (action !== remove) {
      await question(page, () => page.keyboard.press("Escape"), false, "confirm");
      await question(page, () => button(page, "Cancel").click(), false, "confirm");
      await expect(amount).toHaveValue(action === set ? "0.01" : "0.02");
      await expect(currency).toHaveValue("USD");
      await question(page, () => reload.click(), true);
    } else await reload.click();
    if (action !== remove)
      await expect(page.getByRole("table")).toContainText(action === set ? "0.01 USD" : "0.02 USD");
    else await expect(button(page, set)).toBeVisible();
  }
  expect(writes).toBe(9);
  await button(page, set).click();
  await amount.fill("7");
  const revision = (await (await page.request.get(endpoint)).json()).data.revision;
  expect(
    (await page.request.patch(endpoint, { headers, data: { revision, archive: true } })).ok(),
  ).toBe(true);
  await save.click();
  await expect(alert).toContainText("archived");
  await question(page, () => page.keyboard.press("Escape"), false, "confirm");
  await expect(amount).toHaveValue("7");
  await question(page, () => reload.click(), true);
  await expect(page.getByRole("main")).toContainText("No matching active projects");
  await expect(page.getByRole("main")).not.toContainText("Oak");
  expect(writes).toBe(10);
});

async function submitBudget(page: Page, action: string, amount: string) {
  await button(page, action).click();
  await page.getByLabel("Budget currency").selectOption("EUR");
  await page.getByLabel("Budget amount").fill(amount);
  await button(page, "Save budget").click();
}

async function checkUnknown(page: Page, name: string) {
  const row = page.getByRole("row").filter({ has: link(page, name) });
  await expect(row.locator("td > div")).toHaveText([
    "Unknown",
    "Unknown",
    "Unknown",
    "Unknown",
    "Unknown",
    /Not confirmed.*Reload budgets/,
  ]);
  await expect(row.getByRole("button")).toHaveCount(0);
}

test("Team removal with a lost reply hides the previous budget until reload", async ({ page }) => {
  const { path, api } = await start(page, E2E_USERS.budgetRemoval, true);
  const oak = await addProject(page, api);
  await page.goto(path + "/budgets?currency=EUR");
  await submitBudget(page, "Set budget for Oak", "7900");
  await savedNotice(page, "Budget saved.");
  await expect(page.getByRole("table")).toContainText("0.00%");
  await page.route(
    "**" + oak,
    async (route) => {
      await expect(page.locator('main [role="status"]', { hasText: "Budget saved." })).toHaveCount(
        0,
      );
      await loseAnswer(route);
    },
    { times: 1 },
  );
  await button(page, "Remove budget for Oak").click();
  await button(page, "Remove budget").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("did not confirm");
  await button(page, "Cancel").click();
  await expect(page.getByRole("main").getByRole("status")).toHaveCount(0);
  await checkUnknown(page, "Oak");
  await expect(link(page, "Reload budgets")).toHaveAttribute(
    "href",
    path + "/budgets?currency=EUR",
  );
  await link(page, "Reload budgets").click();
  await expect(button(page, "Set budget for Oak")).toBeEnabled();
  await expect(page.getByRole("main")).not.toContainText("7900");
});

test("Personal budget rows remember failed attempts across search and other edits", async ({
  page,
}) => {
  const { path, api } = await start(page, E2E_USERS.budgetRecovery);
  const oak = await addProject(page, api);
  const elm = await addProject(page, api, "Elm");
  await page.goto(path + "/budgets");
  const main = page.getByRole("main");
  const search = main.getByRole("searchbox");
  const status = main.getByRole("status");
  const set = "Set budget for Oak";
  const change = "Change budget for Elm";
  const elmRow = page.getByRole("row").filter({ has: link(page, "Elm") });
  const oakItem = main.getByRole("listitem").filter({ has: link(page, "Oak") });
  await submitBudget(page, "Set budget for Elm", "1250");
  await expect(status).toContainText("Budget saved.");
  await expect(elmRow).toContainText("0.00%");
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes(api + "/project")) requests.push(r.method());
  });
  await page.route("**" + oak, (route) => route.abort(), { times: 1 });
  await submitBudget(page, set, "20");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("did not confirm");
  await question(page, () => button(page, "Cancel").click(), true, "confirm");
  await expect(status).toHaveCount(0);
  await search.fill("Elm");
  await expect(oakItem).toHaveCount(0);
  await search.clear();
  await expect(oakItem).toContainText("Not confirmed");
  await expect(oakItem.getByRole("button")).toHaveCount(0);
  await expect(oakItem.getByRole("link", { name: "Reload budgets" })).toBeVisible();
  expect(requests).toEqual(["PATCH"]);

  await submitBudget(page, change, "1300");
  await expect(status).toContainText("Budget saved.");
  await expect(elmRow).toContainText("0.00%");
  await expect(oakItem).toContainText("Not confirmed");
  requests.length = 0;
  await page.route("**" + elm, loseAnswer, { times: 1 });
  await submitBudget(page, change, "1600");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("did not confirm");
  await question(page, () => page.keyboard.press("Escape"), true, "confirm");
  await expect(status).toHaveCount(0);
  await search.fill("Oak");
  await expect(elmRow).toHaveCount(0);
  await search.clear();
  await checkUnknown(page, "Elm");
  await expect(oakItem).toContainText("Not confirmed");
  expect(requests).toEqual(["PATCH"]);
  await oakItem.getByRole("link", { name: "Reload budgets" }).click();
  await expect(button(page, set)).toBeEnabled();
  await expect(elmRow).toContainText("1600.00 EUR");
  await expect(button(page, change)).toBeEnabled();

  const revision = (await (await page.request.get(elm)).json()).data.revision;
  expect(
    (
      await page.request.patch(elm, {
        headers,
        data: { revision, budget: { amount: "1700", currency: "EUR" } },
      })
    ).ok(),
  ).toBe(true);
  requests.length = 0;
  await submitBudget(page, change, "1800");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("changed elsewhere");
  await question(page, () => page.keyboard.press("Escape"), true, "confirm");
  await expect(elmRow).toContainText("Changed elsewhere");
  await expect(elmRow.getByRole("button")).toHaveCount(0);
  expect(requests).toEqual(["PATCH"]);
  await link(page, "Reload budgets").click();
  await expect(elmRow).toContainText("1700.00 EUR");
  await expect(button(page, change)).toBeEnabled();
  const oakRevision = (await (await page.request.get(oak)).json()).data.revision;
  expect(
    (
      await page.request.patch(oak, { headers, data: { revision: oakRevision, archive: true } })
    ).ok(),
  ).toBe(true);
  await submitBudget(page, set, "7");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("archived");
  await question(page, () => page.keyboard.press("Escape"), true, "confirm");
  await expect(oakItem).toContainText("Changed elsewhere");
  await expect(button(page, set)).toHaveCount(0);
  await link(page, "Reload budgets").click();
  await expect(main).not.toContainText("Oak");
});

test("client and budget writes clear protected content when the session or role changes", async ({
  page,
}) => {
  const { api, path, id } = await start(page, E2E_USERS.budgetAccess, true);
  const { client } = await seed(id);
  const main = page.getByRole("main");
  for (const suffix of ["", "/" + client]) {
    for (const status of [403, 404]) {
      await page.goto(path + "/clients" + suffix);
      await expect(main).toContainText("300.00");
      if (!suffix) await main.locator("summary").filter({ hasText: "New client" }).click();
      await page
        .getByLabel(suffix ? "Client name" : "New client name", { exact: true })
        .fill("Fir");
      await page.route(
        "**" + api + "/clients" + suffix,
        (r) =>
          r.fulfill({
            status,
            json: { error: { code: status === 403 ? "FORBIDDEN" : "WORKSPACE_NOT_FOUND" } },
          }),
        { times: 1 },
      );
      await button(page, suffix ? "Save client name" : "Create client").click();
      await expect(main.getByRole("alert")).toContainText("no longer have permission");
      await expect(link(page, "Back to overview")).toHaveAttribute("href", "/app");
      await expect(page.locator("body")).not.toContainText(/Vale|300.00|Valley/);
      await expect(main.getByRole("textbox")).toHaveCount(0);
    }
  }
  const endpoint = await addProject(page, api);
  for (const status of [403, 401]) {
    await page.goto(path + "/budgets");
    await button(page, "Set budget for Oak").click();
    await page.getByLabel("Budget amount").fill("12345");
    await page.route(
      "**" + endpoint,
      (r) =>
        r.fulfill({
          status,
          json: { error: { code: status === 403 ? "FORBIDDEN" : "UNAUTHENTICATED" } },
        }),
      { times: 1 },
    );
    await button(page, "Save budget").click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      status === 403 ? "no longer have permission" : "session ended",
    );
    await expect(page.getByRole("main")).not.toContainText("Oak");
    await expect(link(page, status === 403 ? "Back to overview" : "Sign in")).toHaveAttribute(
      "href",
      status === 403 ? "/app" : "/sign-in",
    );
  }
  await page.goto(path + "/clients");
  await page.goto(path + "/clients/" + client);
  await page.goto(path + "/budgets");
  await expect(main).toContainText("Oak");
  const other = await page.context().newPage();
  await goBackAndSignOut(page, {
    check: () => expect(main).toContainText("300.00"),
    signOut: async () => {
      await other.goto("/app");
      await (await menuItem(other, "Sign out")).click();
      await expect(other).toHaveURL(/\/sign-in/);
    },
  });
  const privateData = /Vale|Valley|Oak|300\.00/;
  for (const visit of [() => page.goForward(), () => page.goBack()]) {
    await visit();
    await expect(page).toHaveURL(/\/sign-in/);
    await expect(page.locator("body")).not.toContainText(privateData);
  }
  await signUp(other, E2E_USERS.financeOther);
  for (const visit of [() => page.goBack(), () => page.goForward()]) {
    await visit();
    await expect(page.locator("body")).not.toContainText(privateData);
  }
  await other.close();
});

test("both limits retain a way to manage records", async ({ page }) => {
  const { path, id, api } = await start(page, E2E_USERS.financeLimits);
  await addProject(page, api);
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId","creationKey",name,"updatedAt","budgetAmount","budgetCurrency")
 SELECT gen_random_uuid(),$1,gen_random_uuid(),'Test '||n,now(),1,'EUR' FROM generate_series(1,500) n`,
      [id],
    );
    await db.query(
      `INSERT INTO "Client" (id,"workspaceId",name,"updatedAt")
 SELECT gen_random_uuid(),$1,'Client '||n,now() FROM generate_series(1,500) n`,
      [id],
    );
  });
  const main = page.getByRole("main");
  await page.goto(path + "/clients?currency=JPY");
  await main.getByRole("searchbox").fill("Client 20");
  await main.locator("summary").filter({ hasText: "New client" }).click();
  await page.getByLabel("New client name").fill("Rowan");
  await button(page, "Create client").click();
  await expect(main).toContainText("more than 500 clients");
  await expect(main.getByRole("table")).toHaveCount(0);
  await expect(main.getByRole("link", { name: /^Rowan$/ })).toBeVisible();
  await expect(main.getByRole("link", { name: /^Client 20$/ })).toHaveCount(1);
  await link(page, "First client page").click();
  await expect(main).toContainText("more than 500 clients");
  await expect(main.getByRole("table")).toHaveCount(0);
  await expect(main.getByRole("listitem")).toHaveCount(20);
  await main.locator("summary").filter({ hasText: "New client" }).click();
  await page.getByLabel("New client name").fill("Elm");
  await button(page, "Create client").click();
  await page.getByRole("link", { name: /^Elm$/ }).click();
  await page.getByLabel("Client name", { exact: true }).fill("Fir");
  await button(page, "Save client name").click();
  await expect(main.getByRole("heading", { name: /^Fir$/ })).toBeVisible();
  await link(page, "Budgets").click();
  await expect(main.getByRole("table").locator("tbody tr")).toHaveCount(500);
  await page.setViewportSize({ width: 360, height: 650 });
  await button(page, "Change budget for Test 99").press("Enter");
  await page.getByLabel("Budget amount").fill("2");
  await button(page, "Save budget").press("Enter");
  await savedNotice(page, "Test 99 · Budget saved.");
  await expect(main.getByRole("table").locator("tbody tr")).toHaveCount(500);
  await main.getByLabel("Currency").selectOption("JPY");
  await button(page, "Apply").click();
  await main.getByRole("searchbox").fill("Oak");
  await button(page, "Set budget for Oak").click();
  await page.getByLabel("Budget amount").fill("19");
  await page.getByLabel("Budget currency").selectOption("JPY");
  await button(page, "Save budget").click();
  await savedNotice(page, "Budget saved.");
  await expect(main).toContainText("More than 500 projects have budgets");
  await expect(main.getByRole("table")).toHaveCount(0);
  await expect(main.getByRole("link", { name: "Projects", exact: true })).toBeFocused();
  await page.reload();
  await expect(main).toContainText("More than 500 projects have budgets");
  await expect(main.getByRole("link", { name: "Projects", exact: true })).toHaveAttribute(
    "href",
    path + "/projects",
  );
  await expect(main.getByRole("table")).toHaveCount(0);
});
