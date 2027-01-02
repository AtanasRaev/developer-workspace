import { menuItem } from "./frame";
import { randomUUID } from "node:crypto";
import type { Browser, Page, Route } from "@playwright/test";
import { herdrBaseline, herdrSignal } from "../../fixtures/herdr-monitoring";
import { BASE_URL, E2E_PASSWORD, E2E_USERS } from "./env";
import { enrollDevice, sendObservation } from "./enrollment";
import { expect } from "./fixtures";
import { seed } from "./finance";
import { editProject, newProject } from "./new-project";
import { personal, team } from "./project-pages";
import {
  deleteE2eUsers,
  seedLegacySession,
  seedAlertEvents,
  seedBranchAttachment,
  seedGitHubRepository,
  setE2ePlatformRole,
  withTestDatabase,
} from "./test-db";

const privateFeedback = "Private message from the second account";
const first = E2E_USERS.teamPageOwner,
  next = E2E_USERS.teamPageMember;
export const cleanAccounts = () => deleteE2eUsers([first.email, next.email]);

export async function prepareAccounts(browser: Browser) {
  await cleanAccounts();
  const page = await browser.newPage({ baseURL: BASE_URL });
  try {
    const p = await personal(page);
    const t = await team(browser);
    const saved = await t.guest.request.post("/api/v1/feedback", {
      headers: { origin: BASE_URL },
      data: { category: "IDEA", message: privateFeedback, submissionId: randomUUID() },
    });
    expect(saved.status()).toBe(201);
    const memberCookies = await t.guest.context().cookies();
    await t.guest.close();
    const owner: string = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
    for (const user of [first, next]) await setE2ePlatformRole("ADMIN", user.email);
    const feedback = await page.request.post("/api/v1/feedback", {
      headers: { origin: BASE_URL },
      data: { category: "IDEA", message: "Show invoice totals", submissionId: randomUUID() },
    });
    expect(feedback.status()).toBe(201);
    const session = await seedLegacySession(p.workspaceId, p.id);
    const finance = await seed(p.workspaceId);
    const { draft, invoice, taskId, entry } = await withTestDatabase(async (db) => {
      const id = async (sql: string, project: string) =>
        (await db.query<{ id: string }>(sql, [project])).rows[0]!.id;
      return {
        taskId: await id(
          'SELECT id FROM "Task" WHERE "projectId"=$1 AND title=\'Check sign-in\'',
          t.id,
        ),
        invoice: await id(
          'SELECT id FROM "Invoice" WHERE "projectId"=$1 AND number=1',
          finance.project,
        ),
        draft: await id(
          'SELECT id FROM "Invoice" WHERE "projectId"=$1 AND number IS NULL',
          finance.project,
        ),
        entry: await id('SELECT id FROM "TimeEntry" WHERE "projectId"=$1', finance.project),
      };
    });
    await seedGitHubRepository(t.id, true, "teamPageOwner");
    await seedBranchAttachment(t.id, { taskId }, "release", "a".repeat(40), "teamPageOwner");
    const device = await enrollDevice(page, p.api + "/herdr-devices", "North station");
    const base = herdrBaseline([randomUUID(), randomUUID()], new Date().toISOString());
    await sendObservation(device.credential, base);
    await sendObservation(device.credential, herdrSignal(base, 1));
    await seedAlertEvents(device.id, new Date());
    const live = p.root + "/herdr-monitoring";
    const agent = live + "/agents/" + device.id + "/" + base.observations[0]!.agentSessionId;
    const project = p.root + "/projects/" + finance.project;
    return {
      cookies: await page.context().cookies(),
      name: first.name,
      memberCookies,
      owner,
      member: t.target.userId,
      feedback: "/admin/feedback/" + (await feedback.json()).data.id,
      root: p.root,
      finance: project,
      project: p.path,
      team: t.root,
      shared: t.path,
      task: t.path + "/tasks/" + taskId,
      live,
      agent,
      session: p.path + "/sessions/" + session,
      client: p.root + "/clients/" + finance.client,
      entry: project + "/time-entries/" + entry,
      draft: project + "/invoices/" + draft,
      invoice: project + "/invoices/" + invoice,
    };
  } finally {
    await page.close();
  }
}
export type Accounts = Awaited<ReturnType<typeof prepareAccounts>>;

// Hash rows in PostgreSQL so that session tokens never enter test output.
async function snapshot() {
  return withTestDatabase(async (db) => {
    const { rows } = await db.query<{
      name: string;
    }>(`SELECT quote_ident(tablename) AS name FROM pg_tables
      WHERE schemaname='public' AND tablename NOT IN ('RateLimit','_prisma_migrations')`);
    return (
      await db.query(
        rows
          .map(
            ({ name }) =>
              `SELECT '${name}' AS name,md5(string_agg(md5(r::text),'' ORDER BY md5(r::text))) AS state FROM ${name} r`,
          )
          .join(" UNION ALL ") + " ORDER BY name",
      )
    ).rows;
  });
}

