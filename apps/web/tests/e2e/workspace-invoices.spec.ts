import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import type { WorkspaceInvoices } from "@devws/contracts";
import { BASE_URL, E2E_USERS } from "./support/env";
import { goBackAndSignOut } from "./support/go-back-and-sign-out";
import { seed } from "./support/finance";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import { setE2eTimeZone, withTestDatabase } from "./support/test-db";

const headers = { origin: BASE_URL };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });
const table = (page: Page) => page.getByRole("table", { name: "Invoices" });
const rows = (page: Page) => table(page).locator("tbody tr");

async function setup(page: Page, user: { name: string; email: string }, team = false) {
  await signUp(page, user);
  await setE2eTimeZone(user.email, "America/New_York");
  const personal = (await link(page, "Finances").getAttribute("href"))!.split("/")[3]!;
  const id: string = team
    ? (
        await (
          await page.request.post("/api/v1/workspaces", {
            headers,
            data: { name: "Studio", creationKey: randomUUID() },
          })
        ).json()
      ).data.id
    : personal;
  const root = "/app/workspaces/" + id;
  return {
    id,
    personal,
    root,
    path: root + "/invoices",
    api: "/api/v1/workspaces/" + id + "/invoices/search",
  };
}

async function drafts(id: string, project: string, client: string, count: number) {
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "Invoice" (id,"workspaceId","projectId","clientId","projectName","clientName",currency,total,"createdAt","dueDate")
    SELECT gen_random_uuid(),$1,$2,$3,'Lake %_','Stone','JPY',n,'2025-03-10'::timestamptz+n*interval '1 minute','2025-04-01'::date+n FROM generate_series(1,$4::int) n`,
      [id, project, client, count],
    );
  });
}

test("Personal list and totals agree with search, including reversed payments, draft dates and saved names", async ({
  page,
}, info) => {
  const { id, path, root, api } = await setup(page, E2E_USERS.invoiceList);
  await link(page, "Finances").press("Enter");
  await link(page, "Invoices").press("Enter");
  await expect(page).toHaveURL(path);
  const main = page.getByRole("main");
  await expect(main).toContainText("No invoices yet");
  await expect(link(page, "Finances")).toHaveAttribute("aria-current", "location");
  await expect(link(page, "Invoices")).toHaveAttribute("aria-current", "page");
  await expect(page.locator("header")).toContainText("Finances");
  const { project, archived, client } = await seed(id, true);
  await drafts(id, archived, client, 1);
  await withTestDatabase(async (db) => {
    await db.query('UPDATE "Client" SET name=$1 WHERE id=$2', ["Atlas", client]);
    await db.query('UPDATE "Project" SET name=$1 WHERE id=$2', ["Harbour North", project]);
    await db.query('UPDATE "Project" SET "clientId"=null WHERE id=$1', [archived]);
  });
  const result: WorkspaceInvoices = (
    await (await page.request.post(api, { headers, data: {} })).json()
  ).data;
  await page.route("**/*.js*", (r) => r.abort());
  await expectPageCsp(page, await page.goto(path));
  await expect(rows(page)).toHaveCount(result.items.length);
  await expect(button(page, "Download CSV")).toBeDisabled();
  await page.unrouteAll();
  await page.reload();
  await expect(main).toContainText("America/New_York");
  const links = table(page).getByRole("link");
  const names = await links.evaluateAll((els) => els.map((el) => el.textContent));
  expect(new Set(names).size).toBe(result.items.length);
  for (const [index, i] of result.items.entries()) {
    const row = rows(page).nth(index);
    const p = i.payments;
    await expect(links.nth(index)).toHaveAttribute(
      "href",
      root + "/projects/" + i.projectId + "/invoices/" + i.id,
    );
    await expect(links.nth(index)).toHaveAccessibleName(
      new RegExp("^" + (i.number ? "INV-" + i.number : "Draft.*") + " · " + i.clientName),
    );
    await expect(row.locator("td > div")).toHaveText([
      i.clientName,
      i.projectName,
      new Date(i.finalizedAt ?? i.createdAt).toLocaleDateString("sv-SE", {
        timeZone: "America/New_York",
      }),
      i.dueDate ?? "No due date",
      i.total + " " + i.currency,
      p ? p.netPaid + " " + i.currency : "—",
      p ? p.outstanding + " " + i.currency : "Not finalized",
      p
        ? { paid: "Paid", unpaid: "Unpaid", partially_paid: "Partially paid" }[p.status] +
          (p.overdue ? "Overdue" : "")
        : "Draft",
    ]);
  }
  await expect(main.locator("dl")).toHaveCount(2);
  for (const [index, total] of result.allTimeTotals!.entries()) {
    const amounts = main.locator("dl").nth(index);
    await expect(amounts.locator("dt")).toHaveText(["Outstanding", "Overdue", "Drafts"]);
    await expect(amounts.locator("dd")).toHaveText(
      [total.outstanding, total.overdue, total.drafts].flatMap((t) => [
        t.amount + " " + total.currency,
        t.count + (t.count === 1 ? " invoice" : " invoices"),
      ]),
    );
  }
  const details = main.locator("details").filter({ hasText: "Prepare an invoice" });
  await expect(details).not.toHaveAttribute("open", "");
  async function capture(view: string) {
    for (const width of [1440, 360]) {
      await page.setViewportSize({ width, height: 900 });
      if (width === 360) {
        const dates = main.locator('input[type="date"]');
        const sizes = await dates.evaluateAll((els) => els.map((el) => el.clientWidth));
        expect(sizes).toEqual([expect.any(Number), expect.any(Number)]);
        expect(Math.min(...sizes)).toBeGreaterThan(200);
      }
      if (view !== "empty")
        await expect(rows(page).first()).toHaveCSS("display", width === 360 ? "grid" : "table-row");
      for (const colorScheme of ["dark", "light"] as const) {
        await page.emulateMedia({ colorScheme });
        await expectNoHorizontalScroll(page);
        expect(await scanAccessibility(page)).toEqual([]);
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({
          path: info.outputPath(view + "-" + width + "-" + colorScheme + ".png"),
          fullPage: true,
        });
      }
    }
  }
  await capture("list");
  const summary = details.locator("summary");
  await summary.press("Enter");
  await expect(details).toContainText("243.37 EUR");
  await expect(details).toContainText("81 JPY");
  await expect(details).toContainText("Atlas");
  await expect(details.getByRole("link", { name: /Harbour North/ })).toHaveAttribute(
    "href",
    root + "/projects/" + project + "/invoices/new",
  );
  await expect(
    details.getByRole("link", { name: /Archived.*Restore the project and assign a client first/ }),
  ).toHaveAttribute("href", root + "/projects/" + archived + "/settings#client");
  await capture("prepare");
  await summary.press("Enter");
  await page.getByRole("searchbox").fill("Absent");
  await expect(main).toContainText("No invoices match");
  await expect(main.locator("dl")).toHaveCount(2);
  await capture("empty");
  await link(page, "All invoices").click();
  await expect(rows(page)).toHaveCount(result.items.length);
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "Invoice" (id,"workspaceId","projectId","clientId","projectName","clientName",currency,total)
    VALUES(gen_random_uuid(),$1,$2,$3,repeat('W',200),repeat('M',200),'EUR',9999999999999999999999999999.99)`,
      [id, project, client],
    );
  });
  await page.reload();
  await expect(rows(page).first()).toContainText("9999999999999999999999999999.99 EUR");
  await expectNoHorizontalScroll(page);
});

