import { checkUnconfirmedSignOut } from "./support/unsaved-sign-out";
import type { RecordInvoicePaymentInput } from "@devws/contracts";
import { goBackAndSignOut } from "./support/go-back-and-sign-out";
import { randomUUID } from "node:crypto";
import type { Page, Route } from "@playwright/test";
import { extractText } from "unpdf";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { setE2eTimeZone, withTestDatabase } from "./support/test-db";
import { scanAccessibility } from "./support/scan-accessibility";
import { seed } from "./support/finance";

const headers = { origin: BASE_URL };
const zone = "Pacific/Kiritimati";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const line = (page: Page) => page.getByLabel("Line 1 text", { exact: true });
async function press(page: Page, name: string) {
  const target = button(page, name);
  await expect(target).toBeEnabled();
  await target.press("Enter");
}
const markup = "<b>Layout</b> · مراجعة";
async function setup(page: Page, user: { email: string; name: string }, team = false) {
  await signUp(page, user);
  await setE2eTimeZone(user.email, zone);
  const personal = (await page
    .getByRole("link", { name: "Finances", exact: true })
    .getAttribute("href"))!.split("/")[3]!;
  const workspace: string = team
    ? (
        await (
          await page.request.post("/api/v1/workspaces", {
            headers,
            data: { name: "Studio", creationKey: randomUUID() },
          })
        ).json()
      ).data.id
    : personal;
  const { project, client, archived } = await seed(workspace);
  async function make(final = false, count = 2) {
    const id = randomUUID();
    await withTestDatabase(async (db) => {
      await db.query(
        `INSERT INTO "Invoice" (id,"workspaceId","projectId","clientId","projectName","clientName",currency,total,"createdAt","dueDate")
    VALUES ($1,$2,$3,$4,'North harbour','Vale Studio',$5,$6,'2025-03-04 10:01Z',$7)`,
        [
          id,
          workspace,
          project,
          client,
          final ? "JPY" : "EUR",
          count * 100,
          final ? "2025-03-10" : "9999-12-31",
        ],
      );
      const rates = [
        { hourlyRate: "40.0000", billableSeconds: 3600, amount: final ? "40" : "40.00" },
        { hourlyRate: "60.0000", billableSeconds: 3600, amount: final ? "60" : "60.00" },
      ];
      await db.query(
        `INSERT INTO "InvoiceLine" ("workspaceId","invoiceId","sourceEntryId","sourceRevision","startsAt","endsAt","durationSeconds",amount,"rateBreakdown",text)
    SELECT $1,$2,gen_random_uuid(),0,'2025-03-01 09:59Z'::timestamptz+n*interval '1 day','2025-03-01 11:59Z'::timestamptz+n*interval '1 day',7200,100,$3::jsonb,'Design session '||n FROM generate_series(1,$4::int) n`,
        [workspace, id, JSON.stringify(rates), count],
      );
      if (final)
        await db.query(
          `UPDATE "Invoice" SET number=4,"finalizedAt"='2025-03-04 10:01Z' WHERE id=$1`,
          [id],
        );
    });
    const path = "/app/workspaces/" + workspace + "/projects/" + project + "/invoices/" + id;
    return { path, id, api: path.replace("/app", "/api/v1") };
  }
  return { make, workspace, project, archived };
}