async function changeAccount(tab: Page, email: string) {
  const ok = await tab.evaluate(
    async (data) =>
      (
        await fetch("/api/auth/sign-in/email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(data),
        })
      ).ok,
    { email, password: E2E_PASSWORD },
  );
  expect(ok).toBe(true);
  return (await (await tab.request.get("/api/v1/me")).json()).data.user.id;
}

type Row = {
  name: string;
  path: (data: Accounts) => string;
  match?: RegExp;
  loseFirstReply?: boolean;

  start?: (page: Page, data: Accounts) => Promise<void>;
};

export async function switchDuringRequest(page: Page, data: Accounts, row: Row) {
  await page.context().addCookies(data.cookies);
  const tab = await page.context().newPage();
  await tab.goto("/beta");
  await page.bringToFront();
  let before: Awaited<ReturnType<typeof snapshot>>;
  let failure: unknown;
  let done = false;
  await page.exposeFunction("switchBeforeSend", async (account: string | null) => {
    try {
      expect(account).toBe(data.owner);
      await watchDocument(page);
      expect(await changeAccount(tab, next.email)).toBe(data.member);
      await withTestDatabase(async (db) => {
        const result = await db.query(
          `UPDATE "Session" SET "expiresAt"=now()+interval '5 days' WHERE "userId"=$1`,
          [data.member],
        );
        expect(result.rowCount).toBeGreaterThan(0);
      });
      before = await snapshot();
      return true;
    } catch (error) {
      failure = error;
      done = true;
      return false;
    }
  });
  await page.exposeFunction(
    "checkAfterSend",
    async (status: number, body: unknown, account: string | null) => {
      try {
        expect(account).toBe(data.owner);
        expect(status).toBe(401);
        expect(body).toMatchObject({
          error: { code: "UNAUTHENTICATED", details: [{ path: [], code: "account_changed" }] },
        });
        expect(JSON.stringify(body)).not.toContain(data.member);
        expect(await snapshot()).toEqual(before);
      } catch (error) {
        failure = error;
      } finally {
        done = true;
      }
    },
  );
  // Stop before native fetch selects the cookies. Playwright routing starts too late.
  await page.addInitScript(
    ({ pattern, loseFirstReply }) => {
      if (sessionStorage.getItem("switched")) return;
      const hooks = window as unknown as {
        switchBeforeSend: (account: string | null) => Promise<boolean>;
        checkAfterSend: (status: number, body: unknown, account: string | null) => Promise<void>;
      };
      const original = window.fetch;
      const match = new RegExp(pattern);
      let held = false;
      let firstBody: BodyInit | null | undefined;
      window.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, location.href);
        if (!url.pathname.startsWith("/api/v1/")) return original(input, init);
        if (held) return new Promise<Response>(() => {});
        if (!match.test((init?.method ?? "GET") + " " + url.pathname)) return original(input, init);
        if (loseFirstReply && !firstBody) {
          const saved = await original(input, init);
          if (saved.status !== 201 || !init?.body) throw new Error("Missing first save");
          firstBody = init.body;
          throw new TypeError("Lost reply");
        }
        if (loseFirstReply && firstBody !== init?.body)
          throw new Error("Retry changed the request");
        held = true;
        sessionStorage.setItem("switched", "true");
        const account = new Headers(init?.headers).get("x-expected-user-id");
        if (!(await hooks.switchBeforeSend(account))) throw new Error("Missing page account");
        const response = await original(input, init);
        await hooks.checkAfterSend(
          response.status,
          await response
            .clone()
            .json()
            .catch(() => null),
          account,
        );
        return response;
      };
    },
    { pattern: (row.match ?? /^GET \/api\/v1\/me$/).source, loseFirstReply: row.loseFirstReply },
  );
  await page.goto(row.path(data));
  await row.start?.(page, data);
  await expect.poll(() => done, { timeout: 12000, message: row.name }).toBe(true);
  if (failure) throw failure;

  await expect
    .poll(
      () =>
        page
          .evaluate((owner) => {
            const account = document.getElementById("page-account")?.dataset.userId;
            const main = document.querySelector("main");
            return (
              !!main && (account !== owner || main.innerText.startsWith("Your session ended."))
            );
          }, data.owner)
          .catch(() => false),
      { message: row.name },
    )
    .toBe(true);
  await expectCleared(page, data.owner);
  if (row.name === "project settings") {
    await expect(page.getByLabel("Budget amount")).toHaveCount(0);
  }
}

