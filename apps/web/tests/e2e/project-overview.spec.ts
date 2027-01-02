import { menuItem, verifiedStatus } from "./support/frame";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import {
  expect,
  expectNoHorizontalScroll,
  expectPageCsp,
  signIn,
  signUp,
  test,
} from "./support/fixtures";
import { paths, personal, team } from "./support/project-pages";
import { seed } from "./support/finance";
import {
  seedGitHubRepository,
  deleteE2eUsers,
  withTestDatabase,
  setE2eTimeZone,
} from "./support/test-db";
import { scanAccessibility } from "./support/scan-accessibility";

const owner = E2E_USERS.teamPageOwner,
  member = E2E_USERS.teamPageMember;
const headers = { origin: BASE_URL };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const main = (page: Page) => page.getByRole("main");
const resume = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
  });
test.beforeEach(async () => deleteE2eUsers([owner.email, member.email]));

async function ready(page: Page) {
  await expect(main(page).getByText("Loading…")).toHaveCount(0);
  await expect(main(page)).not.toContainText("Try again");
  await expect(main(page).locator("dl").first()).toContainText(" of ");
}
async function capture(page: Page, slug: string) {
  for (const colorScheme of ["dark", "light"] as const)
    for (const width of [1440, 360]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 960 });
      await expectNoHorizontalScroll(page);
      if (slug === "personal" || slug === "team") {
        const heading = async (name: string) => {
          const box = await main(page).getByRole("heading", { name, exact: true }).boundingBox();
          expect(box).not.toBeNull();
          return box!;
        };
        const time = await heading("Time");
        const finances = await heading("Finances");
        const first = slug === "personal" ? await heading("AI agents") : time;
        if (slug === "personal") {
          expect(time.x).toBe(first.x);
          expect(time.y).toBeGreaterThan(first.y);
        }
        if (width === 1440) {
          expect(finances.x).toBeGreaterThan(first.x);
          expect(finances.y).toBe(first.y);
        } else {
          expect(finances.x).toBe(time.x);
          expect(finances.y).toBeGreaterThan(time.y);
        }
      }
      expect(await scanAccessibility(page)).toEqual([]);
      const name = [slug, colorScheme, width].join("-") + ".png";
      const path = process.env.OVERVIEW_SHOTS
        ? process.env.OVERVIEW_SHOTS + "/" + name
        : test.info().outputPath(name);
      await page.screenshot({ path, fullPage: true, animations: "disabled" });
    }
}
async function repository(page: Page, problem = false) {
  const name = "synthetic/harbour";
  await verifiedStatus(page, () => name, problem);
  await page.route("**/github-repository**", (route) => {
    const view = new URL(route.request().url()).pathname.split("/").pop();
    if (view === "github-repository")
      return route.fulfill({ json: { data: { name, status: "verified", revision: 1 } } });
    const items = Array.from({ length: 20 }, (_, i) => {
      const number = 101 + i,
        sha = number.toString(16).padStart(40, "b");
      const at = "2025-03-26T14:00:00Z";
      const base = { author: { login: "river" }, linkedWork: { tasks: [], sessions: [] } };
      const url = "https://github.com/" + name;
      if (view === "commits")
        return {
          ...base,
          sha,
          subject:
            [
              "Improve route search",
              "Check depth markers",
              "Refresh map tiles",
              "Fix print margin",
              "Add chart key",
            ][i] ?? "Older commit",
          committedAt: at,
          url: url + "/commit/" + sha,
        };
      const pr = view === "pull-requests";
      return {
        ...base,
        number,
        title:
          (pr
            ? ["Add tide table", "Import charts", "Label piers"]
            : ["Missing coordinates", "Update route guide"])[i] ?? "Hidden item",
        updatedAt: at,
        state: "open",
        url: url + (pr ? "/pull/" : "/issues/") + number,
        ...(pr ? { draft: i === 1 } : {}),
      };
    });
    return route.fulfill({ json: { data: { items, hasNext: true, limitReached: false } } });
  });
}
async function agents(page: Page, projectId: string) {
  const devices = ["current", "current", "stale"].map((coverage, i) => ({
    id: randomUUID(),
    streamId: randomUUID(),
    coverage,
    activity: { byProject: [] },
    readings: [
      {
        agentSessionId: randomUUID(),
        status: i ? "blocked" : "working",
        agentType: "codex",
        provider: "herdr",
        observedAt: "2025-03-26T09:00:00Z",
        profile: { name: ["Atlas", "Beacon", "Cove"][i] },
      },
    ],
  }));
  const associations = devices.map((d) => ({
    agent: { deviceId: d.id, streamId: d.streamId, agentSessionId: d.readings[0]!.agentSessionId },
    target: { projectId, type: "project" },
    label: "Harbour",
  }));
  await page.route("**/herdr-monitoring?profiles=true", (route) =>
    route.fulfill({ json: { data: { devices, associations } } }),
  );
}
test("New Personal project has empty sections and active controls", async ({ page }) => {
  const p = await personal(page);
  await expectPageCsp(page, await page.goto(p.path));
  await ready(page);
  await expect(main(page)).toContainText("No open tasks");
  await expect(main(page)).toContainText("no connected GitHub repository");
  await expect(main(page).locator("dl").first()).toContainText("Not connected");
  await expect(main(page)).toContainText("Link agent session");
  await expect(main(page)).toContainText("No saved work");
  await expect(main(page)).toContainText("No budget");
  await expect(button(page, "Start timer")).toBeEnabled();
  await capture(page, "new");
});
test("Owner figures agree with Tasks, Time and Finances and long lists have limits", async ({
  page,
}) => {
  const root = await personal(page);
  const { project } = await seed(root.workspaceId);
  const p = paths(root.workspaceId, project);
  await setE2eTimeZone(owner.email, "Europe/Sofia");
  await page.clock.setFixedTime(new Date("2025-03-26T18:00Z"));
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "Task" (id,"workspaceId","projectId","creationKey",title,type,status,"updatedAt","archivedAt")
 SELECT gen_random_uuid(),$1,$2,gen_random_uuid(),title,'FEATURE',(CASE WHEN i=6 THEN 'IN_PROGRESS' WHEN i=7 THEN 'DONE' ELSE 'TODO' END)::"TaskStatus",now()-i*interval '1 hour',CASE WHEN i=8 THEN now() END FROM unnest($3::text[]) WITH ORDINALITY AS sample(title,i)`,
      [
        p.workspaceId,
        p.id,
        [
          "Survey the harbour",
          "Update current tables",
          "Check flood markers",
          "Chart " + "A".repeat(194),
          "Extra row",
          "Inspect ferry routes",
          "Complete survey",
          "Old task",
        ],
      ],
    ),
  );
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "TaskPullRequestLink" (id,"workspaceId","projectId","taskId","creationKey","creationFingerprint",url,"updatedAt")
    SELECT gen_random_uuid(),"workspaceId","projectId",id,gen_random_uuid(),repeat('c',64),'https://github.com/synthetic/harbour/pull/42',now()
    FROM "Task" WHERE "projectId"=$1 AND title='Inspect ferry routes'`,
      [p.id],
    ),
  );
  expect(
    (
      await page.request.post(p.project + "/rates", {
        headers,
        data: { revision: 0, amount: "95", currency: "EUR" },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.patch(p.project, {
        headers,
        data: { revision: 1, budget: { amount: "80", currency: "EUR" } },
      })
    ).ok(),
  ).toBe(true);
  await repository(page);
  await agents(page, p.id);
  await expectPageCsp(page, await page.goto(p.path));
  await ready(page);
  const metrics = main(page).locator("dl").first();
  await expect(metrics).toContainText("1 of 7");
  await expect(metrics).toContainText("7 h");
  await expect(metrics).toContainText("20 or more");
  await expect(metrics).toContainText("JPY");
  await expect(metrics).toContainText("without a rate");
  await expect(main(page)).toContainText("Over budget");
  const text = await main(page).innerText();
  expect(text.indexOf("Inspect ferry routes")).toBeLessThan(text.indexOf("Survey the harbour"));
  expect(text).toContain("Chart AAA");
  await expect(main(page).getByRole("link", { name: "#42", exact: true })).toHaveAttribute(
    "href",
    "https://github.com/synthetic/harbour/pull/42",
  );
  expect(text).not.toMatch(/Extra row|Old task|Older commit|Hidden item/);
  expect(text).toMatch(/Add chart key[\s\S]*Label piers[\s\S]*Update route guide/);
  expect(text).toMatch(/Beacon[\s\S]*Needs attention[\s\S]*Atlas[\s\S]*Cove[\s\S]*Stale/);
  const april = main(page).getByText("2025-04-01", { exact: true }).locator("..");
  await expect(april).toContainText("In period 1 h");
  await expect(main(page).getByText("2025-03-15", { exact: true }).locator("..")).not.toContainText(
    "In period",
  );
  await capture(page, "personal");
  const tasks = await main(page)
    .getByRole("link", { name: /View all tasks/ })
    .getAttribute("href");
  const amount = (await metrics.innerText()).match(/\d+\.\d+ EUR/)![0];
  await page.goto(p.root + "/finances?month=2025-03&projectId=" + project);
  await expect(main(page).locator("dl").first()).toContainText(amount);
  await page.goto(p.root + "/time?projectId=" + project + "&from=2025-03-01&to=2025-03-31");
  await expect(main(page).locator("dl[aria-label='Period totals']")).toContainText("7 h");
  await expect(main(page)).toContainText("In period 1 h");
  await page.goto(tasks!);
  await expect(
    page.getByRole("navigation", { name: "Task lists" }).locator("[aria-current]"),
  ).toContainText("7");
  await expect(main(page).getByRole("link", { name: "Complete survey" }).first()).toBeVisible();
});
test("Team work is shared by project only. Member and Admin receive no Owner data", async ({
  page,
  browser,
}) => {
  await signUp(page, owner);
  const t = await team(browser),
    guest = t.guest;
  try {
    const project = { id: t.id, name: "Atlas mobile" };
    const timer = t.api + "/timer";
    const started = await page.request.patch(timer, {
      headers,
      data: {
        projectId: t.id,
        action: "start",
        revision: 0,
        requestKey: randomUUID(),
        description: "Owner private survey",
      },
    });
    expect(started.ok()).toBe(true);
    // A timer shorter than a second has no saved interval.
    await expect
      .poll(async () => {
        const { serverNow, runningSince } = (await (await page.request.get(timer)).json()).data;
        return Date.parse(serverNow) - Date.parse(runningSince);
      })
      .toBeGreaterThan(1000);
    const stop = async () =>
      page.request.patch(timer, {
        headers,
        data: { revision: 1, action: "stop", requestKey: randomUUID(), billable: true },
      });
    expect((await stop()).status()).toBe(200);
    const rows = [
      { userId: randomUUID(), name: "Riley", project, state: "Working" },
      { userId: randomUUID(), name: "Riley", project, state: "Paused" },
      { userId: randomUUID(), name: "Elsewhere", project: null, state: "Working" },
    ];
    await repository(page);
    await page.route("**/work-status/shared", (route) => route.fulfill({ json: { data: rows } }));
    await expectPageCsp(page, await page.goto(t.path));
    await ready(page);
    await expect(main(page)).toContainText("Working now");
    await expect(main(page)).toContainText("Owner private survey");
    for (const row of rows.slice(0, 2))
      await expect(main(page)).toContainText("Riley · " + row.userId.slice(-8));
    await expect(main(page)).toContainText("Paused");
    await expect(main(page)).not.toContainText("Elsewhere");
    await expect(main(page)).toContainText("Estimated earnings");
    await expect(main(page)).not.toContainText("AI agents");
    await capture(page, "team");
    const replies: Promise<string>[] = [];
    const receive = (response: import("@playwright/test").Response) => {
      if (response.url().includes("/api/v1/"))
        replies.push(response.text().then((text) => response.url() + " " + text));
    };
    guest.on("response", receive);
    const response = await guest.goto(t.path);
    await expectPageCsp(guest, response);
    await ready(guest);
    await expect(main(guest)).toContainText("Your time this month");
    await expect(main(guest)).not.toContainText("Working now");
    await expect(button(guest, "New task")).toBeEnabled();
    await capture(guest, "member");
    guest.off("response", receive);
    const privateData =
      /billable|amount|budget|clientId|clientName|hourlyRate|rateRevision|herdr-monitoring|finance-history|\/rates|daily-work|private launch plans|Owner private survey/i;
    for (const reply of await Promise.all(replies)) {
      expect(reply).not.toMatch(privateData);
      if (!reply.includes("/api/v1/me ")) expect(reply).not.toMatch(/currency/i);
    }
    expect(await response!.text()).not.toMatch(privateData);
    expect(await main(guest).innerText()).not.toMatch(
      /client|billable|rate|budget|agents|Finances/,
    );
    await withTestDatabase((db) =>
      db.query(`UPDATE "WorkspaceMember" SET role='ADMIN' WHERE "workspaceId"=$1 AND "userId"=$2`, [
        t.workspaceId,
        t.target.userId,
      ]),
    );
    await resume(guest);
    await expect(button(guest, "New task")).toHaveCount(0);
    await ready(guest);
    await expect(main(guest)).toContainText("Your time this month");
    await expect(main(guest)).not.toContainText("Finances");
    await withTestDatabase((db) =>
      db.query('DELETE FROM "WorkspaceMember" WHERE "workspaceId"=$1 AND "userId"=$2', [
        t.workspaceId,
        t.target.userId,
      ]),
    );
    await resume(guest);
    await expect(main(guest)).not.toContainText("Repair offline sync");
    await expect(guest.getByRole("heading", { name: "Atlas mobile" })).toHaveCount(0);
  } finally {
    await guest.close();
  }
});
test("A minute and a return refresh each source once except GitHub and preserve task input", async ({
  page,
}) => {
  const p = await personal(page);
  await repository(page);
  await page.clock.install();
  const expectedUser = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
  const accounts: (string | undefined)[] = [];
  const urls: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/timer")) accounts.push(r.headers()["x-expected-user-id"]);
    if (r.url().includes("/api/v1/")) urls.push(new URL(r.url()).pathname);
  });
  await page.goto(p.path);
  await ready(page);
  const repo = p.project + "/github-repository";
  const counted = [
    "/api/v1/me",
    p.api,
    p.project,
    "/api/v1/tasks/search",
    ...[
      "timer",
      "daily-work",
      "work-history/search",
      "finance-history",
      "project-budgets",
      "herdr-monitoring",
    ].map((path) => p.api + "/" + path),
    p.project + "/rates",
  ];
  const reads = (path: string) => urls.filter((u) => u === path).length;
  const check = async (n: number) => {
    await expect
      .poll(() => counted.map(reads))
      .toEqual(counted.map((path) => (path === "/api/v1/me" ? n + 1 : n)));
    expect(accounts).toEqual(Array(n).fill(expectedUser));
    expect(urls.filter((u) => u.startsWith(repo))).toHaveLength(4);
  };
  await check(1);
  await page.clock.fastForward(60000);
  await check(2);
  const create = button(page, "New task");
  await create.press("Enter");
  const dialog = page.getByRole("dialog");
  const title = dialog.getByLabel("Title");
  await expect(dialog.getByRole("combobox", { name: "Project", exact: true })).toHaveValue(p.id);
  await title.fill("Keep these notes");
  const scroll = await page.evaluate(() => scrollY);
  await resume(page);
  await check(3);
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Keep these notes");
  expect(await page.evaluate(() => scrollY)).toBe(scroll);
  page.once("dialog", (d) => d.dismiss());
  await button(page, "Cancel").click();
  await expect(title).toHaveValue("Keep these notes");
  page.once("dialog", (d) => d.accept());
  await page.keyboard.press("Escape");
  await expect(create).toBeFocused();
  await button(page, "Refresh").click();
  await expect.poll(() => reads(repo + "/commits")).toBe(2);
  expect(reads("/api/v1/tasks/search")).toBe(3);
});
test("A return cancels a held answer, reads access first and follows the reader's month", async ({
  page,
}) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "Pacific/Kiritimati");
  await page.clock.install({ time: new Date("2026-03-31T09:59:30Z") });
  await page.goto(p.path);
  await ready(page);
  await expect(main(page)).toContainText("March 2026 · Pacific/Kiritimati");
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const url = "**/work-history/search";
  await page.route(
    url,
    async (route) => {
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  try {
    const first = page.waitForRequest(url);
    await resume(page);
    await first;
    await page.clock.setSystemTime(new Date("2026-03-31T10:00:01Z"));
    const me = page.waitForRequest("**/api/v1/me");
    await resume(page);
    await me;
    await expect(main(page)).toContainText("April 2026 · Pacific/Kiritimati");
  } finally {
    release();
  }
  await expect(main(page)).not.toContainText("March 2026 · Pacific/Kiritimati");
  await setE2eTimeZone(owner.email, "Invalid/Zone");
  await resume(page);
  await expect(main(page).getByText("Your time zone is unavailable. Dates use UTC.")).toHaveCount(
    1,
  );
  await expect(main(page)).toContainText("March 2026 · UTC");
});
for (const [part, path, loaded] of [
  ["timer", "**/timer", "Start timer"],
  ["tasks", "**/tasks/search", "No open tasks."],
  ["time", "**/work-history/search", "No saved work"],
  ["finances", "**/finance-history?*", "No rate set"],
  ["agents", "**/herdr-monitoring?*", "Link agent session"],
  ["GitHub", "**/github-repository", "no connected GitHub repository"],
  ["shared work", "**/work-status/shared", "Working now"],
] as const)
  test(part + " can wait, fail and recover independently", async ({ page, browser }) => {
    const p = await personal(page);
    const t = part === "shared work" ? await team(browser) : undefined;
    await t?.guest.close();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let count = 0;
    page.on("request", (r) => {
      if (r.url().endsWith(part === "timer" ? "/tasks/search" : "/timer")) count++;
    });
    await page.route(
      path,
      async (route) => {
        await gate;
        await route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE" } } });
      },
      { times: 1 },
    );
    try {
      await page.goto((t ?? p).path);
      await expect(main(page)).toContainText(part === "timer" ? "No open tasks" : "Start timer");
      await expect(main(page)).toContainText(part === "finances" ? "No saved work" : "No rate set");
      await expect(main(page)).toContainText("Loading…");
      const figures = main(page).locator("dl").first();
      await expect(figures).not.toContainText("Unknown");
      if (["tasks", "time", "finances", "GitHub"].includes(part))
        await expect(figures.locator('dd > span[aria-hidden="true"]').first()).toBeVisible();
    } finally {
      release();
    }
    await expect(button(page, "Try again")).toHaveCount(1);
    const before = count;
    await button(page, "Try again").click();
    if (t) await expect(main(page)).not.toContainText(loaded);
    else await expect(main(page)).toContainText(loaded);
    await ready(page);
    const heading = {
      timer: "Project timer",
      tasks: "Tasks",
      time: "Time",
      finances: "Finances",
      agents: "AI agents",
      GitHub: "GitHub activity",
    };
    await expect(
      part === "shared work"
        ? main(page).locator("h1")
        : main(page).getByRole("heading", { name: heading[part], exact: true }),
    ).toBeFocused();
    expect(count).toBe(before);
  });