async function lose(route: Route) {
  const response = await route.fetch();
  expect(response.ok()).toBe(true);
  await route.abort();
}
const refuse = (route: Route) => route.fulfill({ status: 429, json: {} });
test("two tabs compare the whole draft and keep unsent changes through a conflict", async ({
  page,
}) => {
  const { make, project, archived } = await setup(page, E2E_USERS.billingTabs);
  const { path, id, api } = await make();
  for (const wrong of [
    path.replace(project, archived),
    path.replace(id, "bad"),
    path.replace(id, randomUUID()),
  ]) {
    for (const suffix of ["", "/print"])
      expect(await (await page.request.get(wrong + suffix)).text()).toContain(
        "NEXT_HTTP_ERROR_FALLBACK;404",
      );
  }
  await page.goto(path);
  const newer = await page.context().newPage();
  await newer.goto(path);
  await line(newer).fill(markup);
  await expect(button(newer, "Finalize invoice")).toBeDisabled();
  const request = newer.waitForRequest((r) => r.method() === "PATCH" && r.url().endsWith(api));
  await press(newer, "Save changes");
  const sent = (await request).postDataJSON();
  expect(sent).toEqual({
    action: "update",
    lines: [{ sourceEntryId: sent.expected.lines[0].sourceEntryId, text: markup }],
    expected: {
      dueDate: "9999-12-31",
      lines: [1, 2].map((n) => ({
        sourceEntryId: expect.any(String),
        text: "Design session " + n,
      })),
    },
  });
  await expect(newer.getByText(markup, { exact: true })).toBeVisible();
  await expect(newer.locator("main b")).toHaveCount(0);
  await press(page, "Finalize invoice");
  await press(page, "Confirm finalization");
  await expect(page.getByText(/saved draft differs/)).toBeVisible();
  await press(page, "Discard draft");
  await press(page, "Confirm discard");
  await expect(page.getByText(markup, { exact: true })).toBeVisible();
  await press(page, "Use saved version");
  await newer.getByLabel("Draft due date").fill("");
  await press(newer, "Save changes");
  await expect(newer.getByText("Draft saved.")).toBeVisible();
  await line(page).fill("My version");
  await press(page, "Save changes");
  await press(page, "Check again");
  await expect(line(page)).toHaveValue("My version");
  await expect(page.getByText("No due date")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await press(page, "Use saved version");
  await expect(line(page)).toHaveValue(markup);
  await press(page, "Finalize invoice");
  await press(page, "Confirm finalization");
  await expect(page.getByRole("heading", { name: "INV-4" })).toBeVisible();
  await line(newer).fill("Keep this");
  await press(newer, "Save changes");
  await expect(newer.getByText(/changed elsewhere/)).toBeVisible();
  await press(newer, "Check again");
  await expect(newer.getByText("This invoice is final.")).toBeVisible();
  await expect(line(newer)).toHaveValue("Keep this");
});

test("unknown draft changes, date refusal, title reset, finalization and discard", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingDraft);
  const { path, api } = await make();
  await page.goto(path);
  await line(page).fill("New text");
  await page.getByLabel("Draft due date").fill("2000-01-01");
  await page.route(api, refuse, { times: 1 });
  await press(page, "Save changes");
  await expect(page.getByText(/Request limit/)).toBeVisible();
  await page.route(api, lose, { times: 1 });
  await press(page, "Save changes");
  await expect(page.getByText(/result is unknown/)).toBeVisible();
  await checkUnconfirmedSignOut(page);
  await press(page, "Check again");
  await expect(page.getByText("New text", { exact: true })).toBeVisible();
  await expect(line(page)).toHaveValue("New text");
  page.once("dialog", (d) => d.accept());
  await press(page, "Use saved version");
  await press(page, "Finalize invoice");
  await press(page, "Confirm finalization");
  await page.getByRole("link", { name: "Edit due date" }).click();
  const due = page.getByLabel("Draft due date");
  await expect(due).toBeFocused();
  await due.fill("");
  await line(page).fill("Pending text");
  await button(page, "Use the task title again").first().click();
  await press(page, "Undo reset");
  await expect(line(page)).toHaveValue("Pending text");
  await button(page, "Use the task title again").first().click();
  await press(page, "Save changes");
  await expect(line(page)).toHaveValue("North harbour");
  await expect(page.getByText("No due date")).toBeVisible();
  await page.route(api, lose, { times: 1 });
  await press(page, "Finalize invoice");
  await press(page, "Confirm finalization");
  await expect(page.getByText(/result is unknown/)).toBeVisible();
  await press(page, "Check again");
  await press(page, "Use saved version");
  await expect(page.getByRole("heading", { name: "INV-4" })).toBeVisible();
  const draft = await make();
  await page.goto(draft.path);
  const second = await page.context().newPage();
  await second.goto(draft.path);
  let attempts = 0;
  await page.route(draft.api, (route) => {
    if (route.request().method() === "GET") return route.continue();
    return ++attempts === 1 ? refuse(route) : lose(route);
  });
  for (const message of [/Request limit/, /result is unknown/]) {
    await press(page, "Discard draft");
    await press(page, "Confirm discard");
    await expect(page.getByText(message)).toBeVisible();
  }
  await press(page, "Check again");
  await expect(page.getByText(/no longer available/)).toBeVisible();
  await line(second).fill("Keep");
  await press(second, "Save changes");
  await expect(second.getByText(/no longer available/)).toBeVisible();
  await expect(line(second)).toHaveValue("Keep");
});

test("payments keep their request ID after a lost reply and reversals restore overdue status", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingPay, true);
  const { path, api } = await make(true);
  await page.goto(path);
  const payments = page.getByRole("region", { name: "Payments" });
  await expect(payments.getByText("Overdue")).toBeVisible();
  await expect(page.getByText("2025-03-05 00:01:00")).toBeVisible();
  await press(page, "Record payment");
  const amount = page.getByLabel("Amount (JPY)");
  await expect(amount).toHaveValue("");
  await expect(amount).toHaveAttribute("placeholder", "200");
  await expect(page.getByLabel("Date received")).toHaveValue(
    new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(new Date()),
  );
  const confirm = () => press(page, "Confirm payment");
  await amount.fill("1.1");
  await confirm();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("whole amount");
  const requests: RecordInvoicePaymentInput[] = [];
  await page.route(api + "/payments", async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 3) return lose(route);
    await route.continue();
  });
  await amount.fill("201");
  await confirm();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("exceeds");
  await page.getByLabel("Date received").fill("2025-03-10");
  await confirm();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("exceeds");
  await amount.fill("100");
  await confirm();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("unknown");
  await expect(dialog).toContainText("may already be recorded");
  await expect(amount).toHaveAttribute("readonly");
  await expect(amount).toHaveValue("100");
  await expect(page.getByLabel("Date received")).toHaveValue("2025-03-10");
  await expect(page.getByLabel("Date received")).toHaveAttribute("readonly");
  await press(page, "Retry payment");
  await expect(payments.getByText("Partially paid")).toBeVisible();
  expect(requests[3]).toEqual(requests[2]);
  expect(new Set(requests.slice(0, 3).map((r) => r.requestId)).size).toBe(3);
  await expectBalance(page, api, "JPY", ["100"], "100", "100");
  const second = await page.context().newPage();
  await second.goto(path);
  await press(page, "Record payment");
  await amount.fill("100");
  await page.route(api, (r) => r.abort(), { times: 1 });
  await button(page, "Confirm payment").dblclick();
  await expect(payments.getByText("Unknown", { exact: true })).toHaveCount(3);
  expect(requests).toHaveLength(5);
  expect(requests[2]!.requestId).not.toBe(requests[4]!.requestId);
  await expect(payments.getByText("Payment recorded.")).toBeVisible();
  await payments.getByRole("link", { name: "Check again" }).click();
  await expect(payments.getByText("Paid", { exact: true })).toBeVisible();
  await expect(payments.getByText("Overdue")).toHaveCount(0);
  const rows = payments.getByRole("listitem");
  const first = rows.first();
  const ref = (await first.innerText()).split("Payment ").at(-1)!.slice(0, 8);
  await first.getByRole("button").click();
  await expect(dialog).toContainText(ref);
  await expect(dialog).toContainText("100 JPY");
  await expect(dialog).toContainText(await first.locator("time").first().innerText());
  await page.route("**/reversal", refuse, { times: 1 });
  await press(page, "Confirm reversal");
  await expect(dialog.getByRole("alert")).toContainText("Request limit");
  await page.route("**/reversal", lose, { times: 1 });
  await press(page, "Confirm reversal");
  await expect(dialog.getByRole("alert")).toContainText("unknown");
  await press(page, "Confirm reversal");
  await expect(first).toContainText("Reversed");
  await expect(rows.nth(1).getByRole("button")).toBeVisible();
  await expect(rows.last()).toContainText("Reversal −100 JPY");
  await expect(payments.getByText("Overdue")).toBeVisible();
  await press(second, "Reverse payment");
  await press(second, "Confirm reversal");
  await expect(second.getByText("This payment is already reversed.")).toBeVisible();
});