test("Team Owner filters the whole list, downloads confirmed results and restarts a stale cursor", async ({
  page,
}) => {
  const { id, path, root, api, personal } = await setup(page, E2E_USERS.invoicePaging, true);
  const { project, client } = await seed(id);
  const foreign = await seed(personal);
  await drafts(id, project, client, 1);
  const main = page.getByRole("main");
  const more = button(page, "More invoices");
  const csv = button(page, "Download CSV");
  const search = page.getByRole("searchbox");
  const query = {
    projectId: project,
    clientId: client,
    currency: "JPY",
    sort: "due",
    from: "2025-03-01",
    to: "2025-03-31",
  };
  await page.goto(path + "?currency=JPY");
  await expect(rows(page)).toHaveCount(1);
  await expect(more).toHaveCount(0);
  await drafts(id, project, client, 49);
  await page.reload();
  await expect(rows(page)).toHaveCount(50);
  await expect(more).toHaveCount(0);
  await drafts(id, project, client, 1);
  await main.getByRole("combobox", { name: "Project", exact: true }).selectOption(project);
  await main.getByRole("combobox", { name: "Client", exact: true }).selectOption(client);
  await main.getByRole("combobox", { name: "Status", exact: true }).selectOption("draft");
  await main.getByLabel("Start date").fill(query.from);
  await main.getByLabel("End date").fill(query.to);
  await main.getByRole("combobox", { name: "Order", exact: true }).selectOption("due");
  await button(page, "Apply").press("Enter");
  await expect(more).toBeVisible();
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
    ...query,
    status: "draft",
  });
  const applied = page.url();
  await main.locator("summary").press("Enter");
  await expect(main.locator("details").filter({ hasText: "Prepare an invoice" })).toContainText(
    "243.37 EUR",
  );
  await expect(main.locator("details").filter({ hasText: "Prepare an invoice" })).toContainText(
    "Invoice filters and search do not change",
  );
  const first = (
    await (await page.request.post(api, { headers, data: { ...query, state: "draft" } })).json()
  ).data;
  await page.route(
    api,
    async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.data.items.unshift(first.items[0]);
      await route.fulfill({ response, json: body });
    },
    { times: 1 },
  );
  await more.press("Enter");
  await expect(rows(page)).toHaveCount(51);
  await expect(more).toHaveCount(0);
  await search.fill(" %_ ");
  await expect(csv).toBeDisabled();
  await expect(more).toBeVisible();
  await expect(rows(page)).toHaveCount(50);
  const filters = { ...query, state: "draft", text: "%_" };
  const requested = page.waitForRequest(api + ".csv");
  const saved = page.waitForEvent("download");
  await csv.press("Enter");
  expect((await requested).postDataJSON()).toEqual(filters);
  const download = await saved;
  expect(download.suggestedFilename()).toBe("invoices.csv");
  const file = await readFile(await download.path(), "utf8");
  expect(file.split("\r\n")).toHaveLength(53);
  expect(file).toBe(
    await (await page.request.post(api + ".csv", { headers, data: filters })).text(),
  );
  expect(page.url()).toBe(applied);
  for (const key of ["x-range-start", "x-range-end"]) {
    await page.route(
      api + ".csv",
      async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, headers: { ...response.headers(), [key]: "2025-01-01" } });
      },
      { times: 1 },
    );
    await csv.click();
    await expect(main.getByRole("alert")).toContainText("date range does not match");
    await button(page, "Start again").click();
    await expect(more).toBeVisible();
  }
  const settings = await page.context().newPage();
  await settings.goto("/app/settings?tab=preferences");
  await settings.getByLabel("Time zone").selectOption("Europe/Sofia");
  await expect(settings.getByRole("main").getByRole("status")).toHaveText("Time zone saved.");
  await settings.close();
  await csv.click();
  await expect(main.getByRole("alert")).toContainText("time zone or date range");
  const failed = page.waitForResponse(api);
  await more.click();
  expect((await failed).status()).toBe(400);
  await expect(main).toContainText("could not continue");
  await expect(rows(page)).toHaveCount(50);
  await button(page, "Start again").click();
  await expect(main).toContainText("Europe/Sofia");
  await expect(search).toHaveValue(" %_ ");
  await expect(main.locator("dl")).toContainText("51 invoices");
  await page.route(api, (r) => r.fulfill({ status: 503 }), { times: 1 });
  await more.press("Enter");
  await expect(main.getByRole("alert")).toContainText("Could not load more invoices");
  await expect(rows(page)).toHaveCount(50);
  const next = page.waitForRequest(api);
  await button(page, "Try again").press("Enter");
  expect((await next).postDataJSON()).toEqual({ ...filters, cursor: expect.any(String) });
  await expect(rows(page)).toHaveCount(51);
  const hrefs = await table(page)
    .locator("a")
    .evaluateAll((els) => els.map((el) => el.getAttribute("href")));
  expect(new Set(hrefs).size).toBe(51);
  await expect(rows(page).last()).toContainText("49 JPY");
  await page.goto(root + "/clients/" + client);
  await expect(link(page, "All invoices of this client")).toHaveAttribute(
    "href",
    path + "?clientId=" + client,
  );
  await page.goto(
    root + "/finances?month=2025-03&clientId=" + client + "&projectId=" + project + "&currency=EUR",
  );
  for (const [index, extra] of [{}, { sort: "due" }].entries()) {
    const href = await link(page, "All invoices").nth(index).getAttribute("href");
    const url = new URL(href!, BASE_URL);
    expect(url.pathname).toBe(path);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      projectId: project,
      clientId: client,
      currency: "EUR",
      ...extra,
    });
  }
  for (const bad of [
    "projectId=bad",
    "clientId=" + randomUUID(),
    "projectId=" + foreign.project,
    "clientId=" + foreign.client,
    "from=2025-01-01",
    "to=2025-01-01",
    "from=2025-02-29&to=2025-03-01",
    "from=2025-01-02&to=2025-01-01",
    "from=2024-01-01&to=2025-01-01",
    "text=ignored",
    "status=unknown",
    "currency=EUR&currency=JPY",
  ]) {
    await page.goto(path + "?" + bad);
    await expect(main).toContainText("Check the filters and dates");
    await expect(link(page, "All invoices")).toHaveAttribute("href", path);
    await expect(table(page)).toHaveCount(0);
  }
});

