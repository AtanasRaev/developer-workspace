import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import type {
  DevelopmentCostReport,
  FinanceHistory,
  UninvoicedWork,
  WorkspaceInvoices,
} from "@devws/contracts";
import { formatDuration } from "../../src/components/app/time-entries/duration";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import { setE2eTimeZone, withTestDatabase } from "./support/test-db";

const headers = { origin: BASE_URL };
const link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });
const march = "?month=2025-03";
const range = { from: "2025-03-01", to: "2025-03-31" };

async function checkTimesheetLink(page: Page, id: string) {
  const report = page.url();
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await link(page, "Timesheet export").click();
    await expect(page).toHaveURL(`/app/workspaces/${id}/time?view=week#timesheet-export`);
    const form = page.getByRole("region", { name: "Timesheet export" });
    const heading = form.getByRole("heading", { name: "Timesheet export" });
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect(heading).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(form.getByLabel("Start date (UTC)")).toBeFocused();
    await expect(form.getByLabel("Start date (UTC)")).toBeVisible();
    await expect(form.getByLabel("End date (UTC)")).toBeVisible();
    if (width === 1440) await page.goto(report);
  }
}

async function setup(page: Page, team = false) {
  const user = team ? E2E_USERS.financeTeam : E2E_USERS.finances;
  await signUp(page, user);
  await setE2eTimeZone(user.email, "Europe/Sofia");
  const personal = (await link(page, "Finances").getAttribute("href"))!;
  const id = team
    ? ((
        await (
          await page.request.post("/api/v1/workspaces", {
            headers,
            data: { name: "Studio", creationKey: randomUUID() },
          })
        ).json()
      ).data.id as string)
    : personal.split("/")[3]!;
  return { id, path: `/app/workspaces/${id}/finances`, api: `/api/v1/workspaces/${id}`, personal };
}

async function seed(id: string) {
  const client = randomUUID(),
    other = randomUUID(),
    project = randomUUID(),
    archived = randomUUID();
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "Client" (id,"workspaceId",name,"updatedAt") VALUES ($1,$3,'Vale',now()),($2,$3,'vale',now())`,
      [client, other, id],
    );
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId","creationKey",name,"clientId","updatedAt","archivedAt")
 VALUES ($1,$3,gen_random_uuid(),'Harbour',$4,now(),null),
 (gen_random_uuid(),$3,gen_random_uuid(),'HARBOUR',$5,now(),now()),
 ($2,$3,gen_random_uuid(),'harbour',$5,now(),now())`,
      [project, archived, id, client, other],
    );
    async function work(pid: string, date: string, code: string | null, mixed = false) {
      const entry = randomUUID();
      await db.query("BEGIN");
      await db.query(
        `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
  VALUES ($1,$2,$3,gen_random_uuid(),$4,$4::timestamptz+interval '2 hours',true,now())`,
        [entry, id, pid, date],
      );
      await db.query(
        `INSERT INTO "TimeEntryPriceSegment" ("workspaceId","entryId","startsAt","endsAt","rateAmount",currency,"rateRevision")
  SELECT $1,id,"startsAt"+n*interval '1 hour',"startsAt"+(n+1)*interval '1 hour',
  case when $3::"ProjectCurrency" is null then null when n=0 then 45.1234 else 36 end,case when n=0 then $3::"ProjectCurrency" else $4::"ProjectCurrency" end,case when $3::"ProjectCurrency" is null then null else 1 end
  FROM "TimeEntry",generate_series(0,1) n WHERE id=$2`,
        [id, entry, code, mixed ? "JPY" : code],
      );
      await db.query("COMMIT");
    }
    await work(project, "2025-03-02 12:00Z", "EUR");
    await work(project, "2025-03-09 12:00Z", null);
    await work(project, "2025-03-15 12:00Z", "EUR", true);
    await work(archived, "2025-03-30 00:00Z", "JPY");
    await work(project, "2025-03-31 20:00Z", "EUR");
    await work(project, "2025-10-26 00:00Z", "EUR");
    for (const n of [0, 1, 2, 3]) {
      const invoice = randomUUID();
      await db.query(
        `INSERT INTO "Invoice" (id,"workspaceId","projectId","clientId","projectName","clientName",currency,total,"createdAt","dueDate")
   VALUES ($1,$2,$3,$4,'Port','Valley','EUR',100,'2025-03-03',$5)`,
        [invoice, id, project, client, n === 3 ? null : "2025-03-22"],
      );
      await db.query(
        `INSERT INTO "InvoiceLine" ("workspaceId","sourceEntryId","invoiceId","sourceRevision","startsAt","endsAt","durationSeconds",amount,"rateBreakdown")
    VALUES ($1,gen_random_uuid(),$2,0,'2025-03-03','2025-03-03 01:00Z',3600,100,'[{"hourlyRate":"100.0000","billableSeconds":3600,"amount":"100.00"}]')`,
        [id, invoice],
      );
      if (!n) continue;
      await db.query(
        `UPDATE "Invoice" SET number=$2,"finalizedAt"='2025-03-04'::timestamptz+$2::bigint*interval '1 day' WHERE id=$1`,
        [invoice, n],
      );
      await db.query(
        `INSERT INTO "InvoicePayment" ("workspaceId","invoiceId","requestId",amount,"paymentDate")
    VALUES ($1,$2,gen_random_uuid(),$3,'2025-03-12')`,
        [id, invoice, n === 1 ? 20 : 100],
      );
      if (n === 3) {
        await db.query(
          `INSERT INTO "InvoicePaymentReversal" ("workspaceId","invoiceId","paymentId")
    SELECT "workspaceId","invoiceId",id FROM "InvoicePayment" WHERE "invoiceId"=$1`,
          [invoice],
        );
        await db.query(
          `UPDATE "InvoicePaymentReversal" SET "recordedAt"='2025-04-04' WHERE "invoiceId"=$1`,
          [invoice],
        );
      }
    }
  });
  return { client, project, other, archived };
}