test("unsaved line text survives Cancel, Sign out, tabs, Back and reload and account changes hide invoices", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingGuard);
  const { path, api } = await make();
  await page.goto(path);
  await line(page).fill("Work in progress");
  await button(page, "Sign out").click();
  await expect(page.getByText(/lose your unsaved invoice/)).toBeVisible();
  await press(page, "Stay");
  for (const act of [
    () => press(page, "Cancel"),
    () => page.getByRole("link", { name: "Budgets", exact: true }).click(),
    () => page.evaluate(() => history.back()),
    () => page.evaluate(() => location.reload()),
  ]) {
    const dialog = page.waitForEvent("dialog");
    const task = act();
    await (await dialog).dismiss();
    await task;
    await expect(line(page)).toHaveValue("Work in progress");
  }
  const other = await page.context().newPage();
  await page.route(api, (route) => route.fulfill({ status: 401, json: {} }), { times: 1 });
  await press(page, "Save changes");
  await expect(page.getByText("Your session ended.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Vale Studio");
  await page.goto(path);
  await page.goto(path + "/print");
  await goBackAndSignOut(page, {
    check: () => expect(line(page)).toHaveValue("Design session 1"),
    signOut: async () => {
      expect((await other.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(
        true,
      );
    },
  });
  await page.goForward();
  await expect(page).toHaveURL(/\/sign-in/);
  await signUp(other, E2E_USERS.billingOther);
  for (const act of [() => page.goBack(), () => page.goForward(), () => page.reload()]) {
    await act();
    await expect(page.locator("body")).not.toContainText("Vale Studio");
    await expect(page.locator("body")).not.toContainText("Design session");
  }
});

test("invoice cards, finance navigation, dialogs and print views in both themes", async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const { make, project, workspace } = await setup(page, E2E_USERS.billingPrint);
  const draft = await make();
  const final = await make(true);
  const paid = await page.request.post(final.api + "/payments", {
    headers,
    data: { requestId: randomUUID(), amount: "50", paymentDate: "2025-03-08" },
  });
  expect(paid.status()).toBe(201);
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1440, 360]) {
      await page.setViewportSize({ width, height: 900 });
      async function capture(name: string) {
        await expectNoHorizontalScroll(page);
        if (width === 360) expect(await scanAccessibility(page)).toEqual([]);
        await page.screenshot({
          fullPage: name !== "finalize",
          path: info.outputPath(name + "-" + colorScheme + "-" + width + ".png"),
        });
      }
      for (const [item, name] of [
        [draft, "draft"],
        [final, "overdue"],
      ] as const) {
        await expectPageCsp(page, await page.goto(item.path));
        await expect(page.getByRole("link", { name: "Invoices", exact: true })).toHaveAttribute(
          "aria-current",
          "page",
        );
        await expect(
          page.getByRole("link", { name: "All invoices of this project" }),
        ).toHaveAttribute(
          "href",
          "/app/workspaces/" + workspace + "/invoices?projectId=" + project,
        );
        if (width === 1440)
          await expect(page.getByRole("link", { name: "Finances", exact: true })).toHaveAttribute(
            "aria-current",
            "location",
          );
        if (item === draft) await expect(page.getByText(item.id.slice(-8))).toBeVisible();
        else {
          await expect(page.getByText("Partially paid")).toBeVisible();
          await expect(page.getByText("Overdue")).toBeVisible();
        }
        await capture(name);
        if (item === draft) {
          await press(page, "Finalize invoice");
          const dialog = page.getByRole("dialog");
          for (const value of ["Vale Studio", "200.00 EUR", "2 lines", "9999-12-31", "cannot undo"])
            await expect(dialog).toContainText(value);
          await capture("finalize");
          await page.keyboard.press("Shift+Tab");
          await expect(button(page, "Confirm finalization")).toBeFocused();
          await page.keyboard.press("Tab");
          await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
          await page.keyboard.press("Escape");
          await expect(button(page, "Finalize invoice")).toBeFocused();
        }
        await page.getByRole("link", { name: "Print view" }).press("Enter");
        await expect(button(page, "Print invoice")).toBeVisible();
        await expect(page.getByRole("main")).toBeFocused();
        if (width === 1440)
          await expect(page.getByRole("link", { name: "Finances", exact: true })).toHaveAttribute(
            "aria-current",
            "location",
          );
        await capture(name + "-print");
        await page.emulateMedia({ media: "print", colorScheme });
        await expect(page.getByRole("heading", { name: "Finances" })).toHaveCount(0);
        await expect(page.getByRole("main")).toHaveCSS("outline-style", "none");
        const duration = page.getByRole("columnheader", { name: "Duration" });
        expect(
          await duration.evaluate((cell) => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            return range.getClientRects().length;
          }),
        ).toBe(1);
        await page.screenshot({
          fullPage: true,
          path: info.outputPath(name + "-paper-" + colorScheme + "-" + width + ".png"),
        });
        const pdf = await extractText(new Uint8Array(await page.pdf({ format: "A4" })), {
          mergePages: true,
        });
        await page.emulateMedia({ media: "screen", colorScheme });
        expect(pdf.text).toContain(item === draft ? "Draft invoice" : "INV-4");
        expect(pdf.text).toContain(zone);
        expect(pdf.text).not.toContain(item.id.slice(-8));
        expect(pdf.text).not.toMatch(/Finances|payment|Dale Lake|Overdue|Reversed/i);
      }
    }
  }
  const large = await make(false, 100);
  await page.goto(large.path + "/print");
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("cell", { name: /Design session/ })).toHaveCount(100);
  const { text } = await extractText(new Uint8Array(await page.pdf({ format: "A4" })), {
    mergePages: false,
  });
  expect(text.length).toBeGreaterThan(1);
  for (const sheet of text) {
    expect(sheet).toContain("Draft invoice");
    const count = sheet.match(/Design session/g)?.length ?? 0;
    expect(sheet.match(/40\.0000/g)?.length ?? 0).toBe(count);
    expect(sheet.match(/60\.0000/g)?.length ?? 0).toBe(count);
  }
  expect(text.join("").match(/Design session/g)).toHaveLength(100);
  await page.emulateMedia({ media: "screen" });
  await page.request.patch(large.api, { headers, data: { action: "update", dueDate: null } });
  await press(page, "Print invoice");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("changed elsewhere");
});

