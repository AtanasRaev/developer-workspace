import { pressEnabled } from "./support/press-enabled";
import { menuItem } from "./support/frame";
import { navigation, openTeamProjects } from "./support/overview";
import { projectSettings } from "./support/new-project";
import { randomUUID } from "node:crypto";
import type { BrowserContext } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { extractText } from "unpdf";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { E2E_USERS } from "./support/env";
import { seedInvoiceEntries, seedInvoiceProject } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 } });

test("the owner prepares billing from saved time and reconciles the report", async ({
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
    const projectName = "Blue Sky";
    async function createProject(assignClient = true) {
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
      if (assignClient) {
        const setClient = await page.request.patch(api, {
          headers,
          data: { revision: 0, clientId },
        });
        expect(setClient.status()).toBe(200);
      }
      return { clientId, projectId, api, path: api.replace(/^\/api\/v1/, "/app") };
    }
    const project = await createProject(false);
    const collision = await createProject();
    const workDate = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await seedInvoiceProject(project.projectId, workDate);
    await page.goto(project.path + "/settings");
    await projectSettings(page);
    const clientPicker = page.getByLabel("Client", { exact: true });
    await clientPicker.selectOption(project.clientId);
    const [clientSave] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith(project.api) && response.request().method() === "PATCH",
      ),
      page.getByRole("button", { name: "Save client" }).click(),
    ]);
    expect(clientSave.status()).toBe(200);
    await page.reload();
    await projectSettings(page);
    await expect(clientPicker).toHaveValue(project.clientId);
    await page.getByLabel("Budget amount").fill("1.00");
    await page.getByLabel("Budget currency").selectOption("EUR");
    await page.getByRole("button", { name: "Save budget" }).click();
    await expect(page.getByRole("button", { name: "Clear budget" })).toBeVisible();
    const entry = await page.request.post(`${project.api}/time-entries`, {
      headers,
      data: {
        creationKey: randomUUID(),
        billable: true,
        startsAt: `${workDate}T00:00:01Z`,
        endsAt: `${workDate}T00:00:05Z`,
      },
    });
    expect(entry.status()).toBe(201);
    const { id: sourceId } = (await entry.json()).data;

    await page.goto(`/app/workspaces/${workspaceId}/time`);
    await page.getByRole("link", { name: "Week", exact: true }).press("Enter");
    await page.getByLabel("Start date (UTC)").fill(workDate);
    await page.getByLabel("End date (UTC)").fill(workDate);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download CSV" }).click(),
    ]);
    expect(await readFile(await download.path(), "utf8")).toContain(
      `"${projectName}",${workDate},4,true`,
    );

    const collisionEntry = await page.request.post(`${collision.api}/time-entries`, {
      headers,
      data: {
        creationKey: randomUUID(),
        startsAt: `${workDate}T00:01:00Z`,
        endsAt: `${workDate}T00:01:01Z`,
      },
    });
    expect(collisionEntry.status()).toBe(201);

    await page.goto(`${collision.path}/invoices/new`);
    const nameLabel = (name: string, id: string) => name + " · " + id.slice(-8);
    await expect(
      page.getByText(nameLabel(clientName, collision.clientId), { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(nameLabel(projectName, collision.projectId), { exact: true }),
    ).toBeVisible();
    await page.goto(project.path);
    await page.getByRole("link", { name: "Invoices", exact: true }).press("Enter");
    await page.getByRole("link", { name: "Prepare invoice" }).press("Enter");
    await expect(
      page.getByText(nameLabel(clientName, project.clientId), { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(nameLabel(projectName, project.projectId), { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(nameLabel(clientName, collision.clientId), { exact: true }),
    ).toHaveCount(0);
    const checkbox = page.getByRole("checkbox", {
      name: `${projectName} ${workDate} 00:00:01 – ${workDate} 00:00:05`,
      exact: true,
    });
    await expect(checkbox).toHaveValue(sourceId);
    await expect(checkbox).toBeEnabled();
    await checkbox.press("Space");
    await expect(checkbox).toBeChecked();
    await expectNoHorizontalScroll(page);
    await pressEnabled(page.getByRole("button", { name: "Create draft" }));
    await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
    const detailPath = new URL(page.url()).pathname;
    const detailApi = detailPath.replace(/^\/app/, "/api/v1");
    await expect(page.getByText("Due date", { exact: true })).toHaveCount(0);
    const lineText = "<b>Design</b> & " + "x".repeat(180);
    const dated = await page.request.patch(detailApi, {
      headers,
      data: {
        action: "update",
        dueDate: "9999-12-31",
        lines: [{ sourceEntryId: sourceId, text: lineText }],
      },
    });
    expect(dated.status()).toBe(200);
    await page.reload();
    await expect(page.getByText(lineText, { exact: true })).toBeVisible();
    await expect(page.getByText("Due date", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Print view" }).press("Enter");
    await expect(page.getByRole("button", { name: "Print invoice" })).toBeVisible();
    await page.evaluate(() => {
      window.print = () => document.body.setAttribute("data-printed", "true");
    });
    await page.getByRole("button", { name: "Print invoice" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-printed", "true");
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator("header")).toBeVisible();
    await expect(page.locator("aside")).toBeVisible();
    await page.emulateMedia({ media: "print" });
    await expect(page.locator("header")).toBeHidden();
    await expect(page.locator("aside")).toBeHidden();
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(page.locator("#open-menu")).toBeHidden();
    await expect(page.getByRole("button", { name: "Print invoice" })).toBeHidden();
    await expect(page.getByText("Due date", { exact: true })).toBeVisible();
    const firstCell = page
      .getByRole("table", { name: "Invoice lines" })
      .locator("tbody td")
      .first();
    await expect(firstCell.locator(":scope > :first-child")).toHaveText(lineText);
    await expect(firstCell.getByText(lineText, { exact: true })).toHaveCSS(
      "overflow-wrap",
      "anywhere",
    );
    await expect(firstCell.locator("b")).toHaveCount(0);
    await expect(page.locator('time[datetime="9999-12-31"]')).toHaveText("9999-12-31");
    await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
    await expect(page.getByRole("row", { name: "Total 0.02 EUR" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Amount (EUR)" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "9.0001" })).toHaveText(
      /9\.0001\s*1 s · 0\.00 EUR/,
    );
    await expect(page.getByRole("listitem").filter({ hasText: "18.1234" })).toHaveText(
      /18\.1234\s*3 s · 0\.02 EUR/,
    );
    await page.emulateMedia({ media: null });
    const invoiceText = async () => {
      const pdf = await page.pdf({ format: "A4" });
      return (await extractText(new Uint8Array(pdf), { mergePages: true })).text;
    };
    const closed = await invoiceText();
    expect(closed).toContain("Draft invoice");
    await page.getByRole("button", { name: "Open menu" }).click();
    const menu = page.getByRole("dialog", { name: "Navigation" });
    await expect(menu).toBeVisible();
    await expect(menu).toContainText(E2E_USERS.invoiceOwner.name);
    await expect(menu).toContainText("E2E Invoice Team");
    await expect(page.locator("html")).toHaveCSS("overflow", "hidden");
    const printed = await invoiceText();
    expect(printed).toEqual(closed);
    expect(printed).not.toContain(E2E_USERS.invoiceOwner.name);
    expect(printed).not.toMatch(
      /Owner|E2E Invoice Team|DevAxis|Overview|Projects|Settings|Sign out/i,
    );
    await page.emulateMedia({ media: "print" });
    await expect(page.locator("html")).not.toHaveCSS("overflow", "hidden");
    await expect(menu).toBeHidden();
    await page.emulateMedia({ media: null });
    await page.keyboard.press("Escape");
    await (await menuItem(page, "Send feedback")).click();
    await expect(page.getByRole("dialog", { name: "Send feedback" })).toBeVisible();
    expect(await invoiceText()).toEqual(closed);
    await page.keyboard.press("Escape");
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
        expect(body).not.toMatch(/sourceEntryId|clientName|finalizedAt|0\.02/);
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
            "0.02 EUR",
          ]) {
            expect(body).not.toContain(value);
          }
        }
      }
    }

    await page.getByRole("link", { name: "Back to invoice" }).press("Enter");
    await pressEnabled(page.getByRole("button", { name: "Discard draft" }));
    await pressEnabled(page.getByRole("button", { name: "Confirm discard" }));
    await expect(page.getByRole("main")).toBeFocused();
    await expect(page.getByRole("heading", { name: "Invoices" })).toBeVisible();
    await page.getByRole("link", { name: "Prepare invoice" }).press("Enter");
    await expect(checkbox).toHaveValue(sourceId);
    await checkbox.check();
    await pressEnabled(page.getByRole("button", { name: "Create draft" }));
    await pressEnabled(page.getByRole("button", { name: "Finalize invoice" }));
    const confirmation = page.getByRole("button", { name: "Confirm finalization" });
    await expect(confirmation).toBeVisible();
    await expect(page.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
    await pressEnabled(confirmation);
    await expect(page.getByRole("heading", { name: "INV-1" })).toBeVisible();
    const payments = page.getByRole("region", { name: "Payments" });
    await expect(payments.getByText("Unpaid", { exact: true })).toBeVisible();
    await payments.getByRole("button", { name: "Record payment" }).click();
    const amount = payments.getByLabel("Amount (EUR)");
    const date = payments.getByLabel("Date received");
    await expect(date).toHaveValue(new Date().toISOString().slice(0, 10));
    await amount.fill("0.001");
    await payments.getByRole("button", { name: "Confirm payment" }).click();
    await expect(payments.getByRole("alert")).toContainText("up to two decimal places");
    await amount.fill("0.01");
    await date.fill("2024-02-29");
    await payments.getByRole("button", { name: "Confirm payment" }).click();
    await expect(payments.getByText("Partially paid", { exact: true })).toBeVisible();

    const changed = await page.request.patch(collision.api, {
      headers,
      data: { revision: 1, name: "Blue  Sky" },
    });
    expect(changed.status()).toBe(200);

    const reportTab = await page.context().newPage();
    await openTeamProjects(reportTab, "E2E Invoice Team");
    const teamNav = await navigation(reportTab);
    await teamNav.getByRole("link", { name: "Finances", exact: true }).click();
    await expect(reportTab).toHaveURL(`/app/workspaces/${workspaceId}/finances`);
    const reportLink = reportTab.getByRole("link", { name: "Reports", exact: true });
    await expect(reportLink).toHaveAttribute(
      "href",
      `/app/workspaces/${workspaceId}/development-cost-report`,
    );
    await reportLink.click();
    await reportTab.getByText("Choose dates", { exact: true }).click();
    await reportTab.getByLabel("Start date").fill(workDate);
    await reportTab.getByRole("button", { name: "Show report" }).click();
    for (const { projectId } of [project, collision]) {
      const row = reportTab.getByRole("row").filter({
        has: reportTab.getByRole("heading", {
          name: `Blue Sky (${projectId.slice(-8)})`,
          exact: true,
        }),
      });
      await expect(row.getByText(`Project ID ${projectId}`, { exact: true })).toBeVisible();
    }
    const projectRow = reportTab.getByRole("row").filter({
      has: reportTab.getByText(`Project ID ${project.projectId}`, { exact: true }),
    });
    await expect(projectRow.getByText("Total tracked time")).toHaveCount(1);
    await expect(reportTab.getByText("Period usage against the current budget")).toBeVisible();
    await expect(reportTab.getByText("2.00% of 1.00 EUR")).toBeVisible();
    await expect(reportTab.getByText("0.01 EUR", { exact: true })).toHaveCount(2);
    await expectNoHorizontalScroll(reportTab);

    const cutoff = reportTab.locator("main section time");
    const end = await reportTab.getByLabel("End date").inputValue();
    await expect(cutoff).toHaveText(end);
    await expect(cutoff).toHaveAttribute("datetime", end);
    await expect(payments.locator("time")).toHaveCount(2);
    for (const width of [320, 360, 390]) {
      for (const tab of [page, reportTab]) {
        await tab.setViewportSize({ width, height: 640 });
        await expectNoHorizontalScroll(tab);
      }
      for (const field of ["Start date", "End date"]) {
        const input = reportTab.getByLabel(field);
        expect(await input.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      for (const date of [cutoff, ...(await payments.locator("time").all())]) {
        await expect(date).toHaveCSS("white-space", "nowrap");
        expect(
          await date.evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return range.getClientRects().length;
          }),
        ).toBe(1);
      }
    }
    await page.setViewportSize({ width: 320, height: 640 });
    await reportTab.setViewportSize({ width: 320, height: 640 });

    const query = new URL(reportTab.url()).search;
    const reportPath = `/app/workspaces/${workspaceId}/development-cost-report${query}`;
    const reportApi = `${workspaceApi}/development-cost-report${query}`;
    async function expectReportPrivate(context: BrowserContext, apiStatus: 401 | 403 | 404) {
      const rawApi = await context.request.get(reportApi);
      expect(rawApi.status()).toBe(apiStatus);
      expect(rawApi.headers()["cache-control"]).toBe("no-store");
      expect(await rawApi.text()).not.toMatch(
        /projectName|projectLabel|budget|netPaid|outstanding/,
      );
      for (const path of ["/app", `/app/workspaces/${workspaceId}/finances`]) {
        const response = await context.request.get(path, { maxRedirects: 0 });
        expect(await response.text()).not.toContain(
          `/app/workspaces/${workspaceId}/development-cost-report`,
        );
      }
      for (const rsc of [false, true]) {
        const response = await context.request.get(reportPath, {
          headers: rsc ? { RSC: "1" } : {},
          maxRedirects: apiStatus === 401 ? 0 : undefined,
        });
        expect(apiStatus === 401 ? [307] : [404, 200]).toContain(response.status());
        const body = await response.text();
        if (apiStatus !== 401) {
          expect(response.headers()["content-type"]).toContain(
            rsc ? "text/x-component" : "text/html",
          );
          expect(body).toMatch(/NEXT_HTTP_ERROR_FALLBACK;404|This page does not exist/);
        }
        expect(body).not.toContain(projectName);
        expect(body).not.toContain(project.projectId);
        expect(body).not.toContain(collision.projectId);
        expect(body).not.toMatch(/0\.01 EUR|0\.02 EUR|2\.00%|Net paid on selected invoices/);
      }
    }
    await expectReportPrivate(anonymous, 401);
    await expectReportPrivate(teammate, 403);
    await expectReportPrivate(outside, 404);
    await payments.getByRole("button", { name: "Reverse payment" }).click();
    await payments.getByRole("button", { name: "Confirm reversal" }).click();
    await expect(payments.getByText("Unpaid", { exact: true })).toBeVisible();
    await expect(payments.getByText("Reversed", { exact: true })).toBeVisible();
    await expect(payments.getByText("Reversal −0.01 EUR")).toBeVisible();
    await expect(payments.locator("time[datetime*='T']")).toHaveCount(2);
    await reportTab.reload();
    await expect(reportTab.getByText("0.00 EUR", { exact: true })).toBeVisible();
    await expect(reportTab.getByText("0.02 EUR", { exact: true })).toHaveCount(3);
    await reportTab.close();
    await payments.getByRole("button", { name: "Record payment" }).click();
    await amount.fill("0.02");
    await payments.getByRole("button", { name: "Confirm payment" }).click();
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
    await expect(page.getByRole("heading", { name: "INV-1" })).toBeVisible();
    await expect(page.getByRole("row", { name: "Total 0.02 EUR" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Payment history" })).toHaveCount(0);

    const largeDraft = await page.request.post(`${project.api}/invoices`, {
      headers,
      data: { clientId: project.clientId, entryIds: await seedInvoiceEntries(project.projectId) },
    });
    expect(largeDraft.status()).toBe(201);
    const { id } = (await largeDraft.json()).data;
    const printResponse = await page.goto(`${project.path}/invoices/${id}/print`);
    await expectPageCsp(page, printResponse);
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

    const roster = await page.request.get(`${workspaceApi}/members`);
    expect(roster.status()).toBe(200);
    const { userId, membershipVersion } = (await roster.json()).data.find(
      ({ role }: { role: string }) => role === "MEMBER",
    );
    const transfer = await page.request.patch(`${workspaceApi}/members`, {
      headers,
      data: { userId, membershipVersion },
    });
    expect(transfer.status()).toBe(200);
    await expectReportPrivate(page.context(), 403);
    await page.emulateMedia({ media: "screen" });
    await page.getByRole("button", { name: "Print invoice" }).click();
    await expect(
      page.getByText("You no longer have permission to view this invoice."),
    ).toBeVisible();
    await expect(page.getByRole("table", { name: "Invoice lines" })).toHaveCount(0);
    for (const suffix of ["/invoices", "/invoices/new"]) {
      const response = await page.request.get(project.path + suffix, { maxRedirects: 0 });
      expect([404, 200]).toContain(response.status());
      expect(await response.text()).toMatch(
        /NEXT_HTTP_ERROR_FALLBACK;404|This page does not exist/,
      );
    }
    for (const suffix of ["", "/print"]) {
      const response = await page.request.get(paymentPage + suffix);
      expect(await response.text()).not.toMatch(
        /INV-1|Payment history|recordedAt|netPaid|0[.]02 EUR/,
      );
    }

    const newOwnerReport = await teammate.request.get(reportApi);
    expect(newOwnerReport.status()).toBe(200);
    expect((await newOwnerReport.json()).data.projects).toEqual(
      expect.arrayContaining([expect.objectContaining({ projectId: project.projectId })]),
    );
    await member.goto(reportPath);
    await expect(
      member.getByText(`Project ID ${project.projectId}`, { exact: true }),
    ).toBeVisible();
  } finally {
    await anonymous.close();
    await teammate.close();
    await outside.close();
  }
});