test("Only the latest search can show rows, totals or a download", async ({ page }) => {
  const { id, path, api } = await setup(page, E2E_USERS.invoiceSearch);
  const { client, project } = await seed(id, true);
  await withTestDatabase(async (db) => {
    await db.query(
      `UPDATE "Invoice" SET number=12,"finalizedAt"='2025-03-05' WHERE id=(SELECT id FROM "Invoice" WHERE "workspaceId"=$1 AND number IS NULL LIMIT 1)`,
      [id],
    );
  });
  await drafts(id, project, client, 1);
  const main = page.getByRole("main");
  const search = page.getByRole("searchbox");
  const csv = button(page, "Download CSV");
  for (const [status, numbers] of [
    ["paid", ["INV-2"]],
    ["unpaid", ["INV-3", "INV-12"]],
    ["partially_paid", ["INV-1"]],
    ["overdue", ["INV-1", "INV-12"]],
    ["draft", ["Draft", "Draft", "Draft"]],
  ] as const) {
    await page.goto(path + "?status=" + status);
    await expect(rows(page)).toHaveCount(numbers.length);
    const labels = await table(page)
      .locator("a")
      .evaluateAll((els) => els.map((el) => el.firstChild?.textContent));
    expect(labels.sort()).toEqual([...numbers].sort());
    await expect(main.locator("dl").first()).toContainText("280.00 EUR");
  }
  await page.goto(path);
  const requested: string[] = [];
  page.on("request", (r) => requested.push(r.url()));
  for (const value of ["x", "z".repeat(101)]) {
    await search.fill(value);
    await expect(main.getByRole("alert")).toContainText("2 to 100");
    await expect(table(page)).toHaveCount(0);
    await expect(csv).toBeDisabled();
  }
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let done!: () => void;
  const completed = new Promise<void>((resolve) => {
    done = resolve;
  });
  await page.route(
    api,
    async (route) => {
      const response = await route.fetch();
      await held;
      await route.fulfill({ response });
      done();
    },
    { times: 1 },
  );
  const first = page.waitForRequest(api);
  await search.fill("Valley");
  await first;
  await search.fill("12");
  await search.fill("INV-12");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("INV-12");
  release();
  await completed;
  await expect(rows(page)).toHaveCount(1);
  for (const [text, count] of [
    ["Port", 6],
    ["Valley", 6],
    ["12", 1],
    ["%_", 1],
    ["A%_", 0],
    ["", 7],
  ] as const) {
    const read = page.waitForResponse(api);
    await search.fill(text);
    await expect(csv).toBeDisabled();
    await expect(table(page)).toHaveCount(0);
    expect((await read).request().postDataJSON()).toEqual(text ? { text } : {});
    await expect(rows(page)).toHaveCount(count);
    await expect(csv).toBeEnabled();
  }
  expect(
    requested.every((url) => !url.includes("/invoices/search") || url === BASE_URL + api),
  ).toBe(true);
  await drafts(id, project, client, 1);
  await page.route(api, (r) => r.fulfill({ status: 503 }), { times: 1 });
  await search.fill("Stone");
  await expect(main.getByRole("alert")).toContainText("Could not load invoices");
  await expect(main.locator("dl")).toHaveCount(0);
  await expect(csv).toBeDisabled();
  await button(page, "Try again").click();
  await expect(rows(page)).toHaveCount(2);
  await expect(main.locator("dl").last()).toContainText("2 JPY");
  const allDates = page.waitForEvent("download");
  await csv.click();
  expect((await allDates).suggestedFilename()).toBe("invoices.csv");
  await page.route(
    api + ".csv",
    (r) => r.fulfill({ status: 400, json: { error: { code: "INVOICE_EXPORT_LIMIT" } } }),
    { times: 1 },
  );
  await csv.click();
  await expect(main.getByRole("alert")).toContainText("Select fewer invoices");
  await page.route(
    api + ".csv",
    (r) => r.fulfill({ status: 403, json: { error: { code: "FORBIDDEN" } } }),
    { times: 1 },
  );
  await page.route(path, (r) => r.fulfill({ body: "Access denied" }), { times: 1 });
  await csv.click();
  await expect(page.locator("body")).toHaveText("Access denied");
  await expect(page.locator("body")).not.toContainText("Stone");
});