async function expectBalance(
  page: Page,
  api: string,
  currency: string,
  amounts: string[],
  netPaid: string,
  outstanding: string,
) {
  const {
    data: { payments },
  } = await (await page.request.get(api)).json();
  expect(payments).toMatchObject({
    netPaid,
    outstanding,
    history: amounts.map((amount) =>
      amount.startsWith("-")
        ? { kind: "reversal", amount: amount.slice(1) }
        : { kind: "payment", amount },
    ),
  });
  const region = page.locator('section[aria-label="Payments"]');
  await expect(region.locator("li")).toHaveCount(amounts.length);
  for (const [label, value] of [
    ["Paid amount", netPaid],
    ["Open balance", outstanding],
  ] as const) {
    await expect(region.locator("dt").filter({ hasText: label }).locator("+ dd")).toHaveText(
      value + " " + currency,
    );
  }
  return payments.history;
}

test("cancel ends a lost payment operation and equal payments get separate rows", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingRetry);
  const { path, api } = await make();
  expect((await page.request.patch(api, { headers, data: { action: "finalize" } })).ok()).toBe(
    true,
  );
  await page.goto(path);
  const ids: string[] = [];
  await page.route(api + "/payments", async (route) => {
    ids.push(route.request().postDataJSON().requestId);
    if (ids.length === 1 || ids.length === 4) return lose(route);
    await route.continue();
  });
  async function record(amount: string, lost = false) {
    await press(page, "Record payment");
    await page.getByLabel("Amount (EUR)").fill(amount);
    await press(page, "Confirm payment");
    if (lost) {
      await expect(page.getByRole("dialog").getByRole("alert")).toContainText("unknown");
      await expect(page.getByRole("dialog").getByRole("alert")).toBeFocused();
      const question = page.waitForEvent("dialog").then(async (dialog) => {
        await dialog.dismiss();
        expect(dialog.message()).toBe(
          "The change may already be saved. Check the history before you record a payment again.",
        );
      });
      await press(page, "Cancel");
      await question;
      await expect(page.getByRole("dialog")).toBeVisible();
      page.once("dialog", (d) => d.accept());
      await press(page, "Cancel");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    } else await expect(page.getByText("Payment recorded.", { exact: true })).toBeVisible();
  }
  await record("10", true);
  await expectBalance(page, api, "EUR", ["10.00"], "10.00", "190.00");
  await record("20");
  await record("10");
  const rows = ["10.00", "20.00", "10.00"];
  await expectBalance(page, api, "EUR", rows, "40.00", "160.00");
  await record("10", true);
  await record("10");
  await record("10");
  await expectBalance(page, api, "EUR", [...rows, "10.00", "10.00", "10.00"], "70.00", "130.00");
  expect(new Set(ids).size).toBe(6);
});

test("a lost payment retry reports a reversal in another tab for that payment only", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingReversed);
  const { path, api } = await make(true);
  await page.goto(path);
  await press(page, "Record payment");
  await page.getByLabel("Amount (JPY)").fill("30");
  await page.route(api + "/payments", lose, { times: 1 });
  await press(page, "Confirm payment");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("unknown");
  const [original] = await expectBalance(page, api, "JPY", ["30"], "30", "170");
  const second = await page.context().newPage();
  await second.goto(path);
  await press(second, "Reverse payment");
  await press(second, "Confirm reversal");
  await expect(second.getByText("Payment reversed in full.")).toBeVisible();
  await page.getByRole("dialog").locator('button[type="submit"]').press("Enter");
  await expect(page.getByText("Payment recorded and already reversed.")).toBeVisible();
  const [, reversal] = await expectBalance(page, api, "JPY", ["30", "-30"], "0", "200");
  expect(reversal.paymentId).toBe(original.id);
  await expect(page.getByText("Unpaid", { exact: true })).toBeVisible();
  await expect(page.getByText("Overdue", { exact: true })).toBeVisible();
  await press(page, "Record payment");
  await page.getByLabel("Amount (JPY)").fill("30");
  await press(page, "Confirm payment");
  await expect(page.getByText("Payment recorded.", { exact: true })).toBeVisible();
  await expectBalance(page, api, "JPY", ["30", "-30", "30"], "30", "170");
});

