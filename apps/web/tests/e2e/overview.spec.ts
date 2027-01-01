import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { herdrBaseline, herdrSignal } from "../fixtures/herdr-monitoring";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import {
  deleteE2eUsers,
  seedGitHubRepository,
  seedWorkspacePageTeams,
  setE2eTimeZone,
  withTestDatabase,
} from "./support/test-db";
import { personal } from "./support/project-pages";
import { enrollDevice, sendObservation } from "./support/enrollment";
import { scanAccessibility } from "./support/scan-accessibility";

const owner = E2E_USERS.teamPageOwner;
const headers = { origin: BASE_URL };
const main = (page: Page) => page.getByRole("main");
const metric = (page: Page, name: string) =>
  main(page)
    .locator("dt")
    .filter({ hasText: new RegExp("^" + name + "$") })
    .locator("xpath=following-sibling::dd[1]");
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const resume = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
  });
const rows = (page: Page) =>
  main(page).getByRole("list", { name: "Recent projects" }).getByRole("listitem");
const timer = (page: Page) => main(page).getByRole("region", { name: "Your timer" });
test.beforeEach(async () => deleteE2eUsers([owner.email]));
async function capture(page: Page, label: string) {
  for (const width of [1440, 360])
    for (const colorScheme of ["dark", "light"] as const) {
      await page.setViewportSize({ width, height: 960 });
      await page.emulateMedia({ colorScheme });
      await expectNoHorizontalScroll(page);
      await page.screenshot({
        path: test.info().outputPath(label + "-" + width + "-" + colorScheme + ".png"),
        fullPage: true,
        animations: "disabled",
      });
      expect(await scanAccessibility(page)).toEqual([]);
    }
}
test("a new account can use the checklist, Log time and New project from the keyboard", async ({
  page,
}) => {
  await signUp(page, owner);
  await expectPageCsp(page, await page.goto("/app?cursor=old"));
  await expect(timer(page)).toContainText("No timer");
  await expect(metric(page, "This month")).toHaveText("0 s");
  await expect(main(page)).toContainText("No active projects.");
  await expect(main(page).getByRole("link", { name: "Add a device" })).toHaveAttribute(
    "href",
    /herdr-devices$/,
  );
  await expect(metric(page, "Estimated earnings")).toHaveText("No amounts reported");
  await capture(page, "new");
  await main(page).getByRole("link", { name: "Log time" }).press("Enter");
  await expect(page).toHaveURL(/\/time\/new$/);
  await page.goBack();
  await expect(button(page, "New project")).toBeEnabled();
  await button(page, "New project").press("Enter");
  const field = page.getByLabel("Project name");
  await expect(field).toBeFocused();
  await field.fill("Harbour");
  await page.getByRole("button", { name: "Create project" }).press("Enter");
  await expect(rows(page)).toContainText("Harbour");
  await expect(rows(page)).toContainText("No work in 62 days");
  await expect(button(page, "New project")).toBeFocused();
});
async function full(page: Page) {
  const p = await personal(page, "North coast");
  const device = await enrollDevice(page, p.api + "/herdr-devices", "Studio");
  const baseline = herdrBaseline(Array.from({ length: 6 }, () => randomUUID()));
  await sendObservation(device.credential, baseline);
  await sendObservation(device.credential, herdrSignal(baseline, 1));
  await seedWorkspacePageTeams("teamPageOwner", "Private studio", 2);
  await seedGitHubRepository(p.id, true, "teamPageOwner");
  expect(
    (
      await page.request.post(p.project + "/rates", {
        headers,
        data: { revision: 0, amount: "60", currency: "EUR" },
      })
    ).ok(),
  ).toBe(true);
  // The pilot binding in the test server belongs to a different synthetic workspace.
  await page.route(p.api + "/projects/search", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    const item = json.data.items.find((row: { id: string }) => row.id === p.id);
    item.repository = { status: "connected", name: "Synthetic/Repo" };
    await route.fulfill({ response, json });
  });
  const now = new Date();
  const zone = now.getUTCHours() < 10 ? "Pacific/Kiritimati" : "UTC";
  await setE2eTimeZone(owner.email, zone);
  const day = new Date(now);
  day.setUTCHours(zone === "UTC" ? 0 : -14, 0, 0, 0);
  const names = [
    "North coast",
    "Lights",
    "Maps",
    "Maps",
    "W".repeat(200),
    "Older work",
    "Archived",
  ];
  await withTestDatabase(async (db) => {
    await db.query("BEGIN");
    for (const [index, name] of names.entries()) {
      const id = index ? randomUUID() : p.id;
      if (index)
        await db.query(
          'INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt","archivedAt") VALUES($1,$2,$3,gen_random_uuid(),now(),$4)',
          [id, p.workspaceId, name, index === 6 ? now : null],
        );
      const start = new Date(+day + index * 3600000);
      const end = new Date(+start + (7 - index) * 60000);
      const entry = randomUUID();
      const currency = ["EUR", "USD", null][index];
      await db.query(
        'INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt") VALUES($1,$2,$3,gen_random_uuid(),$4,$5,$6,now())',
        [entry, p.workspaceId, id, start, end, index < 3 ? true : index === 3 ? null : false],
      );
      if (index < 3)
        await db.query(
          'INSERT INTO "TimeEntryPriceSegment" ("workspaceId","entryId","startsAt","endsAt","rateAmount",currency,"rateRevision") VALUES($1,$2,$3,$4,$5,$6,$7)',
          [p.workspaceId, entry, start, end, currency ? 60 : null, currency, currency ? 1 : null],
        );
    }
    await db.query(
      'INSERT INTO "Task" (id,"workspaceId","projectId","creationKey",title,type,status,"updatedAt") VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),\'Plan survey\',\'FEATURE\',\'DONE\',now())',
      [p.workspaceId, p.id],
    );
    await db.query("COMMIT");
  });
  expect(
    (
      await page.request.patch(p.api + "/timer", {
        headers,
        data: {
          action: "start",
          projectId: p.id,
          requestKey: randomUUID(),
          revision: 0,
          description: "Map the northern route",
        },
      })
    ).ok(),
  ).toBe(true);
  await button(page, "Hide checklist").click();
  await expect(button(page, "Hide checklist")).toHaveCount(0);
  await expectPageCsp(page, await page.reload());
  return p;
}
test("saved time agrees with Time, Finances and Projects while active work stays separate", async ({
  page,
}) => {
  test.setTimeout(75000);
  const p = await full(page);
  await expect(rows(page)).toHaveCount(5);
  await expect(rows(page).first()).toContainText("1 of 1");
  await expect(rows(page).first()).toContainText("Synthetic/Repo");
  await expect(rows(page).first()).toContainText("7 min");
  await expect(rows(page).last()).toContainText("W".repeat(200));
  const maps = await rows(page)
    .locator("a")
    .getByText(/^Maps · /)
    .allTextContents();
  expect(new Set(maps).size).toBe(2);
  await expect(main(page)).not.toContainText(/Private studio|Archived|Older work/);
  await expect(main(page).getByRole("link", { name: "My teams" })).toHaveAttribute(
    "href",
    "/app/teams",
  );
  await expect(timer(page)).toContainText("Map the northern route");
  await expect(timer(page)).toContainText(/60(\.0+)? EUR per hour/);
  await expect(main(page).getByText("Needs attention", { exact: true })).toHaveCount(5);
  for (const label of ["Worked today", "This week", "This month"])
    await expect(metric(page, label)).toHaveText("28 min");
  await expect(metric(page, "Billable this month")).toHaveText("18 min");
  await expect(main(page)).toContainText("64.3%");
  await expect(main(page)).toContainText("Without a billing decision · 4 min");
  await expect(main(page)).toContainText("Billable work without a rate · 5 min");
  await expect(metric(page, "Estimated earnings")).toHaveText("7.00 EUR6.00 USD");
  await expect(main(page)).toContainText("Received this month");
  await capture(page, "full");
  await button(page, "Pause").press("Enter");
  await expect(timer(page)).toContainText("Paused");
  await expect(metric(page, "This month")).toHaveText("28 min");
  const total = await metric(page, "This month").innerText();
  const estimates = await metric(page, "Estimated earnings").innerText();
  await page.goto(p.root + "/time?period=month");
  await expect(metric(page, "Total tracked")).toHaveText(total);
  await page.goto(p.root + "/finances");
  const estimated = main(page)
    .locator("dl > div")
    .filter({ has: page.locator("dt").filter({ hasText: "Estimated earnings" }) });
  for (const amount of estimates.split("\n")) await expect(estimated).toContainText(amount);
  await page.goto(p.root + "/projects");
  await main(page).locator('summary[aria-label^="Tracked time"]').click();
  await main(page).getByRole("link", { name: "This month", exact: true }).click();
  await expect(main(page).getByRole("listitem").filter({ hasText: "North coast" })).toContainText(
    "This month7 min",
  );
});
const paths = ["timer", "daily-work", "finance-history", "projects/search", "herdr-monitoring"];
test("opening, a quiet minute and a return each read the five sources once without GitHub", async ({
  page,
}) => {
  const p = await personal(page);
  await seedGitHubRepository(p.id, true, "teamPageOwner");
  await page.clock.install();
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/v1/")) requests.push(new URL(r.url()).pathname);
  });
  await page.goto("/app");
  async function check(n: number) {
    await expect
      .poll(() => paths.map((path) => requests.filter((r) => r === p.api + "/" + path).length))
      .toEqual(paths.map(() => n));
    await expect(main(page)).not.toContainText("Loading ");
    expect(
      requests.filter((path) => path.includes("github") || path.endsWith("project-figures")),
    ).toEqual([]);
  }
  await check(1);
  const initial = requests.filter((r) => r === "/api/v1/me").length;
  await page.clock.fastForward(60000);
  await check(2);
  expect(requests.filter((r) => r === "/api/v1/me")).toHaveLength(initial);
  await page.evaluate(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    window.dispatchEvent(new Event("focus"));
  });
  await check(3);
  expect(requests.filter((r) => r === "/api/v1/me")).toHaveLength(initial + 1);
});
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}
for (const [path, label] of [
  ["timer", "the timer"],
  ["daily-work", "tracked time"],
  ["finance-history", "earnings"],
  ["projects/search", "projects"],
  ["herdr-monitoring", "AI agents"],
] as const) {
  test("slow and failed reads recover independently for " + label, async ({ page }) => {
    const p = await personal(page);
    const held = gate();
    const requests: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes(p.api)) requests.push(new URL(r.url()).pathname);
    });
    await page.route(
      (url) => url.pathname === p.api + "/" + path,
      async (route) => {
        await held.wait;
        await route.fulfill({ status: 500, json: {} });
      },
      { times: 1 },
    );
    await page.goto("/app");
    async function available(skip?: string) {
      if (skip !== "timer") await expect(timer(page)).toContainText("No timer");
      if (skip !== "daily-work") await expect(metric(page, "Worked today")).toHaveText("0 s");
      if (skip !== "finance-history")
        await expect(metric(page, "Estimated earnings")).toHaveText("No amounts reported");
      if (skip !== "projects/search") await expect(rows(page)).toContainText("Coastal survey");
      if (skip !== "herdr-monitoring") await expect(main(page)).toContainText("Add a device");
    }
    await available(path);
    held.open();
    await expect(main(page)).toContainText("Could not load " + label + ".");
    if (path === "daily-work" || path === "finance-history")
      await expect(
        metric(page, path === "daily-work" ? "This month" : "Estimated earnings"),
      ).toHaveText("Unknown");
    requests.length = 0;
    await button(page, "Try again").press("Enter");
    await available();
    expect(requests).toEqual([p.api + "/" + path]);
  });
}