test("Personal overview agrees with the four finance reads", async ({ page }, info) => {
  const { id, path, api } = await setup(page);
  await link(page, "Finances").press("Enter");
  await expect(page.getByText(/No financial activity/)).toBeVisible();
  const fixture = await seed(id);
  await expectPageCsp(page, await page.goto(path + march));
  await expect(page.locator("main dl")).toContainText("300.00 EUR");
  await expect(page.locator("main h2")).toHaveText([
    "Earnings · EUR by day",
    "Earnings · JPY by day",
    "Billable work without a rate",
    "Invoice preparation · In this period",
    "By project · In this period",
    "Latest invoices · In this period",
    "Outstanding invoices · All time",
  ]);
  const period = page.getByRole("navigation", { name: "Period", exact: true });
  const filters = page.locator("main form").filter({ has: page.getByRole("combobox") });
  await expect(period.getByRole("link")).toHaveCount(4);
  await expect(period.locator("strong")).toHaveText("2025-03-01 – 2025-03-31");
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const rows = await period.locator("a, strong").evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return Math.round(r.y + r.height / 2);
      }),
    );
    expect(new Set(rows).size).toBeLessThanOrEqual(width === 360 ? 2 : 1);
    const positions = await filters.locator("select, button, a").evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.bottom };
      }),
    );
    expect(positions).toHaveLength(5);
    expect(new Set(positions.map((p) => (width === 360 ? p.x : p.y))).size).toBe(
      width === 360 ? 2 : 1,
    );
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expectNoHorizontalScroll(page);
      const ticks = page
        .locator("section div[aria-hidden=true]:has(> svg[viewBox])+div > div")
        .first();
      await expect(ticks).toBeVisible();
      expect(
        await ticks.evaluate((el) => {
          const boxes = Array.from(el.children, (c) => c.getBoundingClientRect()).filter(
            (b) => b.width,
          );
          return (
            boxes.length >= 2 &&
            boxes.slice(1).every((b, i) => boxes[i]!.right < b.left || boxes[i]!.bottom < b.top)
          );
        }),
      ).toBe(true);
      expect(await scanAccessibility(page)).toEqual([]);
      await page.screenshot({
        path: info.outputPath(`overview-${width}-${colorScheme}.png`),
        fullPage: true,
      });
    }
  }
  const main = page.getByRole("main");
  const section = (name: string) =>
    main.locator("section").filter({ has: page.getByRole("heading", { name }) });
  async function read(url: string) {
    const res = await page.request.get(api + url);
    expect(res.status()).toBe(200);
    return (await res.json()).data;
  }
  const history: FinanceHistory = await read(
    "/finance-history?from=" + range.from + "&to=" + range.to + "&interval=day",
  );
  const dates = "?start=" + range.from + "&end=" + range.to;
  const work: UninvoicedWork = await read("/uninvoiced-work" + dates);
  const report: DevelopmentCostReport = await read(
    "/development-cost-report" + dates + "&dates=local",
  );
  const invoices: WorkspaceInvoices = (
    await (
      await page.request.post(api + "/invoices/search", { headers, data: { ...range, limit: 5 } })
    ).json()
  ).data;
  const card = (title: string) =>
    main.locator("dl > div").filter({ has: page.locator("dt").filter({ hasText: title }) });
  expect(history.series.map((s) => s.currency)).toEqual(["EUR", "JPY"]);
  for (const s of history.series) {
    const code = s.currency;
    const earnings = section("Earnings · " + code);
    await expect(
      earnings.getByText("Top · " + (code === "EUR" ? "220.00 EUR" : "81 JPY"), { exact: true }),
    ).toBeVisible();
    await expect(earnings.getByText("Baseline · 0 " + code, { exact: true })).toBeVisible();
    await expect(earnings.getByText(/^Bottom ·/)).toHaveCount(0);
    for (const [title, amount] of [
      ["Estimated earnings", s.totals.estimated],
      ["Finalized invoices", s.totals.invoiced],
      ["Payments received", s.totals.received],
    ] as const) {
      await expect(card(title)).toContainText(amount + " " + code);
      await expect(card(title)).toContainText("In this period");
    }
    await main.getByText("Show figures in a table · " + code).press("Enter");
    const table = main.getByRole("table", { name: "Earnings · " + code + " by day" });
    await expect(table.locator("tbody th")).toHaveText(history.periods.map((p) => p.from));
    await expect(table.locator("tbody td")).toHaveText(
      s.periods.flatMap((p) => [p.estimated, p.invoiced, p.received]),
    );
  }
  await expect(card("Outstanding")).toContainText("JPY · No amount reported");
  for (const b of invoices.allTimeTotals!) {
    for (const [key, title] of [
      ["drafts", "Draft invoices"],
      ["outstanding", "Outstanding"],
      ["overdue", "Overdue"],
    ] as const) {
      await expect(card(title)).toContainText("All time");
      await expect(card(title)).toContainText(b[key].amount + " " + b.currency);
      await expect(card(title)).toContainText(b[key].count + " invoice");
    }
  }
  const latest = section("Latest invoices");
  await expect(latest.getByRole("link")).toHaveText(["INV-3", "INV-2", "INV-1", "Draft"]);
  await expect(section("Outstanding invoices").getByRole("link")).toHaveText(["INV-1", "INV-3"]);
  for (const i of invoices.items) {
    const row = latest
      .locator(":scope > div")
      .filter({ has: page.locator(`a[href$="/invoices/${i.id}"]`) });
    for (const value of [
      i.clientName,
      i.projectName,
      i.dueDate ?? "No due date",
      "Total · " + i.total + " " + i.currency,
      "Open · " + (i.payments ? i.payments.outstanding + " " + i.currency : "Not finalized"),
    ]) {
      await expect(row).toContainText(value);
    }
    await expect(row).toContainText(
      i.payments
        ? { unpaid: "Unpaid", paid: "Paid", partially_paid: "Partially paid" }[i.payments.status]
        : "Draft",
    );
    expect((await row.innerText()).includes("Overdue")).toBe(i.payments?.overdue ?? false);
  }
  const label = (id: string) =>
    id === fixture.project ? "Harbour" : "harbour · Archived · " + id.slice(-8);
  const time = (seconds: number) => formatDuration(seconds) || "0 s";
  for (const p of work.projects) {
    await expect(main.locator(`option[value="${p.projectId}"]`)).toHaveText(label(p.projectId));
    const part = section("Invoice preparation");
    for (const c of p.currencies) {
      const row = part
        .locator(":scope > div")
        .filter({ has: page.getByText(label(p.projectId), { exact: true }) })
        .filter({ hasText: c.currency });
      await expect(row.locator(":scope > span")).toHaveText([
        "Ready to invoice · " + time(c.ready.seconds) + c.ready.amount + " " + c.currency,
        "In drafts · " + time(c.draft.seconds) + c.draft.amount + " " + c.currency,
      ]);
    }
    if (p.blocked.mixedCurrency.seconds) {
      await expect(part).toContainText(
        "Mixed currencies · " + time(p.blocked.mixedCurrency.seconds),
      );
      await expect(part).toContainText(
        "Missing or incomplete rate · " + time(p.blocked.noRate.seconds),
      );
    }
  }
  for (const p of report.projects) {
    if (p.unratedBillableSeconds) {
      await expect(section("Billable work without a rate")).toContainText(
        time(p.unratedBillableSeconds),
      );
      await expect(link(page, "Project rates")).toHaveAttribute(
        "href",
        path.replace(/finances$/, "projects/" + p.projectId + "#current-hourly-rate"),
      );
    }
    for (const c of p.currencies) {
      const row = section("By project")
        .locator(":scope > div")
        .filter({ has: page.getByText(label(p.projectId), { exact: true }) })
        .filter({ hasText: c.currency });
      await expect(row.locator("bdi")).toHaveText(label(p.projectId));
      await expect(row).toContainText("Priced billable time · " + time(c.pricedBillableSeconds));
      await expect(row).toContainText(c.billableAmount + " " + c.currency);
    }
  }
  await expect(section("By project").locator("bdi")).toHaveText([
    label(fixture.project),
    label(fixture.archived),
    label(fixture.project),
  ]);
  await page.setViewportSize({ width: 360, height: 800 });
  await expectNoHorizontalScroll(page);
  expect(await scanAccessibility(page)).toEqual([]);
  await link(page, "Next month").press("Enter");
  await expect(card("Payments received")).toContainText("-100.00 EUR");
  await expect(card("Estimated earnings")).toContainText("36.00 EUR");
  await expect(card("Outstanding")).toContainText("180.00 EUR");
  const april = section("Earnings · EUR");
  await expect(april.getByText(/^(Top|Baseline|Bottom) ·/)).toHaveText([
    "Top · 36.00 EUR",
    "Baseline · 0 EUR",
    "Bottom · -100.00 EUR",
  ]);
  await page.screenshot({ path: info.outputPath("overview-negative.png"), fullPage: true });
  const chart = april.locator("svg[viewBox]");
  const bar = chart.locator("rect").nth(11);
  expect(Number(await bar.getAttribute("height"))).toBeGreaterThan(0);
  expect(await chart.locator("path").last().getAttribute("d")).toContain(
    "M0 " + (await bar.getAttribute("y")) + "h",
  );
  await link(page, "Previous month").click();
  const choose = main.getByText("Choose dates", { exact: true });
  await expect(page.getByLabel("Start date")).toBeHidden();
  await choose.press("Enter");
  await expect(page.getByLabel("Month", { exact: true })).toHaveValue("2025-03");
  for (const [day, amount] of [
    ["2025-03-30", "81 JPY"],
    ["2025-10-26", "81.12 EUR"],
  ] as const) {
    await page.getByLabel("Start date").fill(day);
    await page.getByLabel("End date").fill(day);
    await page.getByRole("button", { name: "Show range" }).press("Enter");
    await expect(card("Estimated earnings")).toContainText(amount);
    await expect(page.getByLabel("Start date")).toBeVisible();
  }
  await page.getByLabel("Month", { exact: true }).fill("2025-02");
  await page.getByRole("button", { name: "Show month" }).press("Enter");
  await expect(page.getByLabel("End date")).toBeHidden();
  await choose.press("Enter");
  await expect(page.getByLabel("End date")).toHaveValue("2025-02-28");
  await expect(card("Estimated earnings")).toContainText("No amount reported");
  await expect(card("Outstanding")).toContainText("180.00 EUR");
  for (const [end, unit] of [
    ["2025-04-30", "week"],
    ["2025-10-26", "month"],
  ] as const) {
    await page.goto(path + "?from=2025-03-01&to=" + end);
    await expect(section("Earnings · EUR by " + unit)).toBeVisible();
  }
  await setE2eTimeZone(E2E_USERS.finances.email, "Invalid/Zone");
  await page.reload();
  await expect(main).toContainText("unknown account time zone, using UTC");
});

