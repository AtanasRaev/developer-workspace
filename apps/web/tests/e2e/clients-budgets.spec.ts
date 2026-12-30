import { randomUUID } from "node:crypto";
import type { Page, Route } from "@playwright/test";
import type { ClientTotals, ProjectBudgets } from "@devws/contracts";
import { formatDuration } from "../../src/components/app/time-entries/duration";
import { BASE_URL, E2E_USERS } from "./support/env";
import { seed } from "./support/finance";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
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
  ).toHaveText(["Overview", "Clients", "Budgets", "Reports"]);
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
  await expect(page.getByRole("banner")).toContainText("Finances");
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
      path + "/projects/" + p.projectId + "#current-hourly-rate",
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
  await expect(main).toContainText("Assign a client on the project page");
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
  await button(page, "Save client name").press("Enter");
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
  await name.fill("Quartz");
  await create.dblclick();
  await failed;
  await expect(link(page, "Quartz")).toBeVisible();
  expect(writes).toBe(1);
  await expect(main.getByRole("row").last()).toContainText("Unknown");
  await name.fill("Ocean");
  await page.route("**/clients", loseAnswer, { times: 1 });
  await create.press("Enter");
  await expect(main.getByRole("alert")).toContainText("check whether the client was created");
  await expect(create).toBeDisabled();
  await button(page, "Reload clients").click();
  await link(page, "Ocean").click();
  await expect(main).toContainText("No invoices");
  await rename.fill("Forest");
  await save.dblclick();
  await expect(main.getByRole("heading", { name: "Forest" })).toBeVisible();
  expect(writes).toBe(3);
  await page.route("**/api/v1/workspaces/*/clients/*", loseAnswer, { times: 1 });
  await rename.fill("Lake");
  await save.press("Enter");
  await expect(main.getByRole("alert")).toContainText("check whether the client name changed");
  await expect(save).toBeDisabled();
  await button(page, "Reload clients").click();
  await expect(main.getByRole("heading", { name: "Lake" })).toBeVisible();
  await link(page, "Clients").click();
  await expect(link(page, "Lake")).toBeVisible();
  expect(writes).toBe(4);
});

async function addProject(page: Page, api: string) {
  const response = await page.request.post(api + "/projects", {
    headers,
    data: { name: "Oak", creationKey: randomUUID() },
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
  const warning = page.waitForEvent("dialog");
  await page.evaluate(() => setTimeout(() => location.reload(), 0));
  const leaving = await warning;
  expect(leaving.type()).toBe("beforeunload");
  await leaving.dismiss();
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
  await link(tab, "Reload budgets").click();
  await expect(tab.getByRole("table")).toContainText("999999999999999.99 USD");
  await tab.close();
  await button(page, change).click();
  await amount.fill("50");
  await currency.selectOption("JPY");
  await save.click();
  await expect(page.getByRole("table")).toContainText("50 JPY");
  await expect(page.getByRole("table")).toContainText("0.00%");
  await button(page, remove).click();
  await expect(dialog).toHaveAccessibleName("Remove budget for Oak?");
  await expect(dialog).toContainText("Work and invoices stay");
  await button(page, "Cancel").click();
  expect(writes).toBe(2);
  await button(page, remove).click();
  await button(page, "Remove budget").click();
  await expect(button(page, set)).toBeVisible();
  for (const action of [set, remove]) {
    await page.route("**" + endpoint, loseAnswer, { times: 1 });
    await button(page, action).click();
    if (action === set) await amount.fill("0.01");
    await button(page, action === set ? "Save budget" : "Remove budget").press("Enter");
    await expect(alert).toContainText("did not confirm");
    await expect(button(page, action === set ? "Save budget" : "Remove budget")).toBeDisabled();
    await reload.click();
    if (action === set) await expect(page.getByRole("table")).toContainText("0.01 USD");
    else await expect(button(page, set)).toBeVisible();
  }
  expect(writes).toBe(5);
  await button(page, set).click();
  await amount.fill("7");
  const revision = (await (await page.request.get(endpoint)).json()).data.revision;
  expect(
    (await page.request.patch(endpoint, { headers, data: { revision, archive: true } })).ok(),
  ).toBe(true);
  await save.click();
  await expect(alert).toContainText("archived");
  await reload.click();
  await expect(page.getByRole("main")).toContainText("No matching active projects");
  await expect(page.getByRole("main")).not.toContainText("Oak");
  expect(writes).toBe(6);
});

test("budget writes clear protected content when the session or role changes", async ({ page }) => {
  const { api, path } = await start(page, E2E_USERS.budgetAccess, true);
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
});

test("both limits retain a way to manage records", async ({ page }) => {
  const { path, id } = await start(page, E2E_USERS.financeLimits);
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId","creationKey",name,"updatedAt","budgetAmount","budgetCurrency")
 SELECT gen_random_uuid(),$1,gen_random_uuid(),'Test '||n,now(),1,'EUR' FROM generate_series(1,501) n`,
      [id],
    );
    await db.query(
      `INSERT INTO "Client" (id,"workspaceId",name,"updatedAt")
 SELECT gen_random_uuid(),$1,'Client '||n,now() FROM generate_series(1,501) n`,
      [id],
    );
  });
  const main = page.getByRole("main");
  await page.goto(path + "/clients");
  await expect(main).toContainText("more than 500 clients");
  await expect(main.getByRole("table")).toHaveCount(0);
  await expect(main.getByRole("listitem")).toHaveCount(20);
  await main.locator("summary").filter({ hasText: "New client" }).click();
  await page.getByLabel("New client name").fill("Elm");
  await button(page, "Create client").click();
  await page.getByRole("link", { name: /^Elm \(/ }).click();
  await page.getByLabel("Client name", { exact: true }).fill("Fir");
  await button(page, "Save client name").click();
  await expect(main.getByRole("heading", { name: /^Fir \(/ })).toBeVisible();
  await link(page, "Budgets").click();
  await expect(main).toContainText("More than 500 projects have budgets");
  await expect(main.getByRole("link", { name: "Projects", exact: true })).toHaveAttribute(
    "href",
    path + "/projects",
  );
  await expect(main.getByRole("table")).toHaveCount(0);
});