const press = (p: Page, name: string) => p.getByRole("button", { name, exact: true }).click();
const fill = (p: Page, label: string, value: string) =>
  p.getByLabel(label, { exact: true }).fill(value);
const settings = (d: Accounts) => d.project + "/settings";
const saveClient = {
  path: (d: Accounts) => d.root + "/clients",
  start: async (p: Page) => {
    await p.locator("summary").filter({ hasText: "New client" }).click();
    await fill(p, "New client name", "New client");
    await press(p, "Create client");
  },
};
const saveBudget = {
  path: (d: Accounts) => d.root + "/budgets",
  start: async (p: Page) => {
    await press(p, "Set budget for Coastal survey");
    await fill(p, "Budget amount", "100");
    await press(p, "Save budget");
  },
};
const discardInvoice = {
  path: (d: Accounts) => d.draft,
  start: async (p: Page) => {
    await press(p, "Discard draft");
    await press(p, "Confirm discard");
  },
};
export const writes: Row[] = [
  {
    name: "create project",
    match: /^POST .*\/projects$/,
    path: (d) => d.root + "/projects",
    start: async (p) => {
      await newProject(p);
      await fill(p, "Project name", "New project");
      await press(p, "Create project");
    },
  },
  {
    name: "edit project",
    match: /^PATCH .*\/projects\/[^/]+$/,
    path: settings,
    start: async (p) => {
      await editProject(p);
      await fill(p, "Project name", "Edited project");
      await press(p, "Save changes");
    },
  },
  {
    name: "hourly rate",
    match: /^POST .*\/rates$/,
    path: settings,
    start: async (p) => {
      await fill(p, "Hourly rate", "12");
      await press(p, "Save rate");
    },
  },
  { ...saveBudget, name: "budget", match: /^PATCH .*\/projects\/[^/]+$/ },
  { ...saveClient, name: "client", match: /^POST .*\/clients$/ },
  {
    name: "invoice",
    match: /^DELETE .*\/invoices\/[^/]+$/,
    ...discardInvoice,
  },
  {
    name: "payment",
    match: /^POST .*\/payments$/,
    path: (d) => d.invoice,
    start: async (p) => {
      await press(p, "Record payment");
      await fill(p, "Amount (EUR)", "1");
      await press(p, "Confirm payment");
    },
  },
  {
    name: "task status",
    match: /^PATCH .*\/tasks\/[^/]+$/,
    path: (d) => d.task,
    start: async (p) => {
      await p.getByLabel("Status", { exact: true }).selectOption("DONE");
      await press(p, "Save task");
    },
  },
  {
    name: "manual time",
    match: /^POST .*\/time-entries$/,
    path: (d) => d.project + "/time-entries",
    start: async (p) => {
      await fill(p, "Start", "2024-01-05 23:59:58");
      await fill(p, "End", "2024-01-06 00:01");
      await press(p, "Create time entry");
    },
  },
  {
    name: "timer",
    match: /^PATCH .*\/timer$/,
    path: (d) => d.project,
    start: (p) => press(p, "Start timer"),
  },
  {
    name: "manual link",
    match: /^POST .*\/repository-links$/,
    path: settings,
    start: async (p) => {
      await fill(p, "GitHub URL", "https://github.com/Synthetic/Manual");
      await press(p, "Add link");
    },
  },
  {
    name: "attachment",
    match: /^DELETE .*\/github-attachments\/[^/]+$/,
    path: (d) => d.task,
    start: async (p) => {
      await press(p, "Remove attachment");
      const confirm = p.getByRole("button", { name: "Confirm remove" });
      if (await confirm.isVisible()) await confirm.click();
    },
  },
  {
    name: "GitHub connection",
    match: /^POST .*\/github-repository$/,
    path: (d) => d.shared + "/github",
    start: async (p) => {
      await press(p, "Disconnect");
      await press(p, "Confirm disconnect");
    },
  },
  {
    name: "device",
    match: /^POST .*\/herdr-devices$/,
    path: (d) => d.root + "/herdr-devices",
    start: (p) => press(p, "Enroll device"),
  },
  {
    name: "agent name",
    match: /^POST .*\/herdr-profiles$/,
    path: (d) => d.live + "/names",
    start: async (p) => {
      await press(p, "New name");
      await fill(p, "Name", "Nova");
      await p.getByRole("combobox", { name: "Role", exact: true }).selectOption("WORKER");
      await press(p, "Save name");
    },
  },
  {
    name: "alerts",
    match: /^PUT .*\/herdr-alerts\/read$/,
    path: (d) => d.live + "/alerts",
    start: (p) => press(p, "Mark all as read"),
  },
  {
    name: "agent link",
    match: /^POST .*\/herdr-monitoring\/associations$/,
    path: (d) => d.agent,
    start: async (p, d) => {
      await fill(p, "Find target", "Coast");
      await press(p, "Search");
      await p
        .getByRole("combobox", { name: "Target", exact: true })
        .selectOption(d.project.split("/").at(-1)!);
      await press(p, "Link agent session");
    },
  },
  {
    name: "Team",
    match: /^POST .*\/workspaces$/,
    path: () => "/app/teams",
    start: async (p) => {
      await fill(p, "Team workspace name", "Studio");
      await press(p, "Create team workspace");
    },
  },
  {
    name: "invitation",
    match: /^POST .*\/invitations$/,
    path: (d) => d.team + "/team/invitations",
    start: async (p) => {
      await press(p, "Invite member");
      await fill(p, "Invitee email", E2E_USERS.invitationGuest.email);
      await p.getByRole("dialog").getByRole("button", { name: "Invite member" }).click();
    },
  },
  {
    name: "sharing",
    match: /^PATCH .*\/presence$/,
    path: (d) => d.team + "/team/sharing",
    start: (p) => p.getByRole("switch", { name: "Share online presence" }).click(),
  },
  {
    name: "preferences",
    match: /^PATCH .*\/me\/preferences$/,
    path: () => "/app/settings?tab=preferences",
    start: (p) => press(p, "Dark"),
  },
  {
    name: "account",
    match: /^PATCH .*\/me$/,
    path: () => "/app/settings",
    start: async (p) => {
      await fill(p, "Display name", "Edited account");
      await press(p, "Save changes");
    },
  },
  {
    name: "feedback",
    match: /^POST .*\/feedback$/,
    path: () => "/app",
    start: async (p) => {
      await (await menuItem(p, "Send feedback")).press("Enter");
      await p.getByRole("dialog").getByLabel("Message").fill("Feedback from the first account");
      await press(p, "Send");
    },
  },
  {
    name: "onboarding",
    match: /^PATCH .*\/account\/onboarding$/,
    path: () => "/app",
    start: (p) => press(p, "Hide checklist"),
  },
  {
    name: "retry a saved link",
    match: /^POST .*\/repository-links$/,
    path: settings,
    loseFirstReply: true,
    start: async (p) => {
      await fill(p, "GitHub URL", "https://github.com/Synthetic/Retry");
      await press(p, "Add link");
      await press(p, "Retry add");
    },
  },
  {
    name: "admin feedback",
    match: /^PATCH .*\/admin\/feedback\/[^/]+$/,
    path: (d) => d.feedback,
    start: async (p) => {
      await fill(p, "Admin note", "Check totals");
      await press(p, "Save feedback");
    },
  },
  {
    name: "admin plan",
    match: /^POST .*\/grants$/,
    path: (d) => "/admin/users/" + d.member,
    start: async (p) => {
      await fill(p, "Reason", "Beta access");
      await press(p, "Grant plan");
    },
  },
];