test("Archived project keeps the history and has no write or live work controls", async ({
  page,
  browser,
}) => {
  await signUp(page, owner);
  const t = await team(browser);
  await t.guest.close();
  expect(
    (await page.request.patch(t.project, { headers, data: { archive: true, revision: 0 } })).ok(),
  ).toBe(true);
  const reads: string[] = [];
  page.on("request", (r) => reads.push(r.url()));
  await page.goto(t.path);
  await ready(page);
  await expect(main(page)).toContainText("Repair offline sync");
  await expect(main(page)).toContainText("No saved work");
  await expect(main(page)).toContainText("No budget");
  expect(await main(page).innerText()).not.toMatch(/Working now|New task|Project timer/);
  expect(reads.join(" ")).not.toMatch(/work-status|\/timer|github-repository/);
});
test("Task edits survive a rename, canceled navigation, refusal and lost reply", async ({
  page,
}) => {
  const p = await personal(page);
  const second = await page.context().newPage();
  await second.goto("/app");
  await page.goto(p.path);
  await ready(page);
  await button(page, "New task").press("Enter");
  const dialog = page.getByRole("dialog"),
    title = dialog.getByLabel("Title");
  await expect(dialog.getByRole("combobox", { name: "Project", exact: true })).toHaveValue(p.id);
  await title.fill("Check the tide");
  await dialog.getByRole("combobox", { name: "Type" }).selectOption("FEATURE");
  expect(
    (
      await second.request.patch(p.project, { headers, data: { revision: 0, name: "New harbour" } })
    ).ok(),
  ).toBe(true);
  await resume(page);
  await expect(page.locator("main h1")).toHaveText("New harbour");
  for (const go of [() => location.reload(), () => history.back()]) {
    const question = page.waitForEvent("dialog");
    const navigation = page.evaluate(go);
    const event = await question;
    expect(event.type()).toBe("beforeunload");
    await event.dismiss();
    await navigation;
    await expect(title).toHaveValue("Check the tide");
  }
  const api = p.project + "/tasks";
  await page.route(
    api,
    (route) => route.fulfill({ status: 403, json: { error: { code: "NOT_ALLOWED" } } }),
    { times: 1 },
  );
  await button(page, "Create task").click();
  await expect(dialog.getByRole("alert")).toContainText("permission");
  await expect(title).toHaveValue("Check the tide");
  const expectedUser = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
  let first: unknown;
  await page.route(
    api,
    async (route) => {
      expect(route.request().headers()["x-expected-user-id"]).toBe(expectedUser);
      first = route.request().postDataJSON();
      expect((await route.fetch()).ok()).toBe(true);
      await route.abort();
    },
    { times: 1 },
  );
  await button(page, "Create task").click();
  await expect(dialog.getByRole("alert")).toContainText("could not confirm");
  const sent = page.waitForRequest(api);
  await button(page, "Try again").click();
  expect((await sent).headers()["x-expected-user-id"]).toBe(expectedUser);
  expect((await sent).postDataJSON()).toEqual(first);
  await expect(dialog.getByRole("alert")).toContainText(
    "The first request may already have created the task.",
  );
  page.once("dialog", (d) => d.accept());
  await button(page, "Cancel").click();
  await expect(main(page)).toContainText("The task may already exist.");
  await expect(main(page).locator("dl").first()).toContainText("0 of 1");
  await expect(main(page).getByRole("link", { name: "Check the tide" }).first()).toBeVisible();
  await button(page, "New task").press("Enter");
  await expect(dialog.getByRole("combobox", { name: "Project", exact: true })).toHaveValue(p.id);
  await title.fill("Survey the pier");
  await dialog.getByLabel("Type", { exact: true }).selectOption("FEATURE");
  await button(page, "Create task").click();
  await expect(main(page)).toContainText("Task created.");
  await expect(main(page).locator("dl").first()).toContainText("0 of 2");
  await second.close();
});
test("Each timer action recovers a refused request and replays its own key after a lost reply", async ({
  page,
}) => {
  const p = await personal(page);
  await page.goto(p.path);
  await ready(page);
  const api = p.api + "/timer";
  const expectedUser = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
  let pageReads = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === p.path) pageReads++;
  });
  // Reload can also start a GET. Only the next write should receive the simulated fault.
  let fault: "refuse" | "lose" | undefined;
  let data: unknown;
  await page.route(api, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    expect(route.request().headers()["x-expected-user-id"]).toBe(expectedUser);
    if (!fault) return route.continue();
    const planned = fault;
    fault = undefined;
    if (planned === "refuse")
      return route.fulfill({ status: 400, json: { error: { code: "INVALID" } } });
    data = route.request().postDataJSON();
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort();
  });
  for (const action of ["Start", "Pause", "Resume", "Stop"]) {
    const control = button(page, action + " timer");
    await expect(control).toBeEnabled();
    fault = "refuse";
    await control.click();
    await expect(main(page)).toContainText("You cannot make this change.");
    await button(page, "Reload timer").click();
    await expect(control).toBeEnabled();
    fault = "lose";
    await control.click();
    await expect(main(page)).toContainText("did not confirm");
    const next = page.waitForRequest((r) => r.url().endsWith(api) && r.method() === "PATCH");
    await button(page, "Retry timer change").click();
    expect((await next).postDataJSON()).toEqual(data);
  }
  await expect(button(page, "Start timer")).toBeEnabled();
  expect(pageReads).toBe(0);
});
for (const switchAccount of [true, false])
  test(
    "Back and Forward clear the project after " +
      (switchAccount ? "account replacement" : "sign-out"),
    async ({ page }) => {
      const p = await personal(page);
      const second = await page.context().newPage();
      await second.goto("/app");
      await page.goto(p.path);
      await ready(page);
      await button(page, "New task").click();
      await page.getByLabel("Title", { exact: true }).fill("Private draft");
      // For account replacement, deliver the account check only after the new sign-in.
      // A 401 would clear the document before the account changes.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      if (switchAccount)
        await page.route("/api/v1/me", async (route) => {
          await gate;
          await route.continue();
        });
      let checks = 0;
      page.on("request", (r) => {
        if (new URL(r.url()).pathname === "/api/v1/me") checks++;
      });
      await (await menuItem(second, "Sign out")).click();
      await expect(second).toHaveURL("/sign-in");
      if (switchAccount) await signUp(second, member);
      release();
      if (switchAccount) await expect(main(page)).toContainText("Page not found");
      else {
        await expect(page).toHaveURL("/sign-in");
        expect(checks).toBe(1);
      }
      await page.goBack();
      await page.goForward();
      await expect(page.locator("body")).not.toContainText("Coastal survey");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Finances" })).toHaveCount(0);
      await second.close();
    },
  );