test("payment dialogs keep Tab and Shift+Tab inside the dialog", async ({ page }) => {
  const { make } = await setup(page, E2E_USERS.billingFocus);
  await page.goto((await make(true)).path);
  for (const record of [true, false]) {
    await press(page, record ? "Record payment" : "Reverse payment");
    const first = record ? page.getByLabel("Amount (JPY)") : button(page, "Cancel");
    const last = button(page, record ? "Confirm payment" : "Confirm reversal");
    await expect(first).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(last).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(first).toBeFocused();
    if (record) {
      await first.fill("10");
      await last.click();
      await expect(page.getByText("Payment recorded.")).toBeVisible();
    }
  }
});

test("a multiline paste keeps the caret in view inside a narrow English or Hebrew line", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingCaret);
  const { path } = await make();
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(path);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
  const field = line(page);
  for (const [direction, original, paste] of [
    [
      "ltr",
      "Technical support and documentation for the delivery team. ".repeat(2),
      "Documentation of the workflow\nand delivery to the client",
    ],
    [
      "rtl",
      "תמיכה טכנית ותיעוד של תהליך העבודה עבור צוות המסירה. ".repeat(2),
      "תיעוד מלא של תהליך העבודה\nומסירת התוצאות הסופיות ללקוח",
    ],
  ] as const) {
    for (const position of [0, 45]) {
      await field.fill(original);
      await field.press("Home");
      for (let i = 0; i < position; i++)
        await page.keyboard.press(direction === "ltr" ? "ArrowRight" : "ArrowLeft");
      await page.evaluate((value) => navigator.clipboard.writeText(value), paste);
      await page.keyboard.press("Control+v");
      await expect(field).toHaveValue(
        original.slice(0, position) + paste.replace("\n", " ") + original.slice(position),
      );
      await expect(field).toHaveCSS("direction", direction);
      await expect(field).toBeFocused();
      expect(await field.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(
        position + paste.length,
      );
      // Chromium scrolls on an arrow key if the caret was outside the field.
      const offset = () => field.evaluate((input) => input.scrollLeft);
      const before = await offset();
      expect(direction === "rtl" ? -before : before).toBeGreaterThan(0);
      await page.keyboard.press(direction === "ltr" ? "ArrowRight" : "ArrowLeft");
      expect.soft(await offset(), direction).toBe(before);
      await page.keyboard.press("Control+z");
      await expect(field).toHaveValue(original);
    }
  }
});

test("the draft keeps 201 code points for correction and finalizes all 200", async ({ page }) => {
  const { make } = await setup(page, E2E_USERS.billingLength);
  const { path, api } = await make();
  await page.goto(path);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
  const valid = "a".repeat(187) + "📱 order 1234B";
  expect(Array.from(valid)).toHaveLength(200);
  const second = page.getByLabel("Line 2 text");
  await second.fill(valid + "C");
  await line(page).fill(valid + "D");
  await expect(line(page)).toHaveValue(valid + "D");
  await expect(line(page)).toHaveAccessibleDescription(/201.*200/);
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().endsWith(api)) writes.push(r.postData()!);
  });
  await press(page, "Save changes");
  await expect(line(page)).toBeFocused();
  await page.evaluate(
    (value) => navigator.clipboard.writeText(value),
    valid.replace(" order", "\norder"),
  );
  await line(page).selectText();
  await page.keyboard.press("Control+v");
  await expect(line(page)).toHaveValue(valid);
  await expect
    .poll(() =>
      line(page).evaluate(
        (input: HTMLInputElement) =>
          input.selectionStart === input.value.length &&
          input.scrollWidth > input.clientWidth &&
          input.scrollLeft + input.clientWidth >= input.scrollWidth - 1,
      ),
    )
    .toBe(true);
  await press(page, "Save changes");
  await expect(second).toBeFocused();
  expect(writes).toHaveLength(0);
  await second.fill("📱".repeat(200));
  await press(page, "Save changes");
  await expect(page.getByText("Draft saved.")).toBeVisible();
  await press(page, "Finalize invoice");
  await press(page, "Confirm finalization");
  await expect(page.getByRole("heading", { name: "INV-4" })).toBeVisible();
  const { data } = await (await page.request.get(api)).json();
  expect(data.lines).toMatchObject([{ text: valid }, { text: "📱".repeat(200) }]);
});

test("clearing a previously blank line sends only the changed date", async ({ page }) => {
  const { make } = await setup(page, E2E_USERS.billingBlank);
  const { path, id, api } = await make(false, 1);
  await withTestDatabase(async (db) => {
    await db.query('UPDATE "InvoiceLine" SET text=null WHERE "invoiceId"=$1', [id]);
  });
  await page.goto(path);
  await line(page).fill("Temporary");
  await line(page).fill("");
  await expect(button(page, "Save changes")).toBeDisabled();
  await page.getByLabel("Draft due date").fill("9999-12-30");
  const request = page.waitForRequest((r) => r.method() === "PATCH" && r.url().endsWith(api));
  await press(page, "Save changes");
  await expect(page.getByText("Draft saved.")).toBeVisible();
  expect((await request).postDataJSON()).not.toHaveProperty("lines");
  expect((await (await page.request.get(api)).json()).data.lines[0].text).toBeNull();
});

