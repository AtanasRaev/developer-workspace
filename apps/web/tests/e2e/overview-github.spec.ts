import { overviewClock, test } from "./support/overview-clock";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { signUp, expect, expectNoHorizontalScroll } from "./support/fixtures";
import { E2E_GITHUB_BINDING, BASE_URL, E2E_USERS } from "./support/env";
import { personal } from "./support/project-pages";
import {
  bindE2eGitHubPullRequestWorkspace,
  deleteE2eUsers,
  setE2eTimeZone,
  seedGitHubRepository,
  withTestDatabase,
} from "./support/test-db";
import { sampleActivity } from "./support/overview-github";

const owner = E2E_USERS.teamPageOwner;
test.beforeEach(async () => deleteE2eUsers([owner.email]));
const daily = (page: Page) => page.getByRole("region", { name: "Daily activity" });
const counts = (page: Page) =>
  page.locator("[data-project-row]").getByText("Open PRs", { exact: true }).locator("..");
const retry = (page: Page) =>
  daily(page).getByRole("button", { name: "Try again for GitHub" }).first();
const path = "**/github-activity?*";
async function prepareProject(page: Page) {
  const project = await personal(page);
  // Finish the sign-up visit before observing requests from the test visit.
  await page.goto(project.root + "/projects");
  return project;
}
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("the saved day groups nearby events and keeps all links and project counts", async ({
  page,
}) => {
  const p = await prepareProject(page);
  await setE2eTimeZone(owner.email, "Europe/Sofia");
  await overviewClock(page, "2026-10-25T18:00Z");
  const ids = [p.id];
  for (const name of ["Tide", "Tide"]) {
    const res = await page.request.post(p.api + "/projects", {
      headers: { origin: BASE_URL },
      data: { name, creationKey: randomUUID() },
    });
    expect(res.ok()).toBe(true);
    ids.push((await res.json()).data.id);
  }
  const from = "2026-10-24T21:00:00.000Z";
  const data = sampleActivity(ids, Date.parse(from));
  await page.route(path, (route) => route.fulfill({ json: { data } }));
  const request = page.waitForRequest(path);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/app");
  expect(Object.fromEntries(new URL((await request).url()).searchParams)).toEqual({
    from,
    to: "2026-10-25T22:00:00.000Z",
  });
  const area = daily(page);
  await expect(area).toContainText("7 commits, 4 PR events");
  for (const name of ["Commit", "PR opened", "PR merged"])
    await expect(area.getByText(name, { exact: true })).toBeVisible();
  await expect(counts(page)).toHaveCount(3);
  expect((await counts(page).allTextContents()).sort()).toEqual([
    "Open PRs0",
    "Open PRs1",
    "Open PRs2",
  ]);
  await expect(counts(page).first()).toHaveCSS("text-align", "right");
  const authors = "Open pull requests by all authors";
  const heading = page.getByText("Open PRs", { exact: true }).first();
  await expect(heading).toHaveAttribute("title", authors);
  await expect(heading).toHaveAccessibleDescription(authors);
  const group = area
    .getByRole("button", { name: /GitHub events/ })
    .filter({ hasText: "2" })
    .last();
  const project = page
    .locator("[data-project-row]")
    .filter({ hasText: "Coastal survey" })
    .locator("svg")
    .first();
  const color = await project.evaluate((el) => getComputedStyle(el).color);
  await expect(area.getByRole("button", { name: /Update dashboard/ })).toHaveCSS("color", color);
  expect((await area.locator("..").boundingBox())!.height).toBe(254);
  await expect(group).toHaveAttribute("title", /Fix preview[\s\S]*PR merged/);
  await expect(group).toHaveAccessibleName(/PR merged × 1, Commit × 1/);
  expect(await group.locator("path").getAttribute("d")).toBe(
    await area.getByText("PR merged", { exact: true }).locator("path").getAttribute("d"),
  );
  await group.press("Enter");
  const events = area.getByRole("list", { name: "GitHub events" }).getByRole("link");
  await expect(events).toHaveCount(11);
  await expect(events.filter({ hasText: "Fix preview" })).toBeFocused();
  await expect(events.first()).toHaveAttribute("href", /\/commit\/c320aaf/);
  await expect(events.filter({ hasText: "Review layout" })).toHaveAttribute("href", /\/pull\/46$/);
  for (const id of ids.slice(1)) await expect(area).toContainText("Tide · " + id.slice(-8));
  await expect(area).toContainText("connected GitHub account");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(events.last()).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test("no connection, partial results, missing permission and a failed read keep distinct states", async ({
  page,
}) => {
  const p = await prepareProject(page);
  let calls = 0;
  const unavailable = gate();
  await page.route(path, async (route) => {
    const data = sampleActivity(
      [p.id],
      Date.parse(new URL(route.request().url()).searchParams.get("from")!),
    );
    const read = data.projects[0]!;
    calls++;
    if (calls === 1) {
      await unavailable.promise;
      return route.fulfill({ status: 503, json: {} });
    }
    if (calls === 2) data.projects = [{ projectId: p.id, status: "no_permission" }];
    if (calls === 3 && read.status === "read")
      read.incomplete = ["history", "unlinked", "pull_requests", "branches"];
    if (calls === 3)
      data.projects.push(
        { projectId: randomUUID(), status: "needs_attention" },
        { projectId: randomUUID(), status: "unavailable" },
      );
    if (calls === 4) data.projects = [{ projectId: p.id, status: "not_read" }];
    if (calls === 5) data.projects = [];
    return route.fulfill({ json: { data } });
  });
  const area = daily(page);
  await page.goto("/app");
  await expect(area.getByRole("status")).toHaveText("Loading GitHub…");
  await expect(page.getByText("Ready to track")).toBeVisible();
  await expect(counts(page)).toHaveText("Open PRs");
  const card = area.locator("..");
  expect((await card.boundingBox())!.height).toBe(254);
  unavailable.resolve();
  await expect(area).toContainText("Could not load GitHub activity.");
  await expect(counts(page)).toHaveText("Open PRsUnknown");
  await expect(area).not.toContainText("0 commits");
  expect((await card.boundingBox())!.height).toBe(254);
  await retry(page).press("Enter");
  await expect(counts(page)).toHaveText("Open PRsUnknown");
  await area.getByRole("button", { name: "Show details" }).press("Enter");
  await expect(area.getByText(/GitHub permission is missing/)).toBeVisible();
  await retry(page).press("Enter");
  await expect(counts(page)).toHaveText("Open PRs1");
  await expect(area).toContainText("Incomplete · Try again");
  expect((await retry(page).boundingBox())!.height).toBeGreaterThanOrEqual(24);
  await expect(area).not.toContainText("Unknown");
  for (const reason of [
    "Some commits may be missing.",
    "Some branches were not read.",
    "Some PR events may be missing.",
    "GitHub could not identify some commit authors.",
    "GitHub is unavailable.",
    "Check the repository connection.",
  ])
    await expect(area).toContainText(reason);
  await expect(area.getByRole("link", { name: /Update dashboard/ })).toBeVisible();
  await retry(page).press("Enter");
  await expect(counts(page)).toHaveText("Open PRsUnknown");
  await expect(area).toContainText("The repository was not read.");
  await retry(page).press("Enter");
  await expect(area.getByRole("link", { name: "Connect GitHub" })).toHaveAttribute(
    "href",
    p.path + "/github",
  );
  await expect(counts(page)).toHaveText("Open PRs–");
  await expect(counts(page).getByText("–")).toHaveClass(/text-muted-foreground/);
  const connect = area.getByRole("link", { name: "Connect GitHub" });
  await expect(connect.locator("svg")).toBeVisible();
  await expect(connect).toHaveCSS("text-decoration-line", "none");
  expect(calls).toBe(5);
});

test("a late GitHub reply cannot replace the selected day", async ({ page }) => {
  const p = await prepareProject(page);
  const held = gate();
  const sent = gate();
  let calls = 0;
  await page.route(path, async (route) => {
    const data = sampleActivity(
      [p.id],
      Date.parse(new URL(route.request().url()).searchParams.get("from")!),
    );
    if (++calls === 1) {
      await held.promise;
      await route.fulfill({ json: { data } });
      sent.resolve();
    } else
      await route.fulfill({
        json: {
          data: {
            projects: [
              { projectId: p.id, status: "read", events: [], openPullRequests: 0, incomplete: [] },
            ],
          },
        },
      });
  });
  await page.goto("/app");
  await expect.poll(() => calls).toBe(1);
  await daily(page).getByRole("button", { name: "Previous day" }).press("Enter");
  await expect(counts(page)).toHaveText("Open PRs0");
  held.resolve();
  await sent.promise;
  await daily(page).getByRole("button", { name: "Show details" }).click();
  await expect(daily(page)).toContainText("No events");
  await expect(daily(page)).not.toContainText("Update dashboard");
  await expect(counts(page)).toHaveText("Open PRs0");
});

async function fixedDay(page: Page, deviceOffsetMs = 0) {
  const p = await prepareProject(page);
  await setE2eTimeZone(owner.email, "UTC");
  await overviewClock(page, "2026-10-25T18:00:00Z", deviceOffsetMs);
  return p;
}
const move = (page: Page, direction = "Previous") =>
  daily(page)
    .getByRole("button", { name: direction + " day" })
    .press("Enter");
const waiting = "GitHub activity loads shortly";

async function openDay(page: Page, initial: string, pause = "2026-10-25T18:00:30Z") {
  await page.goto("/app");
  await expect(daily(page)).toContainText(initial);
  await page.clock.pauseAt(new Date(pause));
}

test("only settled days cost a read and a cached day never rolls back Open PRs", async ({
  page,
}) => {
  const p = await fixedDay(page);
  const days: string[] = [];
  await page.route(path, (route) => {
    const from = new URL(route.request().url()).searchParams.get("from")!;
    days.push(from.slice(8, 10));
    const data = sampleActivity([p.id], Date.parse(from));
    const project = data.projects[0]!;
    if (project.status === "read") {
      project.openPullRequests = days.length - 1;
      if (days.length === 3) project.incomplete = ["history"];
    }
    return route.fulfill({ json: { data } });
  });
  await openDay(page, "2 commits, 1 PR event");
  await expect(counts(page)).toHaveText("Open PRs0");
  for (let i = 0; i < 3; i++) {
    await page.clock.runFor(300);
    await move(page);
  }
  await page.clock.runFor(450);
  expect(days).toEqual(["25"]);
  await page.clock.runFor(100);
  await expect(counts(page)).toHaveText("Open PRs1");
  await move(page);
  await expect(counts(page)).toHaveText("Open PRs1");
  await page.clock.runFor(550);
  await expect(daily(page)).toContainText("Incomplete");
  await move(page, "Next");
  await expect(daily(page)).toContainText("2 commits, 1 PR event");
  await page.clock.runFor(600);
  expect(days).toEqual(["25", "22", "21"]);
  await expect(counts(page)).toHaveText("Open PRs2");
  await move(page);
  await page.clock.runFor(550);
  await expect(counts(page)).toHaveText("Open PRs3");
  const field = page.getByLabel("Activity day", { exact: true });
  await field.fill("2026-10-25");
  await page.clock.runFor(550);
  await expect(counts(page)).toHaveText("Open PRs4");
  await move(page);
  await move(page, "Next");
  await page.clock.runFor(550);
  await expect(counts(page)).toHaveText("Open PRs5");
  expect(days).toEqual(["25", "22", "21", "21", "25", "25"]);
});

test("429 keeps marks only on the same day and retries only the final day once", async ({
  page,
}) => {
  const p = await fixedDay(page);
  const days: string[] = [];
  await page.route(path, (route) => {
    const from = new URL(route.request().url()).searchParams.get("from")!;
    days.push(from.slice(8, 10));
    if (days.length === 2) return route.fulfill({ status: 429, json: {} });
    const data = sampleActivity([p.id], Date.parse(from));
    const project = data.projects[0]!;
    if (project.status === "read" && days.length === 1) project.incomplete = ["branches"];
    return route.fulfill({ json: { data } });
  });
  await openDay(page, "Incomplete");
  const area = daily(page);
  const card = area.locator("..");
  const mark = area.getByRole("button", { name: /Update dashboard/ });
  await expect(mark).toBeVisible();
  await retry(page).press("Enter");
  await page.clock.runFor(50);
  await expect(area.getByRole("status")).toHaveText(waiting);
  await expect(retry(page)).toHaveCount(0);
  await expect(mark).toBeVisible();
  expect((await card.boundingBox())!.height).toBe(254);
  await move(page);
  await page.clock.runFor(800);
  await move(page);
  await page.clock.fastForward(28500);
  await expect(mark).toHaveCount(0);
  await expect(area).not.toContainText(/Incomplete|PR event|Unknown/);
  await expect(area).toContainText(waiting);
  await expect(counts(page)).toHaveText("Open PRs1");
  expect(days).toEqual(["25", "25"]);
  await page.clock.fastForward(1000);
  await expect(area).toContainText("2 commits, 1 PR event");
  await page.clock.fastForward(61000);
  await page.unrouteAll({ behavior: "wait" });
  expect(days).toEqual(["25", "25", "23"]);
});

test("a second 429 needs Try again and leaving cancels the next wait", async ({ page }) => {
  const p = await fixedDay(page);
  let calls = 0;
  await page.route(path, (route) => {
    calls++;
    return route.fulfill({ status: 429, json: {} });
  });
  await openDay(page, waiting);
  const area = daily(page);
  await page.clock.fastForward(30500);
  await expect(area).toContainText("Could not load GitHub activity.");
  await page.clock.fastForward(61000);
  expect(calls).toBe(2);
  await retry(page).press("Enter");
  await page.clock.runFor(50);
  await expect(area).toContainText(waiting);
  await page.goto(p.root + "/projects");
  await page.clock.fastForward(61000);
  expect(calls).toBe(3);
});

test("a saved time zone change discards even complete earlier days", async ({ page }) => {
  const p = await fixedDay(page);
  const starts: string[] = [];
  await page.route(path, (route) => {
    const from = new URL(route.request().url()).searchParams.get("from")!;
    starts.push(from);
    return route.fulfill({ json: { data: sampleActivity([p.id], Date.parse(from)) } });
  });
  await openDay(page, "2 commits, 1 PR event");
  await move(page);
  await page.clock.runFor(550);
  await expect(daily(page)).toContainText("2 commits, 1 PR event");
  await expect(counts(page)).toHaveText("Open PRs1");
  await setE2eTimeZone(owner.email, "Europe/Sofia");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(daily(page)).toContainText("Loading GitHub");
  await expect(counts(page)).toHaveText("Open PRs");
  await page.clock.runFor(550);
  await expect(counts(page)).toHaveText("Open PRs1");
  expect(starts).toEqual([
    "2026-10-25T00:00:00.000Z",
    "2026-10-24T00:00:00.000Z",
    "2026-10-23T21:00:00.000Z",
  ]);
});

test("a device clock 40 seconds fast cannot advance the 429 retry", async ({ page }) => {
  const p = await fixedDay(page, 40000);
  let calls = 0;
  await page.route(path, (route) => {
    if (++calls === 1) return route.fulfill({ status: 429, json: {} });
    const from = new URL(route.request().url()).searchParams.get("from")!;
    return route.fulfill({ json: { data: sampleActivity([p.id], Date.parse(from)) } });
  });
  await openDay(page, waiting, "2026-10-25T18:00:50Z");
  await page.clock.fastForward(11000);
  await expect(daily(page)).toContainText(waiting);
  await move(page);
  await page.clock.fastForward(38500);
  await expect(daily(page)).toContainText(waiting);
  expect(calls).toBe(1);
  await page.clock.fastForward(1000);
  await expect(daily(page)).toContainText("2 commits, 1 PR event");
  expect(calls).toBe(2);
});

test("GitHub distinguishes both occurrences of a repeated hour on the phone and in details", async ({
  page,
}) => {
  const p = await prepareProject(page);
  await setE2eTimeZone(owner.email, "America/New_York");
  await page.setViewportSize({ width: 390, height: 844 });
  const data = sampleActivity([p.id], Date.parse("2026-11-01T04:00Z"));
  const project = data.projects[0]!;
  if (project.status !== "read") throw new Error();
  project.events[0]!.time = "2026-11-01T05:30:00Z";
  project.events[1]!.time = "2026-11-01T06:30:00Z";
  project.events.length = 2;
  await page.route(path, (route) => route.fulfill({ json: { data } }));
  await page.goto("/app");
  await page.getByLabel("Activity day", { exact: true }).fill("2026-11-01");
  const area = daily(page);
  const first = area.getByRole("button", { name: /Update dashboard/ });
  await expect(first).toHaveAttribute("title", /01:30:00 GMT-4/);
  await expect(area.getByRole("button", { name: /Review layout/ })).toHaveAttribute(
    "title",
    /01:30:00 GMT-5/,
  );
  await first.click();
  const links = area.getByRole("list", { name: "GitHub events" }).getByRole("link");
  await expect(links.first()).toContainText("01:30:00 GMT-4");
  await expect(links.last()).toContainText("01:30:00 GMT-5");
  await expectNoHorizontalScroll(page);
});

async function pilot(page: Page) {
  const account = E2E_USERS.githubPullRequests;
  await deleteE2eUsers([account.email]);
  await signUp(page, account);
  await page.goto("about:blank");
  await bindE2eGitHubPullRequestWorkspace();
  const response = await page.request.post(
    "/api/v1/workspaces/" + E2E_GITHUB_BINDING.workspaceId + "/projects",
    {
      headers: { origin: BASE_URL },
      data: { name: "Harbour", creationKey: randomUUID() },
    },
  );
  const { data } = await response.json();
  await seedGitHubRepository(data.id, true);
  await setE2eTimeZone(account.email, "UTC");
  await overviewClock(page, "2026-10-25T18:00:00Z", 0);
  return data as { id: string };
}

async function openPilotActivity(page: Page, id: string) {
  let reads = 0;
  const data = sampleActivity([id], Date.parse("2026-10-25T00:00Z"));
  await page.route(path, (route) => {
    if (++reads > 3) return route.fulfill({ status: 429, json: {} });
    return route.fulfill({ json: { data } });
  });
  await openDay(page, "2 commits, 1 PR event");
  await daily(page).getByRole("button", { name: "Show details" }).click();
  await expect(
    daily(page).getByRole("list", { name: "GitHub events" }).getByRole("link"),
  ).toHaveCount(3);
  return () => reads;
}

test("three new projects in one minute keep GitHub marks and open details", async ({ page }) => {
  const p = await pilot(page);
  const reads = await openPilotActivity(page, p.id);
  for (const name of ["North", "South", "West"]) {
    await page.getByRole("button", { name: "New project", exact: true }).press("Enter");
    await page.getByLabel("Project name").fill(name);
    await page.getByRole("button", { name: "Create project" }).press("Enter");
    await expect(page.locator("[data-project-row]").first()).toContainText(name);
    await expect(daily(page).getByRole("button", { name: /Update dashboard/ })).toBeVisible();
    await expect(daily(page).getByRole("link", { name: /Update dashboard/ })).toBeVisible();
    await page.clock.runFor(600);
    expect(reads()).toBe(1);
  }
});

test("loading more timer projects keeps activity for a newly visible repository", async ({
  page,
}) => {
  const p = await pilot(page);
  await withTestDatabase(async (db) => {
    const workspace = E2E_GITHUB_BINDING.workspaceId;
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt")
       SELECT gen_random_uuid(),$1,'Survey '||i,gen_random_uuid(),now()+interval '1 minute'
       FROM generate_series(1,50) i`,
      [workspace],
    );
    // Saved work puts Harbour in Recent projects before search returns its connection.
    await db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
       VALUES (gen_random_uuid(),$1,$2,gen_random_uuid(),'2026-10-25 10:00Z','2026-10-25 11:00Z',false,now())`,
      [workspace, p.id],
    );
  });
  const reads = await openPilotActivity(page, p.id);
  const row = page.locator("[data-project-row]").filter({ hasText: "Harbour" });
  await expect(row).toContainText("RepositoryUnknown");
  await page.getByRole("button", { name: "Start session", exact: true }).press("Enter");
  const more = page.getByRole("button", { name: "Load more timer projects" });
  await more.press("Enter");
  await expect(more).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(row).toContainText("Synthetic/Repo");
  await page.clock.runFor(600);
  expect(reads()).toBe(1);
  await expect(row).toContainText("Open PRs1");
  await expect(daily(page).getByRole("link", { name: /Update dashboard/ })).toBeVisible();
});

test("access loss removes links from saved days and the current day", async ({ page }) => {
  const p = await pilot(page);
  let denial: "needs_attention" | "no_permission" | undefined;
  await page.route(path, (route) => {
    const from = new URL(route.request().url()).searchParams.get("from")!;
    const data = denial
      ? { projects: [{ projectId: p.id, status: denial }] }
      : sampleActivity([p.id], Date.parse(from));
    return route.fulfill({ json: { data } });
  });
  const area = daily(page);
  await openDay(page, "2 commits, 1 PR event");
  await area.getByRole("button", { name: "Show details" }).click();
  await move(page);
  await page.clock.runFor(550);
  await expect(area).toContainText("Update dashboard");
  for (const status of ["needs_attention", "no_permission"] as const) {
    denial = status;
    await move(page);
    await page.clock.runFor(550);
    await expect(area).toContainText("Incomplete");
    await move(page, "Next");
    await expect(area).not.toContainText("Update dashboard");
    await expect(counts(page)).toHaveText("Open PRsUnknown");
    denial = undefined;
    await page.clock.runFor(550);
    await expect(area).toContainText("Update dashboard");
  }
  await withTestDatabase((db) =>
    db.query(
      'UPDATE "ProjectGitHubRepository" SET "accessLost"=true,url=null WHERE "projectId"=$1',
      [p.id],
    ),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("[data-project-row]")).toContainText("Needs attention");
  await expect(area).not.toContainText("Update dashboard");
  await expect(counts(page)).toHaveText("Open PRsUnknown");
});

test("a replacement repository discards the old count and a late answer", async ({ page }) => {
  const p = await pilot(page);
  let reads = 0;
  const held = gate(),
    sent = gate();
  await page.route(path, async (route) => {
    const data = sampleActivity(
      [p.id],
      Date.parse(new URL(route.request().url()).searchParams.get("from")!),
    );
    const project = data.projects[0]!;
    if (project.status !== "read") throw new Error();
    const read = ++reads;
    if (read === 2) await held.promise;
    if (read === 3) {
      project.events = [];
      project.openPullRequests = 2;
    }
    await route.fulfill({ json: { data } });
    if (read === 2) sent.resolve();
  });
  await openDay(page, "2 commits, 1 PR event");
  await expect(counts(page)).toHaveText("Open PRs1");
  await daily(page).getByRole("button", { name: "Show details" }).click();
  await move(page);
  await page.clock.runFor(550);
  await expect.poll(() => reads).toBe(2);
  await withTestDatabase((db) =>
    db.query(
      `UPDATE "ProjectGitHubRepository" SET name='Synthetic/Gamma',url='https://github.com/Synthetic/Gamma' WHERE "projectId"=$1`,
      [p.id],
    ),
  );
  await page.clock.fastForward(60000);
  await expect(page.locator("[data-project-row]")).toContainText("Synthetic/Gamma");
  held.resolve();
  await sent.promise;
  await expect(counts(page)).toHaveText("Open PRsUnknown");
  await page.clock.runFor(450);
  await expect(daily(page)).toContainText("Loading GitHub");
  expect(reads).toBe(2);
  await page.clock.runFor(100);
  await expect(counts(page)).toHaveText("Open PRs2");
  await expect(daily(page)).not.toContainText("Update dashboard");
  expect(reads).toBe(3);
  await withTestDatabase((db) =>
    db.query('DELETE FROM "ProjectGitHubRepository" WHERE "projectId"=$1', [p.id]),
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator("[data-project-row]")).toContainText("Unlinked");
  await expect(counts(page)).toHaveText("Open PRsUnknown");
});

test("a linked pilot repository with no activity cannot be connected again", async ({ page }) => {
  await pilot(page);
  await page.goto("/app");
  await expect(page.locator("[data-project-row]")).toContainText("Synthetic/Repo");
  await expect(counts(page)).toHaveText("Open PRsUnknown");
  await expect(daily(page)).not.toContainText("Connect GitHub");
  await expect(daily(page)).toContainText("GitHub activity is unavailable");
});

test("a mixed group identifies the merge project and focuses the first commit", async ({
  page,
}) => {
  const p = await fixedDay(page);
  const headers = { origin: BASE_URL };
  const other = await page.request.post(p.api + "/projects", {
    headers,
    data: { name: "Island", creationKey: randomUUID() },
  });
  const id = (await other.json()).data.id;
  await withTestDatabase((db) =>
    db.query(
      `UPDATE "Project" SET color=CASE WHEN id=$1 THEN 'blue' ELSE 'orange' END WHERE id IN ($1,$2)`,
      [p.id, id],
    ),
  );
  const data = sampleActivity([p.id, id], Date.parse("2026-10-25T00:00Z"));
  data.projects.forEach((project, i) => {
    if (project.status !== "read") throw new Error();
    const event = project.events[i ? 5 : 0]!;
    event.time = "2026-10-25T01:0" + i + ":00Z";
    project.events = [event];
  });
  await page.route(path, (route) => route.fulfill({ json: { data } }));
  await page.goto("/app");
  const group = daily(page).getByRole("button", { name: /PR merged × 1, Commit × 1/ });
  await group.press("Enter");
  await expect(page.locator("#github-event-0")).toBeFocused();
  const color = await page
    .locator("#github-event-1 svg")
    .evaluate((el) => getComputedStyle(el).color);
  await expect(group).toHaveCSS("color", color);
  await expect(group).toHaveAccessibleName(/Island/);
});

test("long GitHub totals fit at 320 pixels with double text", async ({ page }) => {
  const p = await fixedDay(page);
  const data = sampleActivity([p.id], Date.parse("2026-10-25T00:00Z"));
  const project = data.projects[0]!;
  if (project.status !== "read") throw new Error();
  project.events = Array(50).fill(project.events).flat();
  await page.route(path, (route) => route.fulfill({ json: { data } }));
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/app");
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  const total = daily(page).getByText("100 commits, 50 PR events", { exact: true });
  await expect(total).toBeVisible();
  await expectNoHorizontalScroll(page);
  expect(await total.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await daily(page).getByRole("button", { name: "Show details" }).click();
  await expectNoHorizontalScroll(page);
});