test("Draft links identify each invoice and history hides the list after sign-out", async ({
  page,
}) => {
  const { id, path } = await setup(page, E2E_USERS.invoiceAccess);
  await seed(id, true);
  await page.goto(path + "?status=draft");
  const links = table(page).getByRole("link");
  await expect(links).toHaveCount(3);
  const hrefs = await links.evaluateAll((els) => els.map((el) => el.getAttribute("href")!));
  expect(new Set(hrefs).size).toBe(3);
  for (const [index, href] of hrefs.entries()) {
    await expect(links.nth(index)).toContainText(href.slice(-8));
    await links.nth(index).press("Enter");
    await expect(page).toHaveURL(href);
    await page.goBack();
  }
  await page.goto(path);
  await page.goto(path + "?status=paid");
  const other = await page.context().newPage();
  await goBackAndSignOut(page, {
    check: () => expect(rows(page)).toHaveCount(6),
    signOut: async () => {
      expect((await other.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(
        true,
      );
    },
  });
  await page.goForward();
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.locator("body")).not.toContainText("Valley");
  await signUp(other, E2E_USERS.invoiceNext);
  for (const navigate of [() => page.goBack(), () => page.goForward(), () => page.reload()]) {
    await navigate();
    await expect(table(page)).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("Valley");
  }
});

test("Applied filters identify the project through edits, search, download and Back", async ({
  page,
}) => {
  const { id, path, root, api } = await setup(page, E2E_USERS.invoiceFilters);
  const { project, archived: second, client } = await seed(id);
  await withTestDatabase(async (db) => {
    await db.query(
      `UPDATE "Project" SET name='Support',"clientId"=$1,"archivedAt"=null WHERE id IN ($2,$3)`,
      [client, project, second],
    );
    await db.query(
      `INSERT INTO "Invoice" (id,"workspaceId","projectId","clientId","projectName","clientName",currency,total,"createdAt")
      VALUES(gen_random_uuid(),$1,$2,$3,'Support','Vale','JPY',30000,'2025-03-10'),
            (gen_random_uuid(),$1,$4,$3,'Support','Vale','JPY',60000,'2025-03-10')`,
      [id, project, client, second],
    );
  });
  const main = page.getByRole("main");
  const field = (name: string) => main.getByRole("combobox", { name, exact: true });
  const csv = button(page, "Download CSV");
  const pending = main.getByText("Filter changes are not applied yet.", { exact: true });
  await page.goto(path);
  await expect(main.getByText("All invoices", { exact: true })).toBeVisible();
  await page.goto(path + "?sort=due");
  await expect(main.getByText("All invoices · Due date", { exact: true })).toBeVisible();
  for (const [query, label] of [
    ["clientId=" + client, "Client · Vale · " + client.slice(-8)],
    ["projectId=" + project, "Project · Support · " + project.slice(-8)],
    ["currency=JPY", "JPY"],
    ["status=overdue", "Overdue"],
    ["from=2025-03-01&to=2025-03-31", "2025-03-01 to 2025-03-31"],
  ]) {
    await page.goto(path + "?" + query);
    await expect(main.getByText(/^Applied filters/)).toHaveText(
      "Applied filters · " + label + " · Newest first",
    );
  }
  const filters = {
    projectId: project,
    clientId: client,
    currency: "JPY",
    sort: "due",
    from: "2025-03-01",
    to: "2025-03-31",
  };
  const applied = path + "?" + new URLSearchParams({ ...filters, status: "draft" });
  await page.goto(applied);
  const summary = main.getByText(/^Applied filters/);
  const expected =
    "Applied filters · Project · Support · " +
    project.slice(-8) +
    " · Client · Vale · " +
    client.slice(-8) +
    " · JPY · Draft · 2025-03-01 to 2025-03-31 · Due date";
  await expect(summary).toHaveText(expected);
  await expect(pending).toHaveCount(0);
  await field("Project").selectOption(second);
  await expect(pending).toBeVisible();
  await page.getByRole("searchbox").fill("Vale");
  await expect(rows(page)).toHaveCount(1);
  await expect(main.locator("dl")).toContainText("30000 JPY");
  await expect(summary).toHaveText(expected);
  await expect(pending).toBeVisible();
  const requested = page.waitForRequest(api + ".csv");
  const saved = page.waitForEvent("download");
  await csv.click();
  expect((await requested).postDataJSON()).toEqual({ ...filters, state: "draft", text: "Vale" });
  const file = await readFile(await (await saved).path(), "utf8");
  expect(file).toContain("30000");
  expect(file).not.toContain("60000");
  await expect(page).toHaveURL(applied);
  await expect(pending).toBeVisible();
  await field("Project").selectOption(project);
  await expect(pending).toHaveCount(0);
  for (const name of ["Client", "Currency", "Status", "Order"]) {
    const select = field(name);
    const original = await select.inputValue();
    await select.selectOption({ index: 0 });
    await expect(pending).toBeVisible();
    await select.selectOption(original);
    await expect(pending).toHaveCount(0);
  }
  for (const name of ["Start date", "End date"]) {
    const date = main.getByLabel(name);
    const original = await date.inputValue();
    await date.fill("");
    await expect(pending).toBeVisible();
    await date.fill(original);
    await expect(pending).toHaveCount(0);
  }
  await field("Project").selectOption(second);
  await page.goto(root + "/finances");
  // Simulate a browser that restores a choice without an input or change event.
  await page.addInitScript((value) => {
    window.addEventListener(
      "pageshow",
      () => {
        const project = document.querySelector<HTMLSelectElement>('select[name="projectId"]');
        if (project) project.value = value;
      },
      true,
    );
  }, second);
  await page.goBack();
  await expect(csv).toBeEnabled();
  await expect(field("Project")).toHaveValue(second);
  await expect(summary).toHaveText(expected);
  await expect(pending).toBeVisible();
  await button(page, "Apply").click();
  await expect(main.locator("dl")).toContainText("60000 JPY");
  await expect(summary).toContainText(second.slice(-8));
  await expect(pending).toHaveCount(0);
});

test("Changing search cancels a download and announces it until the next action", async ({
  page,
}) => {
  const { id, path, api } = await setup(page, E2E_USERS.invoiceCancel);
  const { project, client } = await seed(id);
  await drafts(id, project, client, 1);
  await page.goto(path);
  const csv = button(page, "Download CSV");
  const search = page.getByRole("searchbox");
  const notice = page.getByText("Download canceled. The search changed.", { exact: true });
  const files: string[] = [];
  page.on("download", (download) => files.push(download.suggestedFilename()));
  for (const next of ["change", "download"]) {
    await search.fill("Lake");
    await expect(rows(page)).toHaveCount(1);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    await page.route(
      api + ".csv",
      async (route) => {
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
        finish();
      },
      { times: 1 },
    );
    const started = page.waitForRequest(api + ".csv");
    await csv.click();
    await started;
    await search.fill("Port");
    release();
    await finished;
    await expect(rows(page)).toHaveCount(4);
    await expect(notice).toBeVisible();
    expect(files).toEqual([]);
    if (next === "change") await search.fill("Valley");
    else {
      const file = page.waitForEvent("download");
      await csv.click();
      expect(await readFile(await (await file).path(), "utf8")).toContain("Port");
    }
    await expect(notice).toHaveCount(0);
  }
  expect(files).toEqual(["invoices.csv"]);
});

test("Archived work requires restoration only for client assignment", async ({ page }) => {
  const { id, path, root } = await setup(page, E2E_USERS.invoiceArchived);
  const { project, archived, other } = await seed(id);
  await withTestDatabase(async (db) => {
    await db.query('UPDATE "Project" SET "clientId"=null WHERE id IN ($1,$2)', [project, archived]);
  });
  await page.goto(path);
  const details = page
    .getByRole("main")
    .locator("details")
    .filter({ hasText: "Prepare an invoice" });
  await details.locator("summary").click();
  await expect(details.getByRole("link", { name: /Assign a client first/ })).toHaveAttribute(
    "href",
    root + "/projects/" + project + "/settings#client",
  );
  const ready = details.getByRole("link", { name: /Archived/ });
  await expect(ready).toContainText("Restore the project and assign a client first");
  await ready.click();
  await expect(page).toHaveURL(root + "/projects/" + archived + "/settings#client");
  await expect(button(page, "Restore project")).toBeVisible();
  await withTestDatabase(async (db) => {
    await db.query('UPDATE "Project" SET "clientId"=$1 WHERE id=$2', [other, archived]);
  });
  await page.goto(path);
  await details.locator("summary").click();
  await expect(ready).not.toContainText("Restore");
  const list = root + "/projects/" + archived + "/invoices";
  await ready.click();
  await expect(page).toHaveURL(list + "/new");
  await page.getByRole("checkbox").check();
  await button(page, "Create draft").click();
  await expect(page).toHaveURL(new RegExp(list + "/[a-f0-9-]{36}$"));
  await expect(page.getByRole("main")).toContainText("81 JPY");
});
