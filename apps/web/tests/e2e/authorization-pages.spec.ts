import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { pageAuthorizationMatrix } from "../setup/page-authorization-matrix";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, signUp, test } from "./support/fixtures";
import { countSessions, seedInvoiceProject, setE2ePlatformRole } from "./support/test-db";

const options = { maxRedirects: 0, headers: { accept: "text/html" } };
const projectName = "Matrix private project";
const taskTitle = "Matrix private task";
const clientName = "Matrix private client";
const feedbackMessage = "Matrix private feedback";
const teamName = "Matrix Team";
const notFoundMarker = "NEXT_HTTP_ERROR_FALLBACK;404";

async function expectHidden(request: APIRequestContext, path: string, admin: boolean) {
  const response = await request.get(path, options);
  expect(admin ? [404] : [404, 200], path).toContain(response.status());
  const body = await response.text();
  // Next.js can start streaming the app layout before the page returns notFound().
  if (response.status() === 200) {
    expect(body, path).toContain(notFoundMarker);
  } else {
    expect(body, path).toMatch(/NEXT_HTTP_ERROR_FALLBACK;404|This page does not exist/);
  }
  for (const value of [
    projectName,
    taskTitle,
    clientName,
    feedbackMessage,
    teamName,
    E2E_USERS.matrixOwner.name,
    E2E_USERS.matrixOwner.email,
  ]) {
    expect(body, path).not.toContain(value);
  }
}

async function expectVisible(request: APIRequestContext, path: string) {
  const response = await request.get(path, options);
  expect(response.status(), path).toBe(200);
  expect(await response.text(), path).not.toContain(notFoundMarker);
}

test("app and admin pages enforce the session boundary", async ({ browser, page }) => {
  const anonymous = await browser.newContext({ baseURL: BASE_URL });
  const outsider = await browser.newContext({ baseURL: BASE_URL });
  try {
    await signUp(page, E2E_USERS.matrixOwner);
    await signUp(await outsider.newPage(), E2E_USERS.matrixOutsider);
    const headers = { origin: BASE_URL };
    const workspaces = await page.request.get("/api/v1/workspaces");
    expect(workspaces.status()).toBe(200);
    const workspaceId = (await workspaces.json()).data.find(
      (workspace: { type: string }) => workspace.type === "PERSONAL",
    ).id as string;
    const team = await page.request.post("/api/v1/workspaces", {
      headers,
      data: { name: teamName, creationKey: randomUUID() },
    });
    expect(team.status()).toBe(201);
    const teamId = (await team.json()).data.id as string;
    const workspacePath = `/api/v1/workspaces/${workspaceId}`;
    const project = await page.request.post(`${workspacePath}/projects`, {
      headers,
      data: { name: projectName, creationKey: randomUUID() },
    });
    expect(project.status()).toBe(201);
    const projectId = (await project.json()).data.id as string;
    const projectPath = `${workspacePath}/projects/${projectId}`;
    const client = await page.request.post(`${workspacePath}/clients`, {
      headers,
      data: { name: clientName },
    });
    expect(client.status()).toBe(201);
    const clientId = (await client.json()).data.id as string;
    const assignment = await page.request.patch(projectPath, {
      headers,
      data: { revision: 0, clientId },
    });
    expect(assignment.status()).toBe(200);
    await seedInvoiceProject(projectId, "2026-01-02", "matrixOwner");
    const task = await page.request.post(`${projectPath}/tasks`, {
      headers,
      data: { title: taskTitle, type: "FEATURE", creationKey: randomUUID() },
    });
    expect(task.status()).toBe(201);
    const taskId = (await task.json()).data.id as string;
    const entry = await page.request.post(`${projectPath}/time-entries`, {
      headers,
      data: {
        creationKey: randomUUID(),
        startsAt: "2026-01-02T09:00:00Z",
        endsAt: "2026-01-02T10:00:00Z",
        billable: true,
      },
    });
    expect(entry.status()).toBe(201);
    const entryId = (await entry.json()).data.id as string;
    const invoice = await page.request.post(`${projectPath}/invoices`, {
      headers,
      data: { clientId, entryIds: [entryId] },
    });
    expect(invoice.status()).toBe(201);
    const invoiceId = (await invoice.json()).data.id as string;
    const feedback = await page.request.post("/api/v1/feedback", {
      headers,
      data: { category: "BUG", message: feedbackMessage },
    });
    expect(feedback.status()).toBe(201);
    const feedbackId = (await feedback.json()).data.id as string;
    const me = await page.request.get("/api/v1/me");
    expect(me.status()).toBe(200);
    const userId = (await me.json()).data.user.id as string;

    const paths = Object.entries(pageAuthorizationMatrix).map(([route, rule]) => ({
      rule,
      path: `/${route.replace(/^\(app\)\//, "")}`
        .replace(
          "[workspaceId]",
          rule === "teamMember" || rule === "teamOwner" ? teamId : workspaceId,
        )
        .replace("[projectId]", projectId)
        .replace("[taskId]", taskId)
        .replace("[entryId]", entryId)
        .replace("[invoiceId]", invoiceId)
        .replace("[feedbackId]", feedbackId)
        .replace("[userId]", userId),
    }));

    for (const { path, rule } of paths) {
      await test.step(`Session boundary: ${path}`, async () => {
        if (rule === "platformAdmin") {
          await expectHidden(anonymous.request, path, true);
          await expectHidden(outsider.request, path, true);
          return;
        }
        const response = await anonymous.request.get(path, options);
        expect(response.status()).toBe(307);
        expect(new URL(response.headers().location!, BASE_URL).pathname).toBe("/sign-in");
        if (rule === "account") {
          await expectVisible(outsider.request, path);
        } else {
          await expectHidden(outsider.request, path, false);
          await expectVisible(page.request, path);
        }
      });
    }

    await test.step("Hidden-page check rejects the successful Team owner page", async () => {
      await expect(
        expectHidden(page.request, `/app/workspaces/${teamId}/members`, false),
      ).rejects.toThrow(notFoundMarker);
    });

    await setE2ePlatformRole("ADMIN", E2E_USERS.matrixOwner.email);
    const adminPaths = paths.filter(({ rule }) => rule === "platformAdmin");
    for (const { path } of adminPaths) {
      await expectVisible(page.request, path);
    }
    await setE2ePlatformRole("USER", E2E_USERS.matrixOwner.email);
    expect(await countSessions(E2E_USERS.matrixOwner.email)).toBeGreaterThan(0);
    for (const { path } of adminPaths) await expectHidden(page.request, path, true);
  } finally {
    await outsider.close();
    await anonymous.close();
  }
});