// Server-rendered views check the session on load. For client lists hold the
// data request itself, including searches that use POST.
const search = (p: Page) => p.getByRole("main").getByRole("searchbox").fill("Coast");
export const reads: Row[] = [
  { ...saveBudget, name: "budget figures", match: /GET .*\/project-budgets$/ },
  { ...saveClient, name: "client figures", match: /GET .*\/client-totals$/ },
  { name: "home", path: () => "/app" },
  { name: "Overview work history", path: () => "/app", match: /POST .*\/work-history\/search$/ },
  { name: "Overview agent history", path: () => "/app", match: /GET .*\/herdr-history$/ },
  { name: "Overview daily work", path: () => "/app", match: /GET .*\/daily-work$/ },
  {
    name: "workspace menu",
    path: () => "/app/settings",
    match: /GET .*\/workspaces$/,
    start: (p) => p.locator('aside summary[aria-label^="Switch workspace"]').click(),
  },
  { name: "feedback", path: () => "/app/settings/feedback" },
  { name: "settings", path: () => "/app/settings" },
  { name: "teams", path: () => "/app/teams" },
  { name: "incoming invitations", path: () => "/app/teams/invitations" },
  { name: "tasks", path: () => "/app/tasks", match: /POST .*\/tasks\/search$/, start: search },
  {
    name: "projects",
    path: (d) => d.root + "/projects",
    match: /POST .*\/projects\/search$/,
    start: search,
  },
  {
    name: "invoice search",
    path: (d) => d.root + "/invoices",
    match: /POST .*\/invoices\/search$/,
    start: search,
  },
  {
    name: "work history",
    path: (d) => d.root + "/time",
    match: /POST .*\/work-history\/search$/,
    start: search,
  },
  { name: "team overview", path: (d) => d.team + "/team", match: /GET .*\/team-overview$/ },
  { name: "client", path: (d) => d.client },
  { name: "entry", path: (d) => d.entry },
  { name: "session", path: (d) => d.session },
  { name: "task", path: (d) => d.task },
  {
    name: "invoice",
    ...discardInvoice,
    match: /GET .*\/invoices\/[^/]+$/,
  },
  {
    name: "prepare invoice",
    path: (d) => d.finance + "/invoices/new",
    match: /GET .*\/eligible-entries$/,
    start: async (p) => {
      await press(p, "Select all EUR");
      await press(p, "Create draft");
    },
  },
  {
    name: "timesheet",
    path: (d) => d.root + "/time?view=week",
    match: /GET .*\/timesheet\.csv$/,
    start: async (p) => {
      await p.locator("#timesheet-start").fill("2025-03-01");
      await p.locator("#timesheet-end").fill("2025-03-31");
      await press(p, "Download CSV");
    },
  },
  {
    name: "cost report CSV",
    path: (d) => d.root + "/development-cost-report?month=2025-03",
    match: /GET .*\/development-cost-report\.csv$/,
    start: (p) => press(p, "Download CSV"),
  },
  {
    name: "invoice CSV",
    path: (d) => d.root + "/invoices",
    match: /POST .*\/invoices\/search\.csv$/,
    start: (p) => press(p, "Download CSV"),
  },
  { name: "invoice print", path: (d) => d.invoice + "/print" },
  { name: "agent", path: (d) => d.agent, match: /GET .*\/herdr-monitoring\/targets$/ },
  {
    name: "export",
    path: () => "/app/settings?tab=data",
    match: /GET .*\/export.zip$/,
    start: (p) => p.getByRole("link", { name: "Download personal export" }).click(),
  },
  {
    name: "agent devices",
    path: (d) => d.root + "/herdr-devices",
    match: /GET .*\/herdr-devices$/,
    start: (p) => press(p, "Refresh"),
  },
  {
    name: "monitoring",
    path: (d) => d.live,
    match: /GET .*\/herdr-monitoring$/,
    start: (p) => press(p, "Refresh observations"),
  },
  {
    name: "names",
    path: (d) => d.live + "/names",
    match: /GET .*\/herdr-profiles$/,
    start: (p) => press(p, "Refresh"),
  },
  { name: "sharing", path: (d) => d.team + "/team/sharing", match: /GET .*\/presence$/ },
  { name: "overview", path: (d) => d.project, match: /GET .*\/timer$/ },
  {
    name: "project settings",
    path: settings,
    match: /GET .*\/projects\/[^/]+$/,
    start: (p) => press(p, "Edit project"),
  },
  { name: "GitHub", path: (d) => d.shared + "/github", match: /GET .*\/github-repository$/ },
  ...[
    "settings",
    "finances",
    "herdr-monitoring/history",
    "herdr-monitoring/alerts",
    "time/new",
    "development-cost-report",
  ].map((name) => ({ name: "workspace " + name, path: (d: Accounts) => d.root + "/" + name })),
  {
    name: "Team invitations",
    path: (d) => d.team + "/team/invitations",
    match: /GET .*\/team-overview$/,
  },
  {
    name: "Team management",
    path: (d) => d.team + "/team/management",
    match: /GET .*\/workspaces\/[^/]+$/,
    start: (p) => press(p, "Rename Team"),
  },
  ...["time-entries", "reports"].map((name) => ({
    name: "project " + name,
    path: (d: Accounts) => d.project + "/" + name,
  })),
];