async function startPayment(page: Page, amount: string) {
  await press(page, "Record payment");
  await page
    .getByRole("dialog")
    .getByLabel(/^Amount/)
    .fill(amount);
  await press(page, "Confirm payment");
}

test("a lost payment stays locked through refused and inconclusive retries", async ({ page }) => {
  const { make } = await setup(page, E2E_USERS.billingRetryErrors);
  const { path, api } = await make();
  expect((await page.request.patch(api, { headers, data: { action: "finalize" } })).ok()).toBe(
    true,
  );
  await page.goto(path);
  await startPayment(page, "20");
  await expect(page.getByText("Payment recorded.")).toBeVisible();
  const endpoint = api + "/payments";
  const requests: RecordInvoicePaymentInput[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith(endpoint)) requests.push(r.postDataJSON());
  });
  await page.route(endpoint, lose, { times: 1 });
  await startPayment(page, "10");
  const dialog = page.getByRole("dialog");
  const alert = dialog.getByRole("alert");
  await expect(alert).toContainText("may already be recorded");
  const original = requests[0]!;
  const unknown = "Check the invoice before you try again.";
  // sendChange refusals, invoice conflicts, and indeterminate responses.
  const retries = [
    [429, {}, "Request limit reached"],
    [400, {}, "Check the values"],
    [403, {}, "You cannot make this change"],
    [404, {}, "You cannot make this change"],
    [404, { error: { code: "NOT_FOUND" } }, "no longer available"],
    [409, { error: { details: [{ code: "request_conflict" }] } }, "request changed"],
    [409, { error: { details: [{ code: "due_date_past" }] } }, "request changed"],
    [503, {}, unknown],
    [200, {}, unknown],
    [200, { data: { kind: "reversal", id: randomUUID() } }, unknown],
    [0, {}, unknown],
  ] as const;
  for (const [status, json, message] of retries) {
    await page.route(endpoint, (r) => (status ? r.fulfill({ status, json }) : r.abort()), {
      times: 1,
    });
    await press(page, "Retry payment");
    await expect(alert).toContainText(message);
    await expect(alert).toContainText("may already be recorded");
    await expect(alert).toBeFocused();
    const amount = dialog.getByLabel("Amount (EUR)");
    await expect(amount).toHaveAttribute("readonly");
    await expect(dialog.getByLabel("Date received")).toHaveAttribute("readonly");
    await amount.press("Control+a");
    await page.keyboard.type("10.00");
    await expect(amount).toHaveValue("10");
    await expect(dialog.getByLabel("Date received")).toHaveValue(original.paymentDate);
    await expect(button(page, "Retry payment")).toBeEnabled();
    await expectBalance(page, api, "EUR", ["20.00", "10.00"], "30.00", "170.00");
  }
  await press(page, "Retry payment");
  await expect(page.getByText("Payment recorded.")).toBeVisible();
  expect(requests).toEqual(Array(retries.length + 2).fill(original));
  await expectBalance(page, api, "EUR", ["20.00", "10.00"], "30.00", "170.00");
});

test("a retry after expiry or loss of access hides the payment", async ({ page }) => {
  const { make } = await setup(page, E2E_USERS.billingRetryAccess);
  const { path, api } = await make(true);
  for (const [status, code] of [
    [401, "UNAUTHORIZED"],
    [403, "FORBIDDEN"],
    [404, "WORKSPACE_NOT_FOUND"],
  ] as const) {
    await page.goto(path);
    await page.route(api + "/payments", (r) => r.abort(), { times: 1 });
    await startPayment(page, "10");
    await expect(button(page, "Retry payment")).toBeVisible();
    await page.route(api + "/payments", (r) => r.fulfill({ status, json: { error: { code } } }), {
      times: 1,
    });
    await press(page, "Retry payment");
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      status === 401 ? "Your session ended" : "no longer have permission",
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText("Payment history")).toHaveCount(0);
    expect((await (await page.request.get(api)).json()).data.payments).toMatchObject({
      history: [],
      netPaid: "0",
      outstanding: "200",
    });
  }
});

test("a corrected payment clears the old error and keeps its warning during history reads", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingDelayed);
  const { path, api } = await make(true);
  await page.goto(path);
  const dialog = page.getByRole("dialog");
  const alert = dialog.getByRole("alert");
  await startPayment(page, "201");
  await expect(alert).toContainText("exceeds");
  await expect(alert).toBeFocused();
  await dialog.getByLabel("Amount (JPY)").fill("20");

  async function holdNext(url: string) {
    let hold!: (route: Route) => void;
    const request = new Promise<Route>((resolve) => {
      hold = resolve;
    });
    await page.route(url, (route) => hold(route), { times: 1 });
    return { request };
  }

  for (const retry of [false, true]) {
    const payment = await holdNext(api + "/payments");
    const history = await holdNext(api);
    await press(page, retry ? "Retry payment" : "Confirm payment");
    const write = await payment.request;
    await expect(dialog.getByText("Working…")).toBeVisible();
    if (retry) {
      await expect(alert).toContainText("may already be recorded");
      await write.continue();
    } else {
      await expect(alert).toHaveCount(0);
      await lose(write);
    }
    const read = await history.request;
    await expect(alert).toContainText("may already be recorded");
    await expect(alert).not.toContainText("exceeds");
    await expect(dialog.getByLabel("Amount (JPY)")).toHaveAttribute("readonly");
    await read.continue();
    if (!retry) await expect(alert).toBeFocused();
    else await expect(page.getByText("Payment recorded.")).toBeVisible();
    await expectBalance(page, api, "JPY", ["20"], "20", "180");
  }
});