test("a Monday month boundary and a changed zone invalidate both dated answers", async ({
  page,
}) => {
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "Pacific/Kiritimati");
  await page.clock.install({ time: new Date("2026-05-31T09:59:30Z") });
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt") VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),'2026-05-31T09:00Z','2026-05-31T09:10Z',false,now())`,
      [p.workspaceId, p.id],
    ),
  );
  await page.goto("/app");
  await expect(metric(page, "This week")).toHaveText("10 min");
  await expect(metric(page, "This month")).toHaveText("10 min");
  await expect(metric(page, "Estimated earnings")).toHaveText("No amounts reported");
  const old = gate(),
    seen = gate(),
    money = gate();
  await page.route(
    "**/daily-work?*",
    async (route) => {
      const response = await route.fetch();
      seen.open();
      await old.wait;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await resume(page);
  await seen.wait;
  await page.route(
    "**/finance-history?*",
    async (route) => {
      expect(new URL(route.request().url()).searchParams.get("from")).toBe("2026-06-01");
      await money.wait;
      await route.continue();
    },
    { times: 1 },
  );
  await page.clock.setSystemTime(new Date("2026-05-31T10:00:01Z"));
  await resume(page);
  await expect(metric(page, "This week")).toHaveText("0 s");
  await expect(metric(page, "Estimated earnings")).toHaveText("Unknown");
  old.open();
  money.open();
  await expect(metric(page, "Estimated earnings")).toHaveText("No amounts reported");
  await expect(metric(page, "This month")).toHaveText("0 s");
  await expect(rows(page)).toContainText("Yesterday");
  await setE2eTimeZone(owner.email, "Invalid/Zone");
  await resume(page);
  await expect(main(page)).toContainText("The server used UTC.");
  await expect(metric(page, "This month")).toHaveText("10 min");
});
test("an external stop cannot show saved work beside the old clock", async ({ page }) => {
  const p = await personal(page);
  await page.reload();
  await timer(page).getByRole("combobox").selectOption(p.id);
  await button(page, "Start timer").click();
  await expect(timer(page)).toContainText("Timer started.");
  await expect(timer(page).getByRole("timer")).not.toHaveText("00:00:00");
  await expect(metric(page, "This month")).toHaveText("0 s");
  const other = await page.context().newPage();
  await other.goto(p.root + "/time");
  await expect(button(other, "Stop")).toBeEnabled();
  await button(other, "Stop").click();
  await expect(timer(other)).toContainText("Timer stopped.");
  const held = gate();
  let reads = 0;
  page.on("request", (r) => {
    if (r.url().includes("/daily-work?")) reads++;
  });
  await page.route(
    p.api + "/timer",
    async (route) => {
      await held.wait;
      await route.continue();
    },
    { times: 1 },
  );
  const received = page.waitForResponse((r) => r.url().includes("/daily-work?"));
  await resume(page);
  await (await received).finished();
  await expect(timer(page)).toContainText("Working");
  await expect(metric(page, "This month")).toHaveText("0 s");
  held.open();
  await expect(timer(page)).toContainText("No timer");
  await expect(metric(page, "This month")).toHaveText(/^[1-9]/);
  expect(reads).toBe(2);
  const total = await metric(page, "This month").innerText();
  await resume(page);
  await expect.poll(() => reads).toBe(3);
  await expect(metric(page, "This month")).toHaveText(total);
  await other.close();
});
test("timer drafts survive navigation and retries preserve each change", async ({ page }) => {
  const p = await personal(page);
  await page.goto(p.root + "/projects");
  await expect(main(page).getByRole("list", { name: "Projects" })).toContainText("Coastal survey");
  await page.goto("/app");
  await timer(page).getByRole("combobox").selectOption(p.id);
  const description = timer(page).getByRole("textbox", { name: /Description/ });
  await description.fill("First route");
  const other = await page.context().newPage();
  await other.goto(p.settings);
  expect(
    (
      await other.request.patch(p.project, { headers, data: { revision: 0, name: "New harbour" } })
    ).ok(),
  ).toBe(true);
  await other.close();
  await resume(page);
  await expect(rows(page)).toContainText("New harbour");
  await expect(timer(page).getByRole("combobox")).toHaveValue(p.id);
  await expect(description).toHaveValue("First route");
  const dialogs: string[] = [];
  page.on("dialog", async (d) => {
    dialogs.push(d.type());
    await d.dismiss();
  });
  await main(page).getByRole("link", { name: "Log time" }).click();
  await page.evaluate(() => location.reload());
  await expect.poll(() => dialogs.length).toBe(2);
  await page.evaluate(() => history.back());
  await expect.poll(() => dialogs.length).toBe(3);
  expect(dialogs).toEqual(["beforeunload", "beforeunload", "beforeunload"]);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByRole("button", { name: "Stay" }).click();
  await expect(description).toHaveValue("First route");
  async function change(name: string) {
    const attempts: string[] = [];
    const url = p.api + "/timer" + (name === "Save details" ? "/details" : "");
    await page.route(url, async (route) => {
      if (route.request().method() === "GET") return route.continue();
      attempts.push(route.request().postData()!);
      if (attempts.length === 1) return route.fulfill({ status: 409, json: {} });
      if (attempts.length === 2) {
        expect((await route.fetch()).ok()).toBe(true);
        return route.abort();
      }
      return route.continue();
    });
    await button(page, name).press("Enter");
    await expect(timer(page).getByRole("alert")).toContainText("Check the current timer");
    await expect(button(page, name)).toBeEnabled();
    await button(page, name).press("Enter");
    await expect(timer(page).getByRole("alert")).toContainText("did not confirm");
    await button(page, "Retry timer change").press("Enter");
    await expect(button(page, "Retry timer change")).toHaveCount(0);
    expect(attempts).toHaveLength(3);
    expect(attempts[2]).toBe(attempts[1]);
    await page.unroute(url);
  }
  await page.route(p.project + "/rates?*", (route) => route.fulfill({ status: 500, json: {} }), {
    times: 1,
  });
  await change("Start timer");
  await expect(timer(page)).toContainText("New harbour");
  await expect(timer(page)).toContainText("Saved rate · Unknown");
  await expect(main(page)).toContainText("Could not load the rate.");
  await button(page, "Try again").click();
  await expect(timer(page)).toContainText("Saved rate · No rate");
  await button(page, "Edit details").click();
  await description.fill("Second route");
  await button(page, "Cancel").click();
  expect(dialogs.at(-1)).toBe("confirm");
  await resume(page);
  await expect(description).toHaveValue("Second route");
  await change("Save details");
  await change("Pause");
  await change("Resume");
  await change("Stop");
  await expect(timer(page)).toContainText("No timer");
});
test("checklist and project retries preserve intent, including repeated presses", async ({
  page,
}) => {
  const p = await personal(page);
  for (const [url, name, refused, lost] of [
    ["/api/v1/account/onboarding", "Hide checklist", "Could not confirm", "Could not confirm"],
    [p.api + "/projects", "Create project", "Check the values", "could not confirm"],
  ] as const) {
    const attempts: string[] = [];
    await page.route(url, async (route) => {
      attempts.push(route.request().postData()!);
      if (attempts.length === 1) return route.fulfill({ status: 400, json: {} });
      if (attempts.length === 2) {
        expect((await route.fetch()).ok()).toBe(true);
        return route.abort();
      }
      return route.continue();
    });
    if (name === "Create project") {
      await button(page, "New project").click();
      const field = page.getByLabel("Project name");
      await field.fill("Channel");
      page.once("dialog", (d) => d.dismiss());
      await field.press("Escape");
      await expect(field).toHaveValue("Channel");
    }
    const submit = button(page, name);
    await submit.press("Enter");
    await expect(main(page).getByRole("alert")).toContainText(refused);
    await submit.press("Enter");
    await expect(main(page).getByRole("alert")).toContainText(lost);
    await submit.dblclick();
    if (name === "Create project") {
      await expect(main(page).getByRole("alert")).toContainText("already saved");
      page.once("dialog", (d) => d.accept());
      await button(page, "Cancel").click();
      await expect(rows(page).filter({ hasText: "Channel" })).toHaveCount(1);
    } else await expect(submit).toHaveCount(0);
    expect(attempts).toHaveLength(3);
    expect(attempts[2]).toBe(attempts[1]);
  }
});
test("work outside the first search page wins over updates and ties use the project name", async ({
  page,
}) => {
  const p = await personal(page, "Beacon");
  await withTestDatabase(async (db) => {
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt")
 SELECT gen_random_uuid(),$1,'Idle '||i,gen_random_uuid(),now()+i*interval '1 minute' FROM generate_series(1,51) i`,
      [p.workspaceId],
    );
    await db.query(
      `INSERT INTO "Project" (id,"workspaceId",name,"creationKey","updatedAt") VALUES(gen_random_uuid(),$1,'Anchor',gen_random_uuid(),now())`,
      [p.workspaceId],
    );
    await db.query(
      `INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
 SELECT gen_random_uuid(),$1,id,gen_random_uuid(),current_date+interval '1 hour',current_date+interval '2 hours',false,now() FROM "Project" WHERE "workspaceId"=$1 AND name IN ('Beacon','Anchor')`,
      [p.workspaceId],
    );
  });
  const details: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "GET" && r.url().includes(p.api + "/projects/")) details.push(r.url());
  });
  await page.reload();
  await expect(rows(page).first()).toContainText("Anchor");
  await expect(rows(page).nth(1)).toContainText("Beacon");
  await expect(rows(page).nth(1)).toContainText("Unknown");
  await expect(rows(page).nth(2)).toContainText("Idle 51");
  await expect(rows(page).nth(2)).toContainText("No work in 62 days");
  expect(details).toHaveLength(2);
  await rows(page).nth(1).getByRole("link").press("Enter");
  await expect(page).toHaveURL(p.path);
});

test("sign-out in a second tab clears Overview before Back, Forward and another account", async ({
  page,
}) => {
  const member = E2E_USERS.teamPageMember;
  await deleteE2eUsers([member.email]);
  const p = await personal(page);
  await page.goto(p.root + "/projects");
  await expect(main(page)).toContainText("Coastal survey");
  await page.goto("/app");
  await expect(rows(page)).toContainText("Coastal survey");
  const other = await page.context().newPage();
  await other.goto("/app");
  await expect(timer(other)).toContainText("No timer");
  await other.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(other).toHaveURL("/sign-in");
  await resume(page);
  await expect(page).toHaveURL("/sign-in");
  await page.goBack();
  await expect(page.locator("#page-account")).toHaveCount(0);
  await signUp(other, member);
  await page.goForward();
  await expect(page.locator("body")).not.toContainText("Coastal survey");
  await page.goto("/app");
  await expect(main(page)).toContainText("No active projects.");
  await expect(page.locator("body")).not.toContainText("Coastal survey");
  await other.close();
  await deleteE2eUsers([member.email]);
});