const myFeedback = "/app/settings/feedback";
const draft = "Private draft from the first account";

async function openFeedback(page: Page) {
  await (await menuItem(page, "Send feedback")).press("Enter");
  await page.getByRole("dialog").getByLabel("Message").fill(draft);
}

// Keep the response out of the browser until the test releases it.
async function hold(page: Page, url: string) {
  let pending: Route | undefined;
  // Keep interception active while the browser cancels the previous request.
  await page.route(url, (route) => {
    if (pending) return route.continue();
    pending = route;
  });
  return async () => {
    await expect.poll(() => !!pending, { message: url, timeout: 10000 }).toBe(true);
    return pending!;
  };
}

async function switchBeforeReply(
  pending: () => Promise<Route>,
  switchAccount: () => Promise<void>,
) {
  const request = await pending();
  const response = await request.fetch();
  expect(response.ok()).toBe(true);
  await switchAccount();
  await request.fulfill({ response });
}

type Refresh = {
  name: string;
  path: (data: Accounts) => string;
  privateText?: string;
  start: (page: Page, switchAccount: () => Promise<void>, data: Accounts) => Promise<void>;
};

async function preferences(userId: string) {
  return withTestDatabase(
    async (db) =>
      (await db.query('SELECT 1 FROM "UserPreferences" WHERE "userId"=$1', [userId])).rowCount,
  );
}