test("overpayment on a retry keeps the payment locked until confirmed cancellation", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingOverpayment);
  const { path, api } = await make(true);
  await page.goto(path);
  const requests: RecordInvoicePaymentInput[] = [];
  await page.route(api + "/payments", (route) => {
    requests.push(route.request().postDataJSON());
    return requests.length === 1 ? route.abort() : route.continue();
  });
  await startPayment(page, "201");
  await press(page, "Retry payment");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("exceeds");
  await expect(dialog.getByRole("alert")).toContainText("may already be recorded");
  await expect(dialog.getByLabel("Amount (JPY)")).toHaveAttribute("readonly");
  await expect(dialog.getByLabel("Date received")).toHaveAttribute("readonly");
  await expect(button(page, "Retry payment")).toBeEnabled();
  await expectBalance(page, api, "JPY", [], "0", "200");
  page.once("dialog", (d) => d.accept());
  await press(page, "Cancel");
  await expect(dialog).toHaveCount(0);
  await startPayment(page, "12");
  await expect(page.getByText("Payment recorded.")).toBeVisible();
  expect(requests).toHaveLength(3);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[2]!.requestId).not.toBe(requests[0]!.requestId);
  await expectBalance(page, api, "JPY", ["12"], "12", "188");
});

test("Escape in Date received asks once and keeps the open payment usable", async ({ page }) => {
  const { make } = await setup(page, E2E_USERS.billingEscape);
  const { path, api } = await make(true);
  await page.goto(path);
  const questions: string[] = [];
  let accept = false;
  page.on("dialog", async (d) => {
    questions.push(d.message());
    if (accept) await d.accept();
    else await d.dismiss();
  });
  await press(page, "Record payment");
  const amount = page.getByLabel("Amount (JPY)");
  const date = page.getByLabel("Date received");
  await amount.fill("10");
  await date.fill("2025-03-10");
  for (const count of [1, 2]) {
    await date.press("Escape");
    await expect(date).toBeVisible();
    await expect(amount).toHaveValue("10");
    await expect(date).toHaveValue("2025-03-10");
    expect(questions).toHaveLength(count);
  }
  await amount.fill("20");
  await page.route(api + "/payments", lose, { times: 1 });
  await press(page, "Confirm payment");
  await expect(page.getByRole("dialog").getByRole("alert")).toBeFocused();
  for (const control of [button(page, "Cancel"), button(page, "Retry payment"), amount, date]) {
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
  }
  await page.keyboard.press("Escape");
  await expect(button(page, "Retry payment")).toBeVisible();
  expect(questions).toHaveLength(3);
  await expect(amount).toHaveValue("20");
  await expect(date).toHaveValue("2025-03-10");
  await press(page, "Retry payment");
  await expect(page.getByText("Payment recorded.")).toBeVisible();
  await expectBalance(page, api, "JPY", ["20"], "20", "180");
  await press(page, "Record payment");
  await amount.fill("19");
  accept = true;
  await date.press("Escape");
  await expect(button(page, "Record payment")).toBeFocused();
  expect(questions).toHaveLength(4);
  await expectBalance(page, api, "JPY", ["20"], "20", "180");
});

test("payment and reversal errors focus the message and Cancel finds the current control", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingErrorFocus);
  const { path, api } = await make(true);
  await page.goto(path);
  const alert = page.getByRole("dialog").getByRole("alert");
  page.on("dialog", (d) => d.accept());
  await startPayment(page, "201");
  await expect(alert).toBeFocused();
  await press(page, "Cancel");
  await expect(button(page, "Record payment")).toBeFocused();
  await expectBalance(page, api, "JPY", [], "0", "200");
  await page.route(api + "/payments", lose, { times: 1 });
  await startPayment(page, "30");
  await expect(alert).toBeFocused();
  await press(page, "Cancel");
  await expect(button(page, "Record payment")).toBeFocused();
  await expectBalance(page, api, "JPY", ["30"], "30", "170");
  await page.route(api + "/payments", lose, { times: 1 });
  await startPayment(page, "170");
  await expect(alert).toBeFocused();
  await press(page, "Cancel");
  const heading = page.getByRole("heading", { name: "Payment history" });
  await expect(heading).toBeFocused();
  await expectBalance(page, api, "JPY", ["30", "170"], "200", "0");
  const reverse = button(page, "Reverse payment").last();
  await reverse.press("Enter");
  await page.route("**/reversal", refuse, { times: 1 });
  await press(page, "Confirm reversal");
  await expect(alert).toBeFocused();
  await press(page, "Cancel");
  await expect(reverse).toBeFocused();
  await reverse.press("Enter");
  await page.route("**/reversal", (r) => r.abort(), { times: 1 });
  await press(page, "Confirm reversal");
  await expect(alert).toBeFocused();
  await press(page, "Cancel");
  await expect(reverse).toBeFocused();
  await expectBalance(page, api, "JPY", ["30", "170"], "200", "0");
  await reverse.press("Enter");
  await page.route("**/reversal", lose, { times: 1 });
  await press(page, "Confirm reversal");
  await expect(alert).toBeFocused();
  await press(page, "Cancel");
  await expect(heading).toBeFocused();
  await expectBalance(page, api, "JPY", ["30", "170", "-170"], "30", "170");
});