test("GitHub shows lost access and missing permissions without making up a count", async ({
  page,
}) => {
  const p = await personal(page);
  await page.route(
    "**/github-repository",
    (r) =>
      r.fulfill({
        json: { data: { status: "access_lost", name: "synthetic/harbour", revision: 0 } },
      }),
    { times: 1 },
  );
  await page.goto(p.path);
  await ready(page);
  await expect(main(page)).toContainText("Access to this repository was lost.");
  await expect(main(page).locator("dl").first()).toContainText("Unknown");
  await expect(main(page).getByRole("link", { name: /View GitHub/ })).toHaveAttribute(
    "href",
    p.path + "/github",
  );
  await page.route(
    "**/github-repository",
    (route) =>
      route.fulfill({
        json: { data: { status: "binding_changed", name: "synthetic/harbour", revision: 1 } },
      }),
    { times: 1 },
  );
  await button(page, "Refresh").press("Enter");
  await expect(main(page)).toContainText("The GitHub installation is unavailable.");
  await expect(main(page).locator("dl").first()).toContainText("Unknown");
  await repository(page);
  await page.route(
    "**/github-repository/issues?*",
    (r) =>
      r.fulfill({
        status: 409,
        json: { error: { details: [{ code: "github_issue_permission" }] } },
      }),
    { times: 1 },
  );
  await button(page, "Refresh").press("Enter");
  await expect(main(page)).toContainText("The GitHub App needs Issues");
  await expect(main(page)).toContainText("GitHub · Connected");
  await expect(main(page).locator("dl").first()).toContainText("Unknown");
  await button(page, "Try again").press("Enter");
  await expect(main(page)).toContainText("GitHub · Connected");
  await expect(main(page).locator("dl").first()).toContainText("20 or more");
});