export const refreshes: Refresh[] = [
  {
    name: "Escape during a refused feedback submission",
    path: () => myFeedback,
    privateText: privateFeedback,
    start: async (page, switchAccount, data) => {
      await openFeedback(page);
      await switchAccount();
      await withTestDatabase(async (db) => {
        const deleted = await db.query('DELETE FROM "UserPreferences" WHERE "userId"=$1', [
          data.member,
        ]);
        expect(deleted.rowCount).toBe(1);
      });
      const pending = await hold(page, "**/api/v1/feedback");
      await press(page, "Send");
      const post = await pending();
      const refused = await post.fetch();
      expect(refused.status()).toBe(401);
      expect((await refused.json()).error.details[0].code).toBe("account_changed");
      expect(await preferences(data.member)).toBe(0);
      const aborted = page.waitForEvent("requestfailed", (request) => request === post.request());
      await page.keyboard.press("Escape");
      expect((await aborted).failure()?.errorText).toBe("net::ERR_ABORTED");
      await post.abort();
    },
  },
  {
    name: "display name change",
    path: () => "/app/settings",
    privateText: next.email,
    start: async (page, switchAccount) => {
      await fill(page, "Display name", "Updated profile");
      const pending = await hold(page, "**/api/v1/me");
      await press(page, "Save changes");
      await switchBeforeReply(pending, switchAccount);
    },
  },
  {
    name: "closing the attachment dialog",
    path: (data) => data.task,
    start: async (page, switchAccount) => {
      await press(page, "Remove attachment");
      await press(page, "Confirm remove");
      await expect(page.getByRole("dialog").getByRole("status")).toHaveText("Link removed.");
      await switchAccount();
      await press(page, "Close");
    },
  },
  {
    name: "automatic Team update after a rename",
    path: (data) => data.team + "/team",
    start: async (page, switchAccount) => {
      await expect(page.getByRole("row").filter({ hasText: next.name })).toBeVisible();
      const pending = await hold(page, "**/team-overview?*");
      const changed = await page.request.patch("/api/v1/me", {
        headers: { origin: BASE_URL },
        data: { name: "New Team name" },
      });
      expect(changed.ok()).toBe(true);
      await switchBeforeReply(pending, switchAccount);
    },
  },
  {
    name: "admin plan grant",
    path: (data) => "/admin/users/" + data.owner,
    start: async (page, switchAccount) => {
      await fill(page, "Reason", "Plan for the first account");
      const pending = await hold(page, "**/grants");
      await press(page, "Grant plan");
      await switchBeforeReply(pending, switchAccount);
    },
  },
];

// Keep the first response in React's hidden streaming block, outside the
// account frame, until the browser discards this document.
async function streamFeedback(page: Page) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("revealHeld")) return;
    sessionStorage.setItem("revealHeld", "yes");
    Object.defineProperty(window, "$RV", {
      configurable: true,
      get: () => () => {},
      set: () => {},
    });
  });
  await withTestDatabase(async (db) => {
    await db.query("BEGIN");
    await db.query('LOCK TABLE "Feedback" IN ACCESS EXCLUSIVE MODE');
    const loaded = page.goto(myFeedback);
    try {
      await expect
        .poll(async () => {
          const locks = await db.query(
            `SELECT 1 FROM pg_locks WHERE relation='"Feedback"'::regclass AND NOT granted`,
          );
          return locks.rowCount;
        })
        .toBeGreaterThan(0);
    } finally {
      await db.query("ROLLBACK");
    }
    await loaded;
  });
}

