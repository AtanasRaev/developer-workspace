import { randomUUID } from "node:crypto";
import { extractText } from "unpdf";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";
import { E2E_USERS } from "./support/env";
import { seedInvoiceEntries, seedInvoiceProject } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 } });

test("the owner selects time, prints a draft, and finalizes an invoice", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const anonymous = await browser.newContext({ baseURL });
  const teammate = await browser.newContext({ baseURL });
  const outside = await browser.newContext({ baseURL });
  try {
    await signUp(page, E2E_USERS.invoiceOwner);
    await expect(page).toHaveURL("/app");
    const member = await teammate.newPage();
    await signUp(member, E2E_USERS.invoiceMember);
    await expect(member).toHaveURL("/app");
    const outsider = await outside.newPage();
    await signUp(outsider, E2E_USERS.invoiceOutsider);
    await expect(outsider).toHaveURL("/app");

    const headers = { origin: baseURL! };
    const teamRes = await page.request.post("/api/v1/workspaces", {
      headers,
      data: { name: "E2E Invoice Team", creationKey: randomUUID() },
    });
    expect(teamRes.status()).toBe(201);
    const { id: workspaceId } = (await teamRes.json()).data;
    const workspaceApi = `/api/v1/workspaces/${workspaceId}`;
    const clientName = "Colliding invoice client";
    const projectName = "Colliding invoice project";
    async function createProject() {
      const clientRes = await page.request.post(`${workspaceApi}/clients`, {
        headers,
        data: { name: clientName },
      });
      expect(clientRes.status()).toBe(201);
      const { id: clientId } = (await clientRes.json()).data;
      const projectRes = await page.request.post(`${workspaceApi}/projects`, {
        headers,
        data: { name: projectName, creationKey: randomUUID() },
      });
      expect(projectRes.status()).toBe(201);
      const { id: projectId } = (await projectRes.json()).data;
      const api = `${workspaceApi}/projects/${projectId}`;
      const setClient = await page.request.patch(api, { headers, data: { revision: 0, clientId } });
      expect(setClient.status()).toBe(200);
      return { clientId, projectId, api, path: api.replace(/^\/api\/v1/, "/app") };
    }
    const project = await createProject();
    const collision = await createProject();
    await seedInvoiceProject(project.projectId);
    const entry = await page.request.post(`${project.api}/time-entries`, {
      headers,
      data: {
        creationKey: randomUUID(),
        billable: true,
        startsAt: "2024-12-30T00:00:01Z",
        endsAt: "2024-12-30T00:00:03Z",
      },
    });
    expect(entry.status()).toBe(201);
    const { id: sourceId } = (await entry.json()).data;

    await page.goto(`${collision.path}/invoices/new`);
    await expect(page.getByText(collision.clientId, { exact: false })).toBeVisible();
    await expect(page.getByText(collision.projectId, { exact: false })).toBeVisible();
    await page.goto(project.path);
    await page.getByRole("link", { name: "Invoices", exact: true }).press("Enter");
    await page.getByRole("link", { name: "Prepare invoice" }).press("Enter");
    await expect(page.getByText(project.clientId, { exact: false })).toBeVisible();
    await expect(page.getByText(project.projectId, { exact: false })).toBeVisible();
    await expect(page.getByText(collision.clientId, { exact: false })).toHaveCount(0);
    const checkbox = page.getByRole("checkbox", { name: new RegExp(sourceId) });
    await expect(checkbox).toHaveValue(sourceId);
    await checkbox.press("Space");
    await expectNoHorizontalScroll(page);
    await page.getByRole("button", { name: "Create draft" }).press("Enter");
    await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
    const detailPath = new URL(page.url()).pathname;
    const detailApi = detailPath.replace(/^\/app/, "/api/v1");
    await page.getByRole("link", { name: "Print view" }).press("Enter");
    await expect(page.getByRole("button", { name: "Print invoice" })).toBeVisible();
    await page.evaluate(() => {
      window.print = () => document.body.setAttribute("data-printed", "true");
    });
    await page.getByRole("button", { name: "Print invoice" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-printed", "true");
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("button", { name: "Print invoice" })).toBeHidden();
    await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
    await expect(page.getByRole("row", { name: "Total 0.01 EUR" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Amount (EUR)" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "9.0001" })).toHaveText(
      /9\.0001\s*1 s · 0\.00 EUR/,
    );
    await expect(page.getByRole("listitem").filter({ hasText: "18.1234" })).toHaveText(
      /18\.1234\s*1 s · 0\.01 EUR/,
    );
    await page.emulateMedia({ media: "screen" });
    const printPath = new URL(page.url()).pathname;

    await expect((await teammate.request.get(project.path)).text()).resolves.not.toContain(
      "/invoices",
    );
    for (const [context, apiStatus] of [
      [anonymous, 401],
      [teammate, 403],
      [outside, 404],
    ] as const) {
      for (const path of [
        `${project.api}/invoices`,
        `${project.api}/invoices/eligible-entries`,
        detailApi,
      ]) {
        const response = await context.request.get(path);
        expect(response.status()).toBe(apiStatus);
        const body = await response.text();
        expect(body).not.toMatch(/sourceEntryId|clientName|finalizedAt|0\.01/);
      }
      for (const path of [
        `${project.path}/invoices`,
        `${project.path}/invoices/new`,
        detailPath,
        printPath,
      ]) {
        for (const rsc of [false, true]) {
          const response = await context.request.get(path, {
            headers: rsc ? { RSC: "1" } : {},
            maxRedirects: apiStatus === 401 ? 0 : undefined,
          });
          const body = await response.text();
          if (apiStatus === 401) {
            expect(response.status()).toBe(307);
          } else {
            expect([404, 200]).toContain(response.status());
            expect(response.headers()["content-type"]).toContain(
              rsc ? "text/x-component" : "text/html",
            );
            expect(body).toMatch(/NEXT_HTTP_ERROR_FALLBACK;404|This page does not exist/);
          }
          for (const value of [
            clientName,
            projectName,
            sourceId,
            "sourceEntryId",
            "finalizedAt",
            "0.01 EUR",
          ]) {
            expect(body).not.toContain(value);
          }
        }
      }
    }

    await page.getByRole("link", { name: "Back to invoice" }).press("Enter");
    await page.getByRole("button", { name: "Discard draft" }).press("Enter");
    await page.getByRole("button", { name: "Confirm discard" }).press("Enter");
    await expect(page.getByRole("heading", { name: "Invoices" })).toBeVisible();
    await page.getByRole("link", { name: "Prepare invoice" }).press("Enter");
    await page.getByRole("checkbox", { name: new RegExp(sourceId) }).check();
    await page.getByRole("button", { name: "Create draft" }).press("Enter");
    await page.getByRole("button", { name: "Finalize invoice" }).press("Enter");
    const confirmation = page.getByRole("button", { name: "Confirm finalization" });
    await expect(confirmation).toBeVisible();
    await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
    await confirmation.press("Enter");
    await expect(page.getByRole("heading", { name: "Invoice #1" })).toBeVisible();
    const payments = page.getByRole("region", { name: "Payments" });
    await expect(payments.getByText("Unpaid", { exact: true })).toBeVisible();
    const amount = payments.getByLabel("Amount (EUR)");
    const date = payments.getByLabel("Payment date (UTC)");
    await expect(date).toHaveValue(new Date().toISOString().slice(0, 10));
    await amount.fill("0.001");
    await payments.getByRole("button", { name: "Record payment" }).click();
    await expect(payments.getByRole("alert")).toContainText("up to two decimal places");
    await amount.fill("0.01");
    await date.fill("2024-02-29");
    await payments.getByRole("button", { name: "Record payment" }).click();
    await expect(payments.getByText("Paid", { exact: true })).toBeVisible();
    await expect(amount).toHaveCount(0);
    await payments.getByRole("button", { name: "Reverse payment" }).click();
    await payments.getByRole("button", { name: "Confirm reversal" }).click();
    await expect(payments.getByText("Unpaid", { exact: true })).toBeVisible();
    await expect(payments.getByText("Reversed", { exact: true })).toBeVisible();
    await expect(payments.getByText("Reversal −0.01 EUR")).toBeVisible();
    await expect(payments.locator("time[datetime*='T']")).toHaveCount(2);
    await amount.fill("0.01");
    await payments.getByRole("button", { name: "Record payment" }).click();
    await expect(payments.getByText("Paid", { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);

    const paymentPage = new URL(page.url()).pathname;
    const paymentApi = paymentPage.replace(/^\/app/, "/api/v1");
    const detail = await page.request.get(paymentApi);
    expect(detail.status()).toBe(200);
    const history = (await detail.json()).data.payments.history;
    expect(history).toHaveLength(3);
    const paymentId = history[0].id;
    const reversalId = history[1].id;
    const reversalPath = `${paymentApi}/payments/${paymentId}/reversal`;
    for (const [context, apiStatus] of [
      [anonymous, 401],
      [teammate, 403],
      [outside, 404],
    ] as const) {
      const responses = [
        await context.request.get(paymentApi),
        await context.request.post(`${paymentApi}/payments`, {
          headers,
          data: { requestId: randomUUID(), amount: "0.01", paymentDate: "2024-02-29" },
        }),
        await context.request.post(reversalPath, { headers, data: { action: "reverse" } }),
      ];
      for (const response of responses) {
        expect(response.status()).toBe(apiStatus);
        const body = await response.text();
        expect(body).not.toContain(paymentId);
        expect(body).not.toContain(reversalId);
        expect(body).not.toMatch(/2024-02-29|recordedAt|netPaid|outstanding/);
      }
      for (const rsc of [false, true]) {
        const response = await context.request.get(paymentPage, {
          headers: rsc ? { RSC: "1" } : {},
          maxRedirects: apiStatus === 401 ? 0 : undefined,
        });
        expect(apiStatus === 401 ? [307] : [404, 200]).toContain(response.status());
        const body = await response.text();
        expect(body).not.toContain(paymentId);
        expect(body).not.toContain(reversalId);
        expect(body).not.toMatch(
          /2024-02-29|Outstanding balance|Payment history|recordedAt|netPaid/,
        );
      }
    }

    await page.getByRole("link", { name: "Print view" }).press("Enter");
    await expect(page.getByRole("heading", { name: "Invoice #1" })).toBeVisible();
    await expect(page.getByRole("row", { name: "Total 0.01 EUR" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Payment history" })).toHaveCount(0);

    const largeDraft = await page.request.post(`${project.api}/invoices`, {
      headers,
      data: { clientId: project.clientId, entryIds: await seedInvoiceEntries(project.projectId) },
    });
    expect(largeDraft.status()).toBe(201);
    const { id } = (await largeDraft.json()).data;
    await page.goto(`${project.path}/invoices/${id}/print`);
    await page.emulateMedia({ media: "print" });
    const header = page.getByRole("table", { name: "Invoice lines" }).locator("thead");
    await expect(header).toHaveCSS("display", "table-header-group");
    await expect(header.getByRole("columnheader", { name: "Draft invoice" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "18.1234", exact: true })).toHaveCount(100);
    const pdf = await page.pdf({ format: "A4", path: testInfo.outputPath("multi-page-draft.pdf") });
    const { totalPages, text } = await extractText(new Uint8Array(pdf), { mergePages: false });
    expect(totalPages).toBeGreaterThan(1);
    expect(text).toHaveLength(totalPages);
    for (const [index, pageText] of text.entries()) {
      expect(pageText, `PDF page ${index + 1}`).toContain("Draft invoice");
    }
  } finally {
    await anonymous.close();
    await teammate.close();
    await outside.close();
  }
});