test("undo removes only the multiline paste and preserves a separate draft edit", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingUndo);
  const { path, api } = await make();
  await page.goto(path);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
  const first = line(page);
  const second = page.getByLabel("Line 2 text");
  await expect(first).toBeEditable();
  await first.selectText();
  await page.keyboard.type("Revised fee 52");
  await expect(first).toHaveValue("Revised fee 52");
  async function paste(value: string) {
    await page.evaluate((text) => navigator.clipboard.writeText(text), value);
    await second.selectText();
    await page.keyboard.press("Control+v");
  }
  await paste("Meeting\nnotes");
  await expect(second).toHaveValue("Meeting notes");
  await page.keyboard.press("Control+z");
  await expect(second).toHaveValue("Design session 2");
  await expect(first).toHaveValue("Revised fee 52");
  await second.press("Enter");
  await expect(page.getByText("Draft saved.")).toBeVisible();
  const saved = async () => (await (await page.request.get(api)).json()).data.lines;
  expect(await saved()).toMatchObject([{ text: "Revised fee 52" }, { text: "Design session 2" }]);
  // If insertText is unavailable, native paste must still reach the field.
  await page.evaluate(() => {
    document.execCommand = () => false;
  });
  for (const separator of ["\u2028", "\u2029"]) {
    const text = "Meeting" + separator + "notes";
    await paste(text);
    await expect(second).toHaveValue(text);
    await expect(second).toHaveAccessibleDescription(/one line/);
    await press(page, "Save changes");
    await expect(second).toBeFocused();
    await expect(second).toHaveValue(text);
    expect(await saved()).toMatchObject([{ text: "Revised fee 52" }, { text: "Design session 2" }]);
  }
});

test("a pasted line keeps words separate across the selection, undo, redo and save", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingBoundary);
  const { path, api } = await make();
  await page.goto(path);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
  const first = line(page);
  const second = page.getByLabel("Line 2 text");
  await first.fill("Revised fee 52");
  const original = "Design session 2";
  await second.selectText();
  await page.evaluate(() => navigator.clipboard.writeText("Plain text"));
  await second.evaluate((el) => {
    el.addEventListener(
      "input",
      (event) => {
        el.dataset.inputType = (event as InputEvent).inputType;
      },
      { once: true },
    );
  });
  await page.keyboard.press("Control+v");
  await expect(second).toHaveAttribute("data-input-type", "insertFromPaste");
  await expect(second).toHaveValue("Plain text");
  const cases = [
    ["Planning\n", 0, 7, "Planning session 2"],
    ["Billing\nreview\n", 0, 7, "Billing review session 2"],
    ["Planning\r\n", 0, 7, "Planning session 2"],
    ["\nPlanning\n", 0, 0, "Planning Design session 2"],
    ["\nPlanning\n", 7, 14, "Design Planning 2"],
    ["\rreview\r", 16, 16, "Design session 2 review"],
    ["\nPlanning\n", 6, 15, "Design Planning 2"],
    ["\n review \n", 6, 15, "Design review 2"],
    ["\u2028Plan\u2029\n\r\nreview\u2028notes\u2029", 0, 16, "Plan review notes"],
  ] as const;
  for (const [text, start, end, expected] of cases) {
    await second.fill(original);
    await second.focus();
    await second.evaluate(
      (el: HTMLInputElement, { start, end }) => el.setSelectionRange(start, end),
      { start, end },
    );
    await page.evaluate((value) => navigator.clipboard.writeText(value), text);
    await page.keyboard.press("Control+v");
    await expect(second).toHaveValue(expected);
    await page.keyboard.press("Control+z");
    await expect(second).toHaveValue(original);
    await expect(first).toHaveValue("Revised fee 52");
    await page.keyboard.press("Control+Shift+z");
    await expect(second).toHaveValue(expected);
    await expect(first).toHaveValue("Revised fee 52");
    await second.press("Enter");
    await expect(page.getByText("Draft saved.")).toBeVisible();
    expect((await (await page.request.get(api)).json()).data.lines).toMatchObject([
      { text: "Revised fee 52" },
      { text: expected },
    ]);
  }
});

test("typing and consecutive multiline pastes have separate undo and redo steps", async ({
  page,
}) => {
  const { make } = await setup(page, E2E_USERS.billingPaste);
  const { path, api } = await make();
  await page.goto(path);
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
  const first = line(page);
  const second = page.getByLabel("Line 2 text");
  await expect(first).toBeEditable();
  await first.selectText();
  await page.keyboard.type("Revised fee 52");
  await second.press("End");
  const original = "Design session 2";
  const typed = original + " fee";
  const planning = typed + " Planning";
  const review = planning + " Review notes";
  const final = review + " done";
  await page.keyboard.type(" fee");
  await expect(second).toHaveValue(typed);
  for (const [text, expected] of [
    ["\nPlanning\n", planning],
    ["\nReview\nnotes\n", review],
  ] as const) {
    await page.evaluate((value) => navigator.clipboard.writeText(value), text);
    await page.keyboard.press("Control+v");
    await expect(second).toHaveValue(expected);
  }
  await page.keyboard.type(" done");
  await expect(second).toHaveValue(final);
  for (const [keys, steps] of [
    ["Control+z", [review, planning, typed, original]],
    ["Control+Shift+z", [typed, planning, review, final]],
  ] as const) {
    for (const expected of steps) {
      await page.keyboard.press(keys);
      await expect(second).toHaveValue(expected);
      await expect(first).toHaveValue("Revised fee 52");
    }
  }
  await second.press("Enter");
  await expect(page.getByText("Draft saved.")).toBeVisible();
  expect((await (await page.request.get(api)).json()).data.lines).toMatchObject([
    { text: "Revised fee 52" },
    { text: final },
  ]);
});