test("Team Owner filters, document history, limits and sign-out", async ({ page }) => {
  const { id, path, personal } = await setup(page, true);
  const { client, project, other, archived } = await seed(id);
  const main = page.getByRole("main");
  const field = (name: string) => main.getByRole("combobox", { name, exact: true });
  const open = async (url: string) => {
    expect((await page.goto(url))?.ok()).toBe(true);
  };
  const period = path + march;
  await page.route("**/*.js*", (route) => route.abort());
  await open(period);
  await field("Project").selectOption(archived);
  await field("Client").selectOption(other);
  await field("Currency").selectOption("JPY");
  await page.unrouteAll();
  const doc = page.waitForRequest((r) => r.isNavigationRequest() && r.url().includes("projectId="));
  await main.getByRole("button", { name: "Apply", exact: true }).press("Enter");
  expect(new URL((await doc).url()).searchParams.toString()).toBe(
    "month=2025-03&projectId=" + archived + "&clientId=" + other + "&currency=JPY",
  );
  const label = "harbour · Archived · " + archived.slice(-8);
  await expect(main.locator("p bdi")).toHaveText([label, "vale · " + other.slice(-8)]);
  await expect(main.locator("dl")).toContainText("81 JPY");
  await expect(
    main.locator("dl,section").filter({ hasText: /EUR|Mixed currencies|Valley/ }),
  ).toHaveCount(0);
  await link(page, "Refresh").click();
  await expect(field("Project")).toHaveValue(archived);
  await link(page, "Clear filters").click();
  await expect(page).toHaveURL(period);
  await field("Project").selectOption(project);
  await field("Client").selectOption(client);
  await field("Currency").selectOption("EUR");
  await main.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(main).toContainText("Valley");
  await expect(main.locator("dl,section").filter({ hasText: /JPY/ })).toHaveCount(0);
  await page.goBack();
  for (const name of ["Project", "Client", "Currency"]) await expect(field(name)).toHaveValue("");
  await page.goForward();
  await page.reload();
  await expect(field("Project")).toHaveValue(project);
  await expect(field("Currency")).toHaveValue("EUR");
  await expect(field("Client")).toHaveValue(client);
  for (const filter of ["projectId=" + archived, "clientId=" + other, "currency=JPY"]) {
    await open(period + "&" + filter);
    await expect(main.locator("dl")).toContainText(
      filter === "currency=JPY" ? "117 JPY" : "81 JPY",
    );
    await expect(main.locator("dl,section").filter({ hasText: /EUR|Valley/ })).toHaveCount(0);
    if (filter === "currency=JPY") {
      await expect(main).toContainText("Excluded from ready work · All currencies");
      await expect(main).toContainText("Mixed currencies");
      await expect(main).toContainText("without a rate");
    } else await expect(main).not.toContainText("Mixed currencies");
  }
  await open(period + "&projectId=" + project + "&clientId=" + other);
  await expect(main).toContainText("No financial activity");
  await open(period + "&projectId=&clientId=&currency=");
  await expect(main.locator("dl")).toContainText("300.00 EUR");
  await expect(main.locator("time")).toHaveCount(1);
  await expect(main).toContainText("Europe/Sofia");
  await link(page, "Today").click();
  await expect(page).toHaveURL(path + "?period=today");
  await link(page, "This month").click();
  expect(new URL(page.url()).search).toBe("");
  for (const tab of ["Reports", "Clients", "Overview"]) {
    const destination = main.getByRole("link", { name: tab, exact: true });
    const response = page.waitForResponse((r) => r.request().isNavigationRequest());
    await destination.click();
    expect((await response).ok()).toBe(true);
    await expect(destination).toHaveAttribute("aria-current", "page");
    await expect(link(page, "Finances")).toHaveAttribute(
      "aria-current",
      tab === "Overview" ? "page" : "location",
    );
    await expect(page.getByRole("banner").getByText("Finances", { exact: true })).toBeVisible();
    await expect(main.getByRole("heading", { level: 1 })).toHaveText("Finances");
  }
  await test.step("a zero-width space cannot hide which client the filter selects", async () => {
    const second = "Va\u200ble";
    await withTestDatabase(async (db) => {
      await db.query(`UPDATE "Client" SET name=$1 WHERE id=$2`, [second, other]);
    });
    await open(period);
    for (const [value, name, amount] of [
      [client, "Vale", "171.37 EUR"],
      [other, second, "81 JPY"],
    ] as const) {
      const expected = name + " · " + value.slice(-8);
      expect(await field("Client").locator(`option[value="${value}"]`).textContent()).toBe(
        expected,
      );
      await field("Client").selectOption(value);
      await main.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(main.locator("dl")).toContainText(amount);
      expect(
        await main
          .locator("p")
          .filter({ hasText: "Work uses the current project client." })
          .locator("bdi")
          .textContent(),
      ).toBe(expected);
    }
  });
  for (const invalid of [
    "projectId=bad",
    "clientId=" + randomUUID(),
    "currency=ZZZ",
    "month=2025-02-31",
    "from=2025-03-01&to=2025-02-01",
    "from=2024-01-01&to=2025-01-01",
    "clientId=" + client,
    "projectId=" + project,
  ]) {
    await open(
      (invalid.endsWith(client) || invalid.endsWith(project) ? personal : path) + "?" + invalid,
    );
    await expect(main).toContainText("Check the filters and dates");
    await expect(main.locator("dl,section,select")).toHaveCount(0);
    await expect(link(page, "Back to this month")).toBeVisible();
  }
  await withTestDatabase(async (db) => {
    await db.query(`UPDATE "Project" SET name=repeat('P',200) WHERE id=$1`, [project]);
    await db.query(`UPDATE "Client" SET name=repeat('C',200) WHERE id=$1`, [client]);
    await db.query(
      `UPDATE "TimeEntryPriceSegment" SET "rateAmount"=999999999999999.9999 WHERE "workspaceId"=$1 AND currency='EUR'`,
      [id],
    );
  });
  await page.setViewportSize({ width: 360, height: 800 });
  await open(period + "&projectId=" + project + "&clientId=" + client);
  await expect(main).toContainText("P".repeat(200));
  await expect(main).toContainText("C".repeat(200));
  await expect(main.locator("dl")).toContainText("4000000000000000.00 EUR");
  const scale = main.getByText(/^(Top|Baseline) · .* EUR$/);
  await expect(scale).toHaveText(["Top · 2000000000000000.00 EUR", "Baseline · 0 EUR"]);
  const boxes = await scale.evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().toJSON()),
  );
  const svg = await main.locator("svg[viewBox]").first().boundingBox();
  expect(boxes[0]!.right < boxes[1]!.left || boxes[0]!.bottom < boxes[1]!.top).toBe(true);
  expect(Math.max(...boxes.map((b) => b.bottom))).toBeLessThan(svg!.y);
  await expectNoHorizontalScroll(page);
  await withTestDatabase(async (db) => {
    await db.query(
      `WITH p AS (INSERT INTO "Project" (id,"workspaceId","creationKey",name,"updatedAt")
 SELECT gen_random_uuid(),$1,gen_random_uuid(),'Test '||n,now() FROM generate_series(1,501) n RETURNING id),
 t AS (INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
 SELECT gen_random_uuid(),$1,id,gen_random_uuid(),'2025-03-01 09:00Z','2025-03-01 10:00Z',true,now() FROM p RETURNING *)
 INSERT INTO "TimeEntryPriceSegment" ("workspaceId","entryId","startsAt","endsAt")
 SELECT $1,id,"startsAt","endsAt" FROM t`,
      [id],
    );
  });
  await open(period);
  await expect(main).toContainText(
    "Time without a rate is unavailable. More than 500 projects. Select a shorter range.",
  );
  await expect(main).toContainText("Ready work and drafts are unavailable");
  await expect(main.locator("dl")).toContainText("300.00 EUR");
  const reports = path.replace("/finances", "/development-cost-report");
  await open(reports + march);
  await expect(main).toContainText(
    "More than 500 projects match these dates. Select a shorter range.",
  );
  await expect(main.getByRole("table")).toHaveCount(0);
  await expect(main.getByText("Download CSV", { exact: true })).toHaveCount(0);
  await open(reports + "?start=2025-03-02&end=2025-03-31");
  await expect(main).toContainText("4000000000000000.00 EUR");
  await expect(main).toContainText("P".repeat(200));
  await expectNoHorizontalScroll(page);
  await checkTimesheetLink(page, id);
  await open(period);
  await open(period + "&projectId=" + project);
  await expect(main).toContainText("Ready to invoice");
  await expect(main).toContainText("More than 500 projects");
  const restored = page.waitForResponse("/api/v1/me");
  await page.goBack();
  expect((await restored).ok()).toBe(true);
  await expect(main.locator("dl")).toContainText("300.00 EUR");
  expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
  await page.goForward();
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.locator("body")).not.toContainText("300.00 EUR");
  await page.goBack();
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.locator("body")).not.toContainText("EUR");
});