export async function switchDuringRefresh(page: Page, data: Accounts, row: Refresh) {
  await page.context().addCookies(data.cookies);
  const tab = await page.context().newPage();
  await tab.goto("/beta");
  await page.bringToFront();
  const path = row.path(data);
  if (path === myFeedback) await streamFeedback(page);
  else await page.goto(path);
  await expect(page.locator("#feedback-trigger")).toBeEnabled();
  const marker = page.locator("#page-account");
  await expect(marker).toHaveAttribute("data-user-id", data.owner);
  // Finish the initial status read before switching cookies. Otherwise that read
  // can detect the new account and reload before the held navigation response.
  if (path !== myFeedback)
    await expect(page.locator(".connection-status")).not.toContainText("Checking");
  const refresh = await hold(page, path + "?_rsc=*");
  let received = false;
  page.on("response", (response) => {
    if (response.request().headers().rsc === "1" && new URL(response.url()).pathname === path)
      received = true;
  });
  let reloads = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest()) reloads++;
  });
  const text = row.privateText ?? next.name;
  // Both names can occur in the Team table. Only one belongs in the profile.
  const selector = row.privateText ? "body" : ".sidebar-profile";
  await page.evaluate(
    ({ selector, text }) => {
      window.addEventListener("beforeunload", () => {
        const remains = document.querySelector(
          "#page-account, main, aside, dialog, body script:not([src])",
        );
        sessionStorage.setItem("oldPage", remains ? "private" : "cleared");
      });
      // Record short-lived changes too, including nodes removed before the next paint.
      const observer = new MutationObserver((records) => {
        if (
          document.querySelector(selector)?.textContent?.includes(text) ||
          records.some((record) => {
            if (selector !== "body" && !record.target.parentElement?.closest(selector))
              return false;
            return (
              record.oldValue?.includes(text) ||
              Array.from(record.addedNodes).some((node) => node.textContent?.includes(text))
            );
          })
        )
          sessionStorage.setItem("mixedAccounts", "yes");
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterDataOldValue: true,
      });
    },
    { selector, text },
  );
  await row.start(
    page,
    async () => {
      expect(await changeAccount(tab, next.email)).toBe(data.member);
    },
    data,
  );
  const request = await refresh();
  expect(request.request().headers().rsc).toBe("1");
  const response = await request.fetch();
  expect(await response.text()).toContain(text);
  if (path === myFeedback) expect(await preferences(data.member)).toBe(1);
  await expect(marker).toHaveAttribute("data-user-id", data.owner);
  await expect(page.locator(selector)).not.toContainText(text);
  if (path === myFeedback)
    await expect(page.locator('body > div[hidden][id^="S:"] main')).toContainText(
      "Show invoice totals",
    );
  expect(received).toBe(false);
  await request.fulfill({ response });
  await expect(marker).toHaveAttribute("data-user-id", data.member);
  expect(reloads).toBe(1);
  expect(await page.evaluate(() => sessionStorage.getItem("mixedAccounts"))).toBeNull();
  expect(await page.evaluate(() => sessionStorage.getItem("oldPage"))).toBe("cleared");
  await expect(page.locator(selector)).toContainText(text);
  if (path === myFeedback) {
    await expect(page.getByText(privateFeedback)).toBeVisible();
    await expect(page.getByText("Show invoice totals")).toHaveCount(0);
    await (await menuItem(page, "Send feedback")).press("Enter");
    await expect(page.getByRole("dialog").getByLabel("Message")).toHaveValue("");
  }
}

export async function sameAccount(page: Page, data: Accounts) {
  await page.context().addCookies(data.cookies);
  await page.goto("/app/settings");
  await openFeedback(page);
  await page.keyboard.press("Escape");
  const tab = await page.context().newPage();
  await tab.goto("/beta");
  expect(
    await tab.evaluate(
      async () =>
        (
          await fetch("/api/auth/sign-out", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          })
        ).ok,
    ),
  ).toBe(true);
  expect(await changeAccount(tab, first.email)).toBe(data.owner);
  await page.bringToFront();
  await fill(page, "Display name", "Same account");
  await press(page, "Save changes");
  await expect(page.getByText("Display name saved.")).toBeVisible();
  await expect(page.locator(".sidebar-profile")).toContainText("Same account");
  await (await menuItem(page, "Send feedback")).press("Enter");
  await expect(page.getByRole("dialog").getByLabel("Message")).toHaveValue(draft);
  await page.keyboard.press("Escape");
  await withTestDatabase(async (db) => {
    await db.query(`UPDATE "Session" SET "expiresAt"=now()+interval '5 days' WHERE "userId"=$1`, [
      data.owner,
    ]);
  });
  const renewal = page.waitForResponse("/api/v1/me");
  await page.goto(data.project);
  const refreshed = await renewal;
  expect(refreshed.request().headers()["x-expected-user-id"]).toBe(data.owner);
  expect(await refreshed.headerValue("set-cookie")).toBeTruthy();
  await page.goBack();
  await expect(page.getByLabel("Display name")).toHaveValue("Same account");
  await page.goForward();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Coastal survey");
  await page.locator('aside summary[aria-label^="Switch workspace"]').click();
  await page.getByRole("link", { name: /Atlas Studio Team · Owner/ }).click();
  await expect(page).toHaveURL(data.team + "/projects");
  const results = page.waitForResponse(/projects\/search$/);
  await search(page);
  const response = await results;
  expect(response.request().headers()["x-expected-user-id"]).toBe(data.owner);
  expect(response.status()).toBe(200);
}

// One copy of each address from the request table, including read-only pages.
export function privatePages(data: Accounts) {
  return new Set([
    ...[...reads, ...writes, ...refreshes].map((row) => row.path(data)),
    "/app/settings?tab=security",
    "/admin?emailPrefix=private-prefix",
    "/admin/feedback",
    data.project + "/tasks",
    data.shared + "/github?view=commits&branch=private-topic",
    data.finance + "/invoices",
  ]);
}