test("Leaving Overview cancels a pending GitHub list", async ({ page }) => {
  const p = await personal(page);
  await repository(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const path = "**/github-repository/issues?*";
  await page.route(
    path,
    async (route) => {
      await gate;
      await route.fallback();
    },
    { times: 1 },
  );
  try {
    const pending = page.waitForRequest(path);
    await page.goto(p.path);
    const request = await pending;
    await expect(button(page, "Start timer")).toBeEnabled();
    const canceled = page.waitForEvent("requestfailed", {
      predicate: (r) => r === request,
      timeout: 5000,
    });
    await page
      .getByRole("navigation", { name: "Project sections" })
      .getByRole("link", { name: "GitHub", exact: true })
      .press("Enter");
    await expect(page).toHaveURL(p.path + "/github");
    expect((await canceled).failure()?.errorText).toContain("ABORTED");
  } finally {
    release();
  }
});

for (const action of ["Start timer", "Create task"])
  test(action + " rejects an account switch after the access check", async ({ page, browser }) => {
    await signUp(page, owner);
    const t = await team(browser);
    await t.guest.close();
    const second = await page.context().newPage();
    await second.goto("/app");
    await page.addInitScript(() => {
      Reflect.deleteProperty(window, "BroadcastChannel");
    });
    await page.goto(t.path);
    await ready(page);
    const draft = "Private survey draft";
    const task = action === "Create task";
    if (task) {
      await button(page, "New task").click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Title").fill(draft);
      await dialog.getByRole("combobox", { name: "Type" }).selectOption("FEATURE");
    }
    const ownerId = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
    let hold!: () => void, release!: () => void;
    const held = new Promise<void>((resolve) => (hold = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      "/api/v1/me",
      async (route) => {
        const response = await route.fetch();
        expect((await response.json()).data.user.id).toBe(ownerId);
        hold();
        await gate;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const workspace = page.waitForResponse(t.api);
    const write = page.waitForResponse(
      (response) =>
        response.url().endsWith(task ? t.project + "/tasks" : t.api + "/timer") &&
        response.request().method() === (task ? "POST" : "PATCH"),
    );
    try {
      await button(page, action).click();
      await Promise.all([held, workspace]);
      await (await menuItem(second, "Sign out")).click();
      await expect(second).toHaveURL("/sign-in");
      await signIn(second, member.email);
      await expect(second).toHaveURL("/app");
    } finally {
      release();
    }
    const response = await write;
    expect(response.status()).toBe(401);
    expect(response.request().headers()["x-expected-user-id"]).toBe(ownerId);
    await expect(main(page)).toContainText("Your time this month");
    await ready(page);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(main(page)).not.toContainText("Estimated earnings");
    expect(await page.content()).not.toContain(draft);
    expect((await (await second.request.get("/api/v1/me")).json()).data.user.id).toBe(
      t.target.userId,
    );
    expect((await (await second.request.get(t.api + "/timer")).json()).data).toMatchObject({
      state: "idle",
      revision: 0,
    });
    const tasks = await second.request.post("/api/v1/tasks/search", {
      headers,
      data: { workspaceId: t.workspaceId, projectId: t.id },
    });
    expect(tasks.status()).toBe(200);
    expect(await tasks.text()).not.toContain(draft);
    await second.close();
  });

test("A failed refresh keeps a confirmed disconnect in the project header", async ({ page }) => {
  const p = await personal(page);
  await seedGitHubRepository(p.id, true, "teamPageOwner");
  await repository(page, true);
  await page.goto(p.path);
  await ready(page);
  await expect(main(page)).toContainText("GitHub · Connected");
  const path = "**/github-repository";
  await page.route(
    path,
    (route) =>
      route.fulfill({ json: { data: { status: "disconnected", revision: 2, name: null } } }),
    { times: 1 },
  );
  const bar = page.locator(".connection-status summary").first();
  // The missing permission leaves the repository verified.
  await expect(bar).toContainText("1 problem");
  await page.route("**/api/v1/connection-status?*", (route) =>
    route.fulfill({
      json: {
        data: {
          github: { total: 0, problems: 0, unknown: 0, connections: [] },
          herdr: { total: 0, online: 0, devices: [] },
        },
      },
    }),
  );
  await button(page, "Refresh").click();
  await expect(bar).toContainText("Not connected");
  await expect(main(page)).toContainText("GitHub · Not connected");
  await expect(main(page).locator("dl").first()).toContainText("Not connected");
  await page.route(
    path,
    (route) => route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE" } } }),
    { times: 1 },
  );
  await button(page, "Refresh").click();
  await expect(button(page, "Try again")).toBeVisible();
  await expect(main(page)).toContainText("GitHub · Not connected");
  await expect(main(page).locator("dl").first()).toContainText("Unknown");
});

test("Team timer changes update Working now for the Owner and Member", async ({
  page,
  browser,
}) => {
  await signUp(page, owner);
  const t = await team(browser);
  try {
    await withTestDatabase((db) =>
      db.query(
        'UPDATE "WorkspaceMember" SET "shareWorkStatus"=true, "shareWorkProject"=true WHERE "workspaceId"=$1',
        [t.workspaceId],
      ),
    );
    for (const [tab, user] of [
      [page, owner],
      [t.guest, member],
    ] as const) {
      const shared = t.api + "/work-status/shared";
      await tab.route(shared, (route) => route.fulfill({ status: 503 }), { times: 1 });
      await tab.goto(t.path);
      await expect(button(tab, "Try again")).toBeEnabled();
      await expect(main(tab).getByText("Loading…")).toHaveCount(0);
      await expect(main(tab).locator("dl").first()).toContainText(" of ");
      const reads: string[] = [];
      tab.on("request", (r) => {
        const path = new URL(r.url()).pathname;
        if (
          path.startsWith("/api/v1/") &&
          path !== "/api/v1/me" &&
          path !== t.api &&
          !(path === t.api + "/timer" && r.method() === "PATCH")
        )
          reads.push(path);
      });
      const row = main(tab).getByRole("listitem").filter({ hasText: user.name });
      for (const [action, state] of [
        ["Start", "Working"],
        ["Pause", "Paused"],
        ["Resume", "Working"],
        ["Stop", null],
      ] as const) {
        reads.length = 0;
        if (action === "Start") {
          let release!: () => void;
          const gate = new Promise<void>((resolve) => (release = resolve));
          await tab.route(
            t.api + "/timer",
            async (route) => {
              await gate;
              await route.continue();
            },
            { times: 1 },
          );
          const start = tab.waitForRequest(t.api + "/timer");
          try {
            await button(tab, "Start timer").press("Enter");
            await start;
            await tab.keyboard.press("Tab");
            await expect(button(tab, "Try again")).toBeFocused();
          } finally {
            release();
          }
          await expect(main(tab).getByRole("heading", { name: "Working now" })).toBeFocused();
        } else await button(tab, action + " timer").click();
        if (state) {
          await expect(row).toHaveText(user.name + " · " + state);
          expect(reads).toEqual([shared]);
        } else {
          await expect(main(tab)).not.toContainText("Working now");
          expect(reads.filter((path) => path === shared)).toHaveLength(1);
        }
      }
    }
  } finally {
    await t.guest.close();
  }
});

for (const persistent of [false, true])
  test(
    "Tasks and Time retry inconsistent pairs once and " +
      (persistent ? "fail closed" : "show the new results"),
    async ({ page }) => {
      const p = await personal(page);
      const title = "Update the survey";
      const created = await page.request.post(p.project + "/tasks", {
        headers,
        data: { title, type: "FEATURE", creationKey: randomUUID() },
      });
      expect(created.status()).toBe(201);
      const task = (await created.json()).data;
      const searches: string[] = [];
      const time: string[] = [];
      await page.route("**/tasks/search", async (route) => {
        const status = route.request().postDataJSON().status[0];
        searches.push(status);
        if (status === "TODO" && (searches.length === 2 || persistent)) {
          const first = searches.length === 2;
          const change = await page.request.patch(p.project + "/tasks/" + task.id, {
            headers,
            data: { revision: task.revision + (first ? 0 : 1), status: first ? "DONE" : "TODO" },
          });
          expect(change.status()).toBe(200);
        }
        await route.continue();
      });
      await page.route("**/work-history/search", (route) => {
        time.push("history");
        return route.continue();
      });
      await page.route("**/daily-work?*", async (route) => {
        time.push("daily");
        const response = await route.fetch();
        const json = await response.json();
        if (time.length === 2 || persistent)
          Object.assign(json.data.totals[0], { seconds: 60, billableSeconds: 60 });
        await route.fulfill({ json });
      });
      await page.goto(p.path);
      const metrics = main(page).locator("dl").first();
      if (persistent) {
        await expect(button(page, "Try again")).toHaveCount(2);
        await expect(metrics.getByText("Unknown", { exact: true })).toHaveCount(3);
        await expect(main(page).getByRole("link", { name: title })).toHaveCount(0);
      } else {
        await ready(page);
        await expect(metrics).toContainText("1 of 1");
        await expect(main(page)).toContainText("No open tasks.");
        await expect(main(page)).toContainText("No saved work");
        await expect(metrics).not.toContainText("Unknown");
      }
      expect(searches).toEqual(["IN_PROGRESS", "TODO", "IN_PROGRESS", "TODO"]);
      expect(time).toEqual(["history", "daily", "history", "daily"]);
    },
  );

test("Project timer keeps focus when Time stops the timer in another tab", async ({
  page,
  browser,
}) => {
  await signUp(page, owner);
  const t = await team(browser);
  const time = await page.context().newPage();
  try {
    await page.goto(t.path);
    await ready(page);
    await button(page, "Start timer").click();
    const stop = button(page, "Stop timer");
    await expect(stop).toBeEnabled();
    await time.goto(t.root + "/time");
    await expect(time.getByRole("timer")).not.toHaveText(/00:00:00/);
    await stop.focus();
    await button(time, "Stop").click();
    await expect(button(time, "Start timer")).toBeVisible();
    await resume(page);
    await expect(button(page, "Start timer")).toBeEnabled();
    await expect(page.getByRole("heading", { name: "Project timer" })).toBeFocused();
  } finally {
    await time.close();
    await t.guest.close();
  }
});

test("a confirmed stop hides old time and earnings until each new report arrives", async ({
  page,
}) => {
  const p = await personal(page);
  await page.goto(p.path);
  await ready(page);
  const figures = main(page).locator("dl").first();
  await expect(figures).toContainText("No amounts reported");
  await button(page, "Start timer").click();
  await expect(main(page)).toContainText(/Elapsed work [1-9]/);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  for (const path of ["**/work-history/search", "**/finance-history?*"])
    await page.route(path, async (route) => {
      await gate;
      await route.continue();
    });
  try {
    await button(page, "Stop timer").click();
    await expect(button(page, "Start timer")).toBeEnabled();
    for (const name of [
      "Tracked this month",
      "Billable this month",
      "Estimated earnings this month",
    ]) {
      await expect(
        figures.getByText(name, { exact: true }).locator("xpath=following-sibling::dd[1]"),
      ).toHaveText("");
    }
    await expect(main(page)).not.toContainText("No saved work this month.");
  } finally {
    release();
  }
  await expect(figures).toContainText("No amounts reported");
  await expect(
    figures
      .getByText("Tracked this month", { exact: true })
      .locator("xpath=following-sibling::dd[1]"),
  ).toHaveText(/^[1-9]/);
});
