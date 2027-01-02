import { enrollDevice, sendObservation } from "./support/enrollment";
import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { herdrBaseline } from "../fixtures/herdr-monitoring";
import { pageAuthorizationMatrix } from "../setup/page-authorization-matrix";
import { BASE_URL, E2E_USERS } from "./support/env";
import { capturedMail, expect, signUp, test } from "./support/fixtures";
import {
  countSessions,
  seedInvoiceProject,
  seedLegacySession,
  setE2ePlatformRole,
  setMatrixTeamMemberRole,
} from "./support/test-db";

const options = { maxRedirects: 0, headers: { accept: "text/html" } };
const projectName = "Matrix private project";
const taskTitle = "Matrix private task";
const clientName = "Matrix private client";
const feedbackMessage = "Matrix private feedback";
const teamName = "Matrix Team";
const teamProjectName = "Matrix Team project";
const teamTaskTitle = "Matrix Team task";
const teamClientName = "Matrix Team client";
const notFoundMarker = "NEXT_HTTP_ERROR_FALLBACK;404";

const privateValues = [
  projectName,
  taskTitle,
  clientName,
  feedbackMessage,
  teamName,
  teamProjectName,
  teamTaskTitle,
  teamClientName,
  E2E_USERS.matrixOwner.name,
  E2E_USERS.matrixOwner.email,
];

async function expectHidden(
  request: APIRequestContext,
  path: string,
  admin: boolean,
  hiddenValues = privateValues,
) {
  const response = await request.get(path, options);
  expect(admin ? [404] : [404, 200], path).toContain(response.status());
  const body = await response.text();
  // Next.js can start streaming the app layout before the page returns notFound().
  if (response.status() === 200) {
    expect(body, path).toContain(notFoundMarker);
  } else {
    expect(body, path).toMatch(/NEXT_HTTP_ERROR_FALLBACK;404|This page does not exist/);
  }
  for (const value of hiddenValues) {
    expect(body, path).not.toContain(value);
  }
}