export async function watchDocument(page: Page, privateText?: string) {
  await page.evaluate(
    ({ nextName, privateText }) => {
      sessionStorage.removeItem("mixed");
      sessionStorage.removeItem("oldFrame");
      new MutationObserver((records) => {
        if (
          document.querySelector(".sidebar-profile")?.textContent?.includes(nextName) ||
          records.some(
            (record) =>
              (record.target.parentElement?.closest(".sidebar-profile") &&
                record.oldValue?.includes(nextName)) ||
              (privateText &&
                (record.oldValue?.includes(privateText) ||
                  Array.from(record.addedNodes).some((node) =>
                    node.textContent?.includes(privateText),
                  ))),
          )
        )
          sessionStorage.setItem("mixed", "yes");
      }).observe(document.body, { subtree: true, childList: true, characterDataOldValue: true });
      window.addEventListener(
        "beforeunload",
        () => {
          const privateNodes = document.querySelector(
            "#page-account,main,aside,dialog,body script:not([src])",
          );
          sessionStorage.setItem("oldFrame", privateNodes?.tagName ?? "clear");
        },
        { once: true },
      );
    },
    { nextName: next.name, privateText },
  );
}

export async function expectCleared(page: Page, owner: string) {
  await expect(page.locator('#page-account[data-user-id="' + owner + '"]')).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("mixed"))).toBeNull();
  expect(await page.evaluate(() => sessionStorage.getItem("oldFrame"))).toBe("clear");
  await expectNoDraft(page);
}

export async function expectNoDraft(page: Page) {
  expect(
    await page.evaluate(() =>
      JSON.stringify([
        document.documentElement.outerHTML,
        [...document.querySelectorAll("input,textarea")].map(
          (node) => (node as HTMLInputElement).value,
        ),
        sessionStorage,
        history.state,
        location.href,
      ]),
    ),
  ).not.toContain(draft);
}

export async function exerciseDraft(page: Page) {
  const path = new URL(page.url());
  if (path.pathname === "/app/settings" && !path.search)
    await page.getByLabel("Display name").fill(draft);
  if (path.pathname === "/admin") await page.getByLabel("Email prefix").fill(draft);
  if (path.pathname.startsWith("/admin/users/")) await fill(page, "Reason", draft);
  if (path.pathname.startsWith("/admin/feedback/")) await fill(page, "Admin note", draft);
  if (path.pathname === "/app/teams") await fill(page, "Team workspace name", draft);
  if (path.pathname.endsWith("/clients")) {
    await page.locator("summary").filter({ hasText: "New client" }).click();
    await fill(page, "New client name", draft);
  }
  if (/\/tasks\/[^/]+$/.test(path.pathname)) await fill(page, "Title", draft);
  if (path.pathname.endsWith("/time-entries"))
    await page.getByLabel("Description · Optional").fill(draft);
  // Leave the actual edit dialog open where it is modal. On the other
  // pages exercise a frame dialog over the page's own draft.
  if (path.pathname === "/app/settings" && path.search.includes("security")) {
    await press(page, "Change password");
    return fill(page, "Current password", draft);
  }
  if (path.pathname === "/app/tasks") {
    await press(page, "New task");
    await page.getByRole("dialog").getByLabel("Title").fill(draft);
    return page.getByRole("dialog").getByLabel("Description").fill(draft);
  }
  if (path.pathname.endsWith("/projects")) {
    await newProject(page);
    return fill(page, "Project name", draft);
  }
  if (path.pathname.includes("/projects/") && path.pathname.endsWith("/settings")) {
    await editProject(page);
    return fill(page, "Project name", draft);
  }
  if (path.pathname.endsWith("/team/invitations")) {
    await press(page, "Invite member");
    return fill(page, "Invitee email", draft);
  }
  if (path.pathname.endsWith("/team/management")) {
    await press(page, "Rename Team");
    return fill(page, "Team name", draft);
  }
  if (path.pathname.endsWith("/names")) {
    await press(page, "New name");
    return fill(page, "Name", draft);
  }
  const button = page.locator("#feedback-trigger");
  if (await page.locator("#feedback-slot, #feedback-trigger").count()) {
    await expect(button).toBeEnabled();
    await openFeedback(page);
  }
}

export async function checkFeedback(owner: string, message = draft) {
  await withTestDatabase(async (db) => {
    const saved = await db.query('SELECT "userId" FROM "Feedback" WHERE message=$1', [message]);
    expect(saved.rows).toEqual([{ userId: owner }]);
  });
}