test("Reports reconciles each project row with local dates and the downloaded CSV", async ({
  page,
}, info) => {
  test.setTimeout(100_000);
  const user = E2E_USERS.reports;
  await signUp(page, user);
  await setE2eTimeZone(user.email, "Europe/Sofia");
  const path = (await link(page, "Development cost report").getAttribute("href"))!;
  const id = path.split("/")[3]!;
  const api = path.replace("/app", "/api/v1");
  const main = page.getByRole("main");
  const table = main.getByRole("table", { name: "Projects" });
  const download = main.getByRole("button", { name: "Download CSV", exact: true });
  const period = main.getByRole("navigation", { name: "Period", exact: true });
  await link(page, "Development cost report").press("Enter");
  await expect(main).toContainText("No saved time or finalized invoices match these dates.");
  const now = new Date((await main.locator("time").getAttribute("datetime"))!);
  const today = now.toLocaleDateString("sv-SE", { timeZone: "Europe/Sofia" });
  const month = today.slice(0, 7);
  const last = new Date(month + "-01T00:00Z");
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  await expect(period.locator("strong")).toHaveText(
    month + "-01 – " + last.toISOString().slice(0, 10),
  );
  await link(page, "Today").press("Enter");
  await expect(page).toHaveURL(path + "?period=today");
  await expect(period.locator("strong")).toHaveText(today + " – " + today);
  await link(page, "This month").click();
  expect(new URL(page.url()).search).toBe("");

  const { project, archived } = await seed(id);
  await withTestDatabase(async (db) => {
    await db.query(
      `UPDATE "Project" SET name='Harbour',"budgetAmount"=100,"budgetCurrency"='EUR' WHERE id in ($1,$2)`,
      [project, archived],
    );
    await db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
      VALUES (gen_random_uuid(),$1,$2,gen_random_uuid(),'2025-03-10 09:00Z','2025-03-10 10:00Z',false,now()),
      (gen_random_uuid(),$1,$2,gen_random_uuid(),'2025-04-01 03:00Z','2025-04-01 05:00Z',false,now())`,
      [id, project],
    );
    await db.query(
      `WITH p AS (INSERT INTO "Project" (id,"workspaceId","creationKey",name,"updatedAt")
      SELECT gen_random_uuid(),$1,gen_random_uuid(),name,now() FROM (VALUES ('Atlas'),('North')) names(name) RETURNING id)
      INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
      SELECT gen_random_uuid(),$1,id,gen_random_uuid(),'2025-03-20 09:00Z','2025-03-20 11:00Z',false,now() FROM p`,
      [id],
    );
  });
  const zero = await page.request.patch(`/api/v1/workspaces/${id}/projects/${project}`, {
    headers,
    data: { revision: 0, budget: { amount: "0.00", currency: "EUR" } },
  });
  expect(zero.status()).toBe(400);
  const dates = "?start=2025-03-01&end=2025-03-31";
  const query = dates + "&dates=local";
  await expectPageCsp(page, await page.goto(path + dates));
  await expect(main.getByRole("combobox")).toHaveCount(0);
  await expect(main.getByText(/Europe\/Sofia/)).toHaveCount(1);
  await expect(main).toContainText("only invoices finalized in this period");
  await expect(main).toContainText("payments by payment date and open amounts for all time");
  await expect(main).toContainText("Timesheet export uses UTC dates.");
  await expect(link(page, "Overview filters")).toHaveAttribute(
    "href",
    `/app/workspaces/${id}/finances?from=2025-03-01&to=2025-03-31`,
  );
  await expect(link(page, "Project rates")).toHaveAttribute(
    "href",
    `/app/workspaces/${id}/projects/${project}#current-hourly-rate`,
  );
  await expect(download).toHaveAttribute("type", "button");
  await expect(download).toBeEnabled();
  expect(await page.content()).not.toContain("development-cost-report.csv");
  await expect(main).toContainText("Billable amounts exclude time without a rate.");
  const rows = table.locator("tbody tr");
  async function checkCsv() {
    const request = page.waitForRequest(api + ".csv" + query);
    const file = page.waitForEvent("download");
    await download.press("Enter");
    expect((await request).method()).toBe("GET");
    const csv = await file;
    expect(csv.suggestedFilename()).toBe(
      "development-cost-report-2025-03-01-to-2025-03-31-local.csv",
    );
    const lines = (await readFile(await csv.path(), "utf8")).trimEnd().split("\r\n").slice(1);
    const report: DevelopmentCostReport = (await (await page.request.get(api + query)).json()).data;
    await expect(rows).toHaveCount(5);
    await expect(rows).toHaveCount(lines.length);
    const expected = [...report.projects].sort(
      (a, b) => b.trackedSeconds - a.trackedSeconds || a.projectName.localeCompare(b.projectName),
    );
    expect(expected.map((p) => p.projectName)).toEqual(["Harbour", "Atlas", "Harbour", "North"]);
    const duration = (seconds: number) => formatDuration(seconds) || "0 s";
    let index = 0;
    for (const p of expected) {
      const currencies = p.currencies.length ? p.currencies : [null];
      for (const [i, c] of currencies.entries()) {
        const row = rows.nth(index++);
        const head = row.getByRole("rowheader");
        await expect(head.getByRole("link", { name: p.projectLabel, exact: true })).toHaveAttribute(
          "href",
          `/app/workspaces/${id}/projects/${p.projectId}`,
        );
        await expect(head.locator("p").first()).toHaveText(
          (c?.currency ?? "No currency") + (p.archived ? " · Archived" : ""),
        );
        const cells = row.locator("td > span:last-child");
        const amounts = [c?.billableAmount, c?.finalizedInvoiceTotal, c?.netPaid, c?.outstanding];
        const budget = c?.budget;
        await expect(cells).toHaveText([
          i ? "See first row" : duration(p.trackedSeconds),
          c ? duration(c.pricedBillableSeconds) : "No priced time",
          i
            ? "See first row"
            : duration(p.unratedBillableSeconds) +
              (p.unratedBillableSeconds ? "Project rates" : ""),
          ...amounts.map((n) => (c ? n + " " + c.currency : "No amount")),
          budget
            ? budget.usagePercent + "% of " + budget.amount + " " + c!.currency
            : "Unavailable",
        ]);
        const fields = [
          `"${p.projectName}"`,
          `"${p.projectId}"`,
          `"${c?.currency ?? ""}"`,
          i ? "" : p.trackedSeconds,
          c?.pricedBillableSeconds ?? 0,
          i ? "" : p.unratedBillableSeconds,
          ...amounts,
          budget?.amount,
          budget?.usagePercent,
        ];
        expect(lines).toContain(fields.join(","));
      }
    }
  }
  await checkCsv();
  await expect(rows.first()).toContainText("171.37% of 100.00 EUR");
  await expect(rows.first()).toContainText("Not billable · 1 h");
  await expect(table.locator("svg[viewBox] rect[height='1']").first()).toBeAttached();
  const bars = table.locator("svg:has(rect[height='1'])");
  await expect(bars).toHaveCount(4);
  expect(
    await bars
      .first()
      .locator("rect")
      .evaluateAll((els) => els.map((el) => [el.getAttribute("x"), el.getAttribute("width")])),
  ).toEqual([
    [null, "18000"],
    ["18000", "7200"],
    ["25200", "3600"],
  ]);
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(table.getByRole("columnheader")).toHaveText([
      "Project and currency",
      "Total tracked time",
      "Billable with a rate",
      "Billable without a rate",
      "Billable amount",
      "Finalized invoices",
      "Paid",
      "Open",
      "Budget used",
    ]);
    await expect(rows.first().getByRole("cell")).toHaveCount(8);
    await expect(rows.first()).toHaveCSS("display", width === 360 ? "grid" : "table-row");
    if (width === 360) await expect(rows.first().getByText("Billable with a rate")).toBeVisible();
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expectNoHorizontalScroll(page);
      expect(await scanAccessibility(page)).toEqual([]);
      await page.screenshot({
        path: info.outputPath(`reports-${width}-${colorScheme}.png`),
        fullPage: true,
      });
    }
  }
  for (const failure of [
    { status: 400, headers: { "content-disposition": 'attachment; filename="error.csv"' } },
    { status: 200, contentType: "application/json" },
  ] as const) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/development-cost-report.csv?*", async (route) => {
      await held;
      await route.fulfill({ ...failure, body: "{}" });
    });
    try {
      await download.click();
      await expect(download).toHaveAttribute("aria-disabled", "true");
      await expect(download).toBeFocused();
      expect(await download.evaluate((el) => el.matches("button:enabled"))).toBe(true);
      await expect(main.getByRole("alert")).toHaveCount(0);
    } finally {
      release();
    }
    await expect(main.getByRole("alert")).toHaveText(
      "The download failed. Refresh the report and try again.",
    );
    await expect(page).toHaveURL(path + dates);
    await expect(table).toBeVisible();
    await page.unrouteAll();
  }
  await link(page, "Next month").click();
  await expect(period.locator("strong")).toHaveText("2025-04-01 – 2025-04-30");
  await link(page, "Previous month").click();
  await expect(page).toHaveURL(path + march);
  const settings = await page.context().newPage();
  await settings.goto("/app/settings?tab=preferences");
  await settings.getByLabel("Time zone").selectOption("America/New_York");
  await expect(settings.getByRole("main").getByRole("status")).toHaveText("Time zone saved.");
  await settings.close();
  const saved: string[] = [];
  page.on("download", (file) => saved.push(file.suggestedFilename()));
  async function expectStaleReport() {
    await download.click();
    await expect(main.getByRole("alert")).toContainText(
      "Your account time zone changed since this page loaded.",
    );
    const reload = link(page, "Reload report");
    await expect(reload).toHaveAttribute("href", path + dates);
    await reload.click();
    await expect(page).toHaveURL(path + dates);
    await expect(main.getByRole("alert")).toHaveCount(0);
    expect(saved).toEqual([]);
  }
  await expect(main).toContainText("Europe/Sofia");
  await expect(rows.first()).toContainText("171.37 EUR");
  await expectStaleReport();
  await expect(main).toContainText("America/New_York");
  await expect(rows.first()).toContainText("207.37 EUR");
  for (const header of ["x-range-start", "x-range-end"]) {
    await page.route(
      "**/development-cost-report.csv?*",
      async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          response,
          headers: { ...response.headers(), [header]: "2025-03-15" },
        });
      },
      { times: 1 },
    );
    await expectStaleReport();
  }
  await checkCsv();
  expect(saved).toHaveLength(1);
  await checkTimesheetLink(page, id);
  await page.route("**/*.js*", (route) => route.abort());
  await page.goto(path + dates);
  await expect(main).toContainText("America/New_York");
  await expect(main.getByText("Download CSV", { exact: true })).toBeVisible();
  await expect(download).toHaveAttribute("disabled", "");
  expect(await page.content()).not.toContain("development-cost-report.csv");
  await expect(rows.first()).toContainText("10 h");
  await expect(link(page, "Refresh")).toHaveAttribute("href", path + dates);
  await expect(rows.first()).toContainText("Not billable · 2 h");
  const end = main.getByLabel("End date");
  await end.fill("2025-04-05");
  await page.unrouteAll();
  await main.getByRole("button", { name: "Show report" }).press("Enter");
  await expect(page).toHaveURL(path + "?start=2025-03-01&end=2025-04-05");
  await expect(rows.first()).toContainText("120.00 EUR");
  await expect(rows.first()).toContainText("180.00 EUR");
  await page.goBack();
  await expect(end).toHaveValue("2025-03-31");
  await expect(rows.first()).toContainText("220.00 EUR");
  await page.goForward();
  await page.reload();
  await expect(end).toHaveValue("2025-04-05");
  await setE2eTimeZone(user.email, "Unknown/Zone");
  await page.reload();
  await expect(main).toContainText("unknown account time zone, using UTC");
  for (const bad of [
    "start=2025-03-01",
    "start=2025-02-29&end=2025-03-01",
    "start=2025-03-01&end=2025-02-28",
    "start=2024-01-01&end=2025-01-01",
  ]) {
    await page.goto(path + "?" + bad);
    await expect(main).toContainText("Check both dates");
    await expect(table).toHaveCount(0);
    await expect(download).toHaveCount(0);
    await expect(link(page, "Back to this month")).toHaveAttribute("href", path);
  }
  await page.goto(path + march);
  await link(page, "Refresh").click();
  await page.goto(path + dates);
  await page.goBack();
  await expect(table).toBeVisible();
  expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
  for (const navigate of [() => page.goForward(), () => page.goBack(), () => page.reload()]) {
    await navigate();
    await expect(page).toHaveURL(/\/sign-in/);
    await expect(page.locator("body")).not.toContainText("EUR");
  }
});