async function createProjectFixture(
  request: APIRequestContext,
  workspaceId: string,
  names: { projectName: string; clientName: string; taskTitle: string },
) {
  const headers = { origin: BASE_URL };
  const workspacePath = `/api/v1/workspaces/${workspaceId}`;
  const project = await request.post(`${workspacePath}/projects`, {
    headers,
    data: { name: names.projectName, creationKey: randomUUID() },
  });
  expect(project.status()).toBe(201);
  const projectId = (await project.json()).data.id as string;
  const projectPath = `${workspacePath}/projects/${projectId}`;
  const client = await request.post(`${workspacePath}/clients`, {
    headers,
    data: { name: names.clientName },
  });
  expect(client.status()).toBe(201);
  const clientId = (await client.json()).data.id as string;
  const assignment = await request.patch(projectPath, { headers, data: { revision: 0, clientId } });
  expect(assignment.status()).toBe(200);
  await seedInvoiceProject(projectId, "2026-01-02", "matrixOwner");
  const task = await request.post(`${projectPath}/tasks`, {
    headers,
    data: { title: names.taskTitle, type: "FEATURE", creationKey: randomUUID() },
  });
  expect(task.status()).toBe(201);
  const taskId = (await task.json()).data.id as string;
  const entry = await request.post(`${projectPath}/time-entries`, {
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
  const invoice = await request.post(`${projectPath}/invoices`, {
    headers,
    data: { clientId, entryIds: [entryId] },
  });
  expect(invoice.status()).toBe(201);
  const invoiceId = (await invoice.json()).data.id as string;
  const sessionId = await seedLegacySession(workspaceId, projectId);
  return {
    workspaceId,
    clientId,
    projectId,
    taskId,
    entryId,
    invoiceId,
    sessionId,
    deviceId: randomUUID() as string,
    agentSessionId: randomUUID(),
  };
}

function workspacePagePath(
  route: string,
  fixture: Awaited<ReturnType<typeof createProjectFixture>>,
) {
  return `/${route.replace(/^\(app\)\//, "")}`.replace(
    /\[([^\]]+)\]/g,
    (_, field: keyof typeof fixture) => fixture[field],
  );
}

async function expectVisible(request: APIRequestContext, path: string, team?: string) {
  const response = await request.get(path, options);
  let target: string | undefined;
  if (/\/(presence|work-status)$/.test(path)) target = path.replace(/[^/]+$/, "team/sharing");
  else if (/\/projects\/[^/]+\/invoices$/.test(path))
    target = path.replace("/projects/", "/invoices?projectId=").replace(/\/invoices$/, "");
  else if (/\/projects\/[^/]+\/tasks$/.test(path))
    target =
      "/app/tasks?tab=" +
      (team ? "team&team=" + team : "personal") +
      "&project=" +
      path.split("/").at(-2);
  else if (path === "/app/invitations") target = "/app/teams/invitations";
  else if (path.endsWith("/members")) target = path.replace(/members$/, "team");
  if (target) {
    if (response.status() === 307) {
      expect(response.headers().location).toBe(target);
    } else {
      expect(response.status()).toBe(200);
      // The redirect can arrive in an HTML attribute or in a streamed script.
      const body = await response.text();
      expect(body.replaceAll("&amp;", "&")).toContain("NEXT_REDIRECT;replace;" + target + ";307;");
    }
    const list = await request.get(target, options);
    expect(list.status()).toBe(200);
    expect(await list.text()).not.toContain(notFoundMarker);
    return;
  }
  expect(response.status(), path).toBe(200);
  expect(await response.text(), path).not.toContain(notFoundMarker);
}

test("app and admin pages enforce the session boundary", async ({ browser, page }) => {
  const anonymous = await browser.newContext({ baseURL: BASE_URL });
  const outsider = await browser.newContext({ baseURL: BASE_URL });
  try {
    await signUp(page, E2E_USERS.matrixOwner);
    const memberPage = await outsider.newPage();
    await signUp(memberPage, E2E_USERS.matrixOutsider);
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
    const personalFixture = await createProjectFixture(page.request, workspaceId, {
      projectName,
      clientName,
      taskTitle,
    });
    const device = await enrollDevice(page, "/api/v1/workspaces/" + workspaceId + "/herdr-devices");
    personalFixture.deviceId = device.id;
    await sendObservation(device.credential, herdrBaseline([personalFixture.agentSessionId]));
    const { projectId, taskId, entryId, invoiceId, sessionId } = personalFixture;
    const teamFixture = await createProjectFixture(page.request, teamId, {
      projectName: teamProjectName,
      clientName: teamClientName,
      taskTitle: teamTaskTitle,
    });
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
      path: `/${route.replace(/^\(app\)\//, "").replace("/(overview)", "")}`
        .replace(
          "[workspaceId]",
          rule === "teamMember" || rule === "teamOwner" ? teamId : workspaceId,
        )
        .replace("[clientId]", personalFixture.clientId)
        .replace("[projectId]", projectId)
        .replace("[taskId]", taskId)
        .replace("[entryId]", entryId)
        .replace("[deviceId]", personalFixture.deviceId)
        .replace("[agentSessionId]", personalFixture.agentSessionId)
        .replace("[sessionId]", sessionId)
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
        expectHidden(page.request, `/app/workspaces/${teamId}/team/invitations`, false),
      ).rejects.toThrow(notFoundMarker);
    });

    await setE2ePlatformRole("ADMIN", E2E_USERS.matrixOwner.email);
    const adminPaths = paths.filter(({ rule }) => rule === "platformAdmin");
    const off = await browser.newPage({
      baseURL: BASE_URL,
      storageState: await page.context().storageState(),
      javaScriptEnabled: false,
    });
    try {
      expect(adminPaths).toHaveLength(4);
      for (const { path } of adminPaths) {
        await expectVisible(page.request, path);
        expect((await off.goto(path))?.status()).toBe(200);
        await expect(off.getByRole("heading", { level: 1 })).toBeVisible();
        await off.locator(".sidebar-profile summary").press("Enter");
        await expect(off.getByRole("button", { name: "Sign out" })).toBeDisabled();
      }
      await off.goto("/admin");
      await off.getByLabel("Email prefix").fill(E2E_USERS.matrixOwner.email);
      await off.getByRole("button", { name: "Search users" }).click();
      await off.getByRole("link", { name: E2E_USERS.matrixOwner.email }).click();
      await expect(off.getByRole("heading", { level: 1 })).toHaveText(E2E_USERS.matrixOwner.name);
      await off.goto("/admin");
      await off.getByRole("link", { name: "Feedback", exact: true }).click();
      await off.getByRole("link", { name: feedbackMessage }).click();
      await expect(off.getByLabel("Admin note")).toBeVisible();
    } finally {
      await off.close();
    }
    await setE2ePlatformRole("USER", E2E_USERS.matrixOwner.email);
    expect(await countSessions(E2E_USERS.matrixOwner.email)).toBeGreaterThan(0);
    for (const { path } of adminPaths) await expectHidden(page.request, path, true);

    const workspaceRoutes = Object.entries(pageAuthorizationMatrix).filter(([route]) =>
      route.includes("[workspaceId]"),
    );
    await test.step("Team owner access and wrong workspace types", async () => {
      for (const [route, rule] of workspaceRoutes) {
        const teamPath = workspacePagePath(route, teamFixture);
        if (rule === "personalOwner") {
          await expectHidden(page.request, teamPath, false, [teamClientName]);
        } else {
          await expectVisible(page.request, teamPath, teamId);
        }
        if (rule === "teamMember" || rule === "teamOwner") {
          await expectHidden(page.request, workspacePagePath(route, personalFixture), false, [
            teamName,
            teamClientName,
          ]);
        }
      }
    });

    await test.step("Unrelated platform roles cannot read workspace pages", async () => {
      for (const platformRole of ["ADMIN", "USER"] as const) {
        await setE2ePlatformRole(platformRole, E2E_USERS.matrixOutsider.email);
        for (const [route] of workspaceRoutes) {
          await expectHidden(outsider.request, workspacePagePath(route, personalFixture), false);
          await expectHidden(outsider.request, workspacePagePath(route, teamFixture), false);
        }
      }
    });

    await test.step("Nested resource IDs remain bound to the workspace and project", async () => {
      for (const [route] of workspaceRoutes) {
        for (const field of [
          "clientId",
          "projectId",
          "taskId",
          "entryId",
          "invoiceId",
          "sessionId",
        ] as const) {
          if (!route.includes(`[${field}]`)) continue;
          const personalPathFixture =
            field === "projectId"
              ? { ...teamFixture, workspaceId: personalFixture.workspaceId }
              : { ...personalFixture, [field]: teamFixture[field] };
          const teamPathFixture =
            field === "projectId"
              ? { ...personalFixture, workspaceId: teamFixture.workspaceId }
              : { ...teamFixture, [field]: personalFixture[field] };
          await expectHidden(page.request, workspacePagePath(route, personalPathFixture), false, [
            teamProjectName,
            teamTaskTitle,
            teamClientName,
          ]);
          await expectHidden(page.request, workspacePagePath(route, teamPathFixture), false, [
            projectName,
            taskTitle,
            clientName,
          ]);
        }
      }
    });

    await test.step("Team membership grants shared page access until removal", async () => {
      const emailVerification = "/api/v1/account/email-verification";
      expect(
        (
          await outsider.request.post(emailVerification, { headers, data: { action: "request" } })
        ).status(),
      ).toBe(200);
      const code = await capturedMail("invitation", E2E_USERS.matrixOutsider.email);
      expect(
        (
          await outsider.request.post(emailVerification, {
            headers,
            data: { action: "confirm", code },
          })
        ).status(),
      ).toBe(200);
      const invitation = await page.request.post(`/api/v1/workspaces/${teamId}/invitations`, {
        headers,
        data: { email: E2E_USERS.matrixOutsider.email },
      });
      expect(invitation.status()).toBe(201);
      const invitationId = (await invitation.json()).data.id as string;
      const accepted = await outsider.request.post("/api/v1/team-invitations", {
        headers,
        data: { invitationId },
      });
      expect(accepted.status()).toBe(200);
      for (const [route, rule] of workspaceRoutes) {
        const path = workspacePagePath(route, teamFixture);
        if (rule === "member" || rule === "teamMember") {
          await expectVisible(outsider.request, path, teamId);
        } else {
          await expectHidden(outsider.request, path, false, [teamClientName]);
        }
      }
      await setMatrixTeamMemberRole(teamId, "ADMIN");
      await expectVisible(outsider.request, `/app/workspaces/${teamId}/settings`);
      await memberPage.goto(`/app/workspaces/${teamId}/projects`);
      await memberPage.locator("aside summary").first().click();
      const settings = memberPage.getByRole("link", { name: "Workspace settings" });
      const finances = memberPage.getByRole("link", { name: "Finances" });
      await expectHidden(outsider.request, `/app/workspaces/${teamId}/finances`, false, [
        teamClientName,
      ]);
      await expectHidden(
        outsider.request,
        `/app/workspaces/${teamId}/development-cost-report`,
        false,
        [teamProjectName, "Download CSV"],
      );
      const detail = "projects/" + teamFixture.projectId + "/invoices/" + teamFixture.invoiceId;
      for (const path of [
        detail,
        detail + "/print",
        "projects/" + teamFixture.projectId + "/invoices",
        "projects/" + teamFixture.projectId + "/invoices/new",
        "clients",
        "clients/" + teamFixture.clientId,
        "budgets",
        "invoices",
      ]) {
        await expectHidden(outsider.request, "/app/workspaces/" + teamId + "/" + path, false, [
          teamProjectName,
          teamClientName,
        ]);
      }
      await expect(settings).toBeVisible();
      await expect(finances).toHaveCount(0);
      await expect(settings).toHaveAttribute("href", `/app/workspaces/${teamId}/settings`);
      await setMatrixTeamMemberRole(teamId, "MEMBER");
      await memberPage.reload();
      await expect(
        memberPage.getByRole("navigation", { name: "Workspace navigation" }),
      ).toBeVisible();
      await memberPage.locator("aside summary").first().click();
      await expect(settings).toHaveCount(0);
      await expect(finances).toHaveCount(0);
      const membersPath = `/api/v1/workspaces/${teamId}/members`;
      const roster = await page.request.get(membersPath);
      expect(roster.status()).toBe(200);
      const member = (await roster.json()).data.find(
        (item: { name: string }) => item.name === E2E_USERS.matrixOutsider.name,
      );
      expect(member).toMatchObject({ role: "MEMBER" });
      const removed = await page.request.delete(membersPath, {
        headers,
        data: { userId: member.userId, membershipVersion: member.membershipVersion },
      });
      expect(removed.status()).toBe(200);
      for (const [route] of workspaceRoutes) {
        await expectHidden(outsider.request, workspacePagePath(route, teamFixture), false);
      }
      for (const { path, rule } of paths) {
        if (rule === "account") await expectVisible(outsider.request, path);
      }
    });
  } finally {
    await outsider.close();
    await anonymous.close();
  }
});
