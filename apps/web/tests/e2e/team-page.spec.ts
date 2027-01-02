import { checkDraftSignOut } from "./support/unsaved-sign-out";
import { menuItem } from "./support/frame";
import { beforeReady } from "./support/before-ready";
import { randomUUID } from "node:crypto";
import type { Browser, Page, Route } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import {
  capturedMail,
  expect,
  expectNoHorizontalScroll,
  signIn,
  signUp,
  test,
} from "./support/fixtures";
import { deleteE2eUsers, seedTaskPages, withTestDatabase } from "./support/test-db";
import { scanAccessibility } from "./support/scan-accessibility";

const owner = E2E_USERS.teamPageOwner;
const member = E2E_USERS.teamPageMember;
const other = E2E_USERS.teamPageOther;
const headers = { origin: BASE_URL };
const management = "Manage members and invitations";
const labels = [
  "Share online presence",
  "Share working or paused status",
  "Share active project",
  "Share last-active range",
] as const;
const subjects = [
  "Online presence sharing",
  "Work status sharing",
  "Project sharing",
  "Last-active sharing",
];
const toggle = (page: Page, index: number) =>
  page.getByRole("switch", { name: labels[index], exact: true });
const rows = (page: Page) => page.locator("tbody tr");
const person = (page: Page, name: string) =>
  page.getByRole("row").filter({ hasText: name }).getByRole("button");
const preview = (page: Page) => page.locator("main dl");
const status = (page: Page) => page.getByRole("main").getByRole("status");
const overview = "**/team-overview?*";
const live = (page: Page) => page.waitForResponse((r) => r.url().includes("/team-overview?"));
const role = (id: string, value: string) =>
  withTestDatabase((db) =>
    db.query('UPDATE "WorkspaceMember" SET role=$2 WHERE "workspaceId"=$1 AND role<>\'OWNER\'', [
      id,
      value,
    ]),
  );
const idOf = async (page: Page) =>
  (await (await page.request.get("/api/v1/me")).json()).data.user.id as string;

test.beforeEach(async () => {
  await deleteE2eUsers([owner.email, member.email, other.email]);
});

async function setup(page: Page, browser: Browser) {
  const lead = await (await browser.newContext({ baseURL: BASE_URL })).newPage();
  await signUp(lead, owner);
  await signUp(page, member);
  const { workspaceId: id, id: project } = await seedTaskPages("teamPageMember");
  const base = "/app/workspaces/" + id;
  const api = "/api/v1/workspaces/" + id;
  const team = base + "/team";
  const sharing = team + "/sharing";
  const uid = await idOf(page);
  return { id, uid, base, team, sharing, api, project, lead };
}

async function checkView(page: Page, view: string, width: number, theme: string) {
  await expectNoHorizontalScroll(page);
  expect(await scanAccessibility(page)).toEqual([]);
  const path = [view, theme, width].join("-") + ".png";
  await page.screenshot({
    path: test.info().outputPath(path),
    animations: "disabled",
    fullPage: view !== "panel",
  });
}

async function timer(id: string, project: string, uid: string) {
  await withTestDatabase((db) =>
    db.query(
      `INSERT INTO "TeamProjectTimer" ("workspaceId","projectId","userId",revision,"runningSince","lastTransitionAt") VALUES($1,$2,$3,1,date_trunc('second',now()),date_trunc('second',now()))`,
      [id, project, uid],
    ),
  );
}

test("Members, details and Sharing support keyboard input, both themes and narrow screens", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const { id, uid, project, lead, team, sharing } = await setup(page, browser);
  try {
    await timer(id, project, uid);
    await withTestDatabase((db) =>
      db.query(
        `UPDATE "WorkspaceMember" SET "shareWorkStatus"=true,"shareWorkProject"=true,"shareOnlinePresence"=true,"onlineUntil"=now()+interval '5 minutes',"shareLastActive"=true,"lastActiveHour"=date_trunc('hour',now()) WHERE "workspaceId"=$1 AND "userId"=$2`,
        [id, uid],
      ),
    );
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: width === 360 ? 800 : 960 });
        if (width === 360 && colorScheme === "dark") {
          const role = page.getByRole("combobox", { name: "Role", exact: true });
          await beforeReady(page, team, () => expect(role).toBeDisabled());
          await expect(role).toBeEnabled();
        } else await page.goto(team);
        const mine = person(page, member.name);
        await expect(mine).toContainText("You");
        await expect(page.getByRole("link", { name: management })).toHaveCount(0);
        await expect(rows(page).filter({ hasText: member.name })).toContainText("Atlas mobile");
        await checkView(page, "members", width, colorScheme);
        const read = page.waitForRequest("**/api/v1/tasks/search");
        await mine.press("Enter");
        expect((await read).postDataJSON()).toEqual({
          workspaceId: id,
          assignee: uid,
          sort: "status",
          limit: 50,
        });
        const panel = page.getByRole("dialog", { name: "Member details" });
        await expect(panel.getByRole("listitem").getByRole("link")).toHaveText([
          "Design a route planner",
          "Repair offline sync",
          "Publish beta notes",
        ]);
        await expect(panel).toContainText(
          "Assignments reflect the task list. They do not show what someone is working on now.",
        );
        await checkView(page, "panel", width, colorScheme);
        await page.keyboard.press("Escape");
        // The browser restores focus before the panel's close handler runs.
        await expect(page.getByText("Member details", { exact: true })).toHaveCount(0);
        await expect(mine).toBeFocused();
        await page.getByRole("link", { name: "Sharing", exact: true }).press("Enter");
        await expect(preview(page)).toContainText("Atlas mobile");
        await expect(toggle(page, 3)).toBeChecked();
        await checkView(page, "sharing", width, colorScheme);
      }
    }
    await page.goto(team);
    await person(page, owner.name).click();
    const ownerId = await idOf(lead);
    await page.getByRole("link", { name: "View all assigned tasks" }).click();
    await expect(page.getByRole("combobox", { name: "Assignee", exact: true })).toHaveValue(
      ownerId,
    );
    await expect(page).toHaveURL(new RegExp("team=" + id + "&sort=status&assignee=" + ownerId));
    await page.reload();
    await expect(page.getByRole("combobox", { name: "Assignee", exact: true })).toHaveValue(
      ownerId,
    );
    await page.goto(sharing);
    await toggle(page, 3).press("Space");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(toggle(page, 3)).toBeChecked();
    await toggle(page, 3).click();
    await page.getByRole("button", { name: "Turn off and delete" }).click();
    await expect(toggle(page, 3)).not.toBeChecked();
    await expect(preview(page)).not.toContainText("Within");
    await toggle(page, 1).click();
    await expect(toggle(page, 2)).toBeDisabled();
    await expect(toggle(page, 2)).not.toBeChecked();
  } finally {
    await lead.context().close();
  }
});

test("A Member can distinguish an Admin from an Owner with the same name on Tasks", async ({
  page,
  browser,
}) => {
  const { team, id, lead } = await setup(page, browser);
  const admin = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(admin, { ...other, name: owner.name });
    const adminId = await idOf(admin);
    await withTestDatabase((db) =>
      db.query(
        `INSERT INTO "WorkspaceMember" ("workspaceId","userId",role,"updatedAt") VALUES($1,$2,'ADMIN',now())`,
        [id, adminId],
      ),
    );
    await page.goto(team);
    await person(page, "Admin").click();
    await expect(page.getByRole("dialog")).toContainText(owner.name);
    await page.getByRole("link", { name: "View all assigned tasks" }).click();
    const assignee = page.getByRole("combobox", { name: "Assignee", exact: true });
    await expect(assignee).toHaveValue(adminId);
    await expect(assignee.locator("option:checked")).toHaveText(owner.name + " · Admin");
    await expect(assignee.getByRole("option", { name: owner.name + " · Owner" })).toHaveCount(1);
  } finally {
    await admin.close();
    await lead.context().close();
  }
});

test("The two reasons for empty activity have identical answers and identical pages. Each consent exposes only its field", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const { id, uid, project, lead, team, api } = await setup(page, browser);
  try {
    const update = (
      online: boolean,
      status: boolean,
      project: boolean,
      last: boolean,
      active: boolean,
    ) =>
      withTestDatabase((db) =>
        db.query(
          `UPDATE "WorkspaceMember" SET "shareOnlinePresence"=$2,"shareWorkStatus"=$3,"shareWorkProject"=$4,"shareLastActive"=$5,
 "onlineUntil"=CASE WHEN $2 AND $6 THEN now()+interval '1 minute' END,
 "lastActiveHour"=CASE WHEN $5 AND $6 THEN date_trunc('hour',now()) END WHERE "workspaceId"=$1 AND "userId"=$7`,
          [id, online, status, project, last, active, uid],
        ),
      );
    async function view() {
      const reply = live(lead);
      await lead.goto(team);
      const json = await (await reply).json();
      await expect(rows(lead)).toHaveCount(2);
      await expect(lead.getByText("Members choose what they share.")).toHaveCount(1);
      await person(lead, member.name).click();
      await expect(lead.getByRole("dialog").getByRole("listitem")).toHaveCount(3);
      const html = await lead.getByRole("main").innerHTML();
      expect(html).not.toMatch(
        /membershipVersion|not shared|offline(?! sync)|no timer|current task|@example|shareLastActive/i,
      );
      return { json, html };
    }
    const empty = await view();
    await update(true, true, true, true, false);
    expect(await view()).toEqual(empty);
    await timer(id, project, uid);
    for (const online of [true, false])
      for (const work of [0, 1, 2])
        for (const last of [true, false]) {
          await update(online, work > 0, work === 2, last, true);
          await lead.goto(team);
          const row = rows(lead).filter({ hasText: member.name });
          await expect(row.locator("td > div")).toHaveText([
            "Member",
            online ? "Online" : "—",
            work ? "Working" : "—",
            work === 2 ? "Atlas mobile" : "—",
            last ? "Within the last hour" : "—",
          ]);
        }
    await update(true, true, true, true, true);
    await lead.reload();
    await lead.getByRole("combobox", { name: "Project", exact: true }).selectOption(project);
    await lead.getByRole("combobox", { name: "Role", exact: true }).selectOption("MEMBER");
    await lead.getByRole("combobox", { name: "Work status", exact: true }).selectOption("Working");
    await expect(rows(lead)).toHaveCount(1);
    await lead.reload();
    await expect(lead).toHaveURL(team + "?project=" + project + "&role=MEMBER&status=Working");
    await expect(rows(lead)).toHaveCount(1);
    await lead.getByRole("button", { name: "Clear filters" }).click();
    await lead
      .getByRole("combobox", { name: "Work status", exact: true })
      .selectOption({ label: "No shared status" });
    await expect(rows(lead)).toHaveCount(1);
    await expect(rows(lead)).toContainText(owner.name);
    expect((await lead.request.get(api + "/team-overview")).ok()).toBe(true);
  } finally {
    await lead.context().close();
  }
});

test("Only current Team members reach either tab or the old addresses", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const { id, lead, team, base, api, sharing, uid } = await setup(page, browser);
  const outsider = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(outsider, other);
    for (const roleName of ["OWNER", "ADMIN", "MEMBER", "VIEWER"]) {
      const actor = roleName === "OWNER" ? lead : page;
      if (actor === page) await role(id, roleName);
      await actor.goto(team);
      await expect(rows(actor)).toHaveCount(2);
      await expect(actor.getByRole("link", { name: management })).toHaveCount(
        actor === lead ? 1 : 0,
      );
      await expect(
        actor.locator("aside").getByRole("link", { name: "Team", exact: true }),
      ).toHaveAttribute("aria-current", "page");
      for (const old of ["presence", "work-status"]) {
        await actor.goto(base + "/" + old);
        await expect(actor).toHaveURL(sharing);
        await expect(actor.getByRole("switch")).toHaveCount(4);
      }
    }
    await role(id, "MEMBER");
    const personal = (await (await page.request.get("/api/v1/workspaces")).json()).data.find(
      (item: { type: string }) => item.type === "PERSONAL",
    );
    const former = await page.context().newPage();
    await former.goto(team);
    await person(former, owner.name).click();
    const version = (await (await page.request.get(api + "/presence")).json()).data
      .membershipVersion;
    await lead.goto(team);
    await person(lead, member.name).dblclick();
    expect(
      (
        await lead.request.delete(api + "/members", {
          headers,
          data: { userId: uid, membershipVersion: version },
        })
      ).ok(),
    ).toBe(true);
    await expect(former.getByRole("heading", { name: "Page not found" })).toBeVisible({
      timeout: 10000,
    });
    expect(await former.content()).not.toContain(owner.name);
    await expect(lead.getByRole("dialog")).toHaveCount(0);
    await expect(rows(lead)).toHaveCount(1);
    await expect(lead.getByRole("heading", { name: "Members", exact: true })).toBeFocused();
    for (const path of ["team", "team/sharing", "presence", "work-status"]) {
      for (const [actor, key] of [
        [page, id],
        [outsider, id],
        [lead, randomUUID()],
        [page, "invalid"],
        [page, personal.id],
      ] as const) {
        const target = "/app/workspaces/" + key + "/" + path;
        await actor.goto(target);
        await expect(actor.getByRole("heading", { name: "Page not found" })).toBeVisible();
        await expect(actor).toHaveURL(target);
        await expect(actor.getByRole("switch")).toHaveCount(0);
        // Personal has a Team link to the team list, never a link into a Team.
        const teamLink = actor.locator("aside").getByRole("link", { name: "Team", exact: true });
        if (key === personal.id) await expect(teamLink).toHaveAttribute("href", "/app/teams");
        else await expect(teamLink).toHaveCount(0);
        await expect(actor.locator('aside a[href$="/team"]')).toHaveCount(0);
      }
    }
  } finally {
    await lead.context().close();
    await outsider.close();
  }
});

async function visibility(page: Page, value: string) {
  await page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
  }, value);
}

test("Work status and project filters pause until live values return", async ({
  page,
  browser,
}) => {
  const { team, id, lead, uid, project } = await setup(page, browser);
  try {
    await timer(id, project, uid);
    await withTestDatabase((db) =>
      db.query(
        'UPDATE "WorkspaceMember" SET "shareWorkStatus"=true, "shareWorkProject"=true WHERE "workspaceId"=$1 AND "userId"=$2',
        [id, uid],
      ),
    );
    await page.goto(team);
    await expect(rows(page).filter({ hasText: "Working" })).toHaveCount(1);
    const work = page.getByRole("combobox", { name: "Work status", exact: true });
    const activeProject = page.getByRole("combobox", { name: "Project", exact: true });
    await work.selectOption("Working");
    await activeProject.selectOption(project);
    await expect(rows(page)).toHaveCount(1);
    await work.focus();
    await visibility(page, "hidden");
    const pending = new Promise<Route>((resolve) => {
      void page.route(overview, resolve, { times: 1 });
    });
    await visibility(page, "visible");
    const request = await pending;
    await expect(rows(page)).toHaveCount(2, { timeout: 2000 });
    await expect(page.getByText("No matching members")).toHaveCount(0);
    await expect(
      page.getByText(/Work status and project filters are paused until live status loads/),
    ).toBeVisible();
    await expect(rows(page).filter({ hasText: /Working|Atlas mobile/ })).toHaveCount(0);
    await expect(work).toBeFocused();
    await request.continue();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText("Working");
    await expect(activeProject).toHaveValue(project);
    await expect(work).toHaveValue("Working");
    await expect(page.getByText(/filters are paused/)).toHaveCount(0);
    await page.route(overview, (route) => route.fulfill({ status: 503 }));
    await visibility(page, "hidden");
    await visibility(page, "visible");
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "Live status is unavailable. Work status and project filters are paused.",
    );
    await expect(rows(page)).toHaveCount(2);
    await page.getByRole("combobox", { name: "Role", exact: true }).selectOption("OWNER");
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText(owner.name);
  } finally {
    await lead.context().close();
  }
});

test("Paging, equal names, local filters, focus and expiry keep the right member in view", async ({
  page,
  browser,
}) => {
  test.setTimeout(90000);
  const { team, id, lead, uid, project } = await setup(page, browser);
  try {
    await timer(id, project, uid);
    await withTestDatabase((db) =>
      db.query(
        'UPDATE "WorkspaceMember" SET "shareWorkStatus"=true WHERE "workspaceId"=$1 AND "userId"=$2',
        [id, uid],
      ),
    );
    const long = "R".repeat(200);
    const original = await (
      await page.request.get("/api/v1/workspaces/" + id + "/team-overview")
    ).json();
    const group = Array.from({ length: 99 }, (_, i) => ({
      userId: randomUUID(),
      name: i === 0 ? member.name : i === 1 ? long : "Ann " + i,
      role: "MEMBER",
      isYou: false,
      online: null,
      workStatus: null,
      project: null,
      lastActive: null,
    }));
    let total = 100;
    let fail = false;
    let hold = false;
    let count = 0;
    await page.route(overview, async (route) => {
      count++;
      const query = new URL(route.request().url()).searchParams;
      expect(query.get("limit")).toBe("100");
      if (hold) await new Promise((resolve) => setTimeout(resolve, 3000));
      if (fail) return route.fulfill({ status: 503 });
      const later = query.get("cursor") === "second";
      await route.fulfill({
        json: {
          data: later
            ? [original.data.find((item: { isYou: boolean }) => item.isYou)]
            : [
                ...group.slice(0, total - 2),
                ...original.data.filter((item: { isYou: boolean }) => total === 100 || !item.isYou),
              ],
          pagination: { nextCursor: !later && total === 101 ? "second" : null },
        },
      });
    });
    await page.goto(team);
    await expect(rows(page)).toHaveCount(100);
    await expect(page.getByRole("link", { name: "Next page" })).toHaveCount(0);
    const search = page.getByRole("searchbox", { name: "Search members" });
    await search.fill(long);
    await page.setViewportSize({ width: 360, height: 800 });
    await expect(rows(page)).toHaveCount(1);
    await expectNoHorizontalScroll(page);
    await search.fill(member.name);
    expect(page.url()).toBe(BASE_URL + team);
    const me = person(page, uid.slice(-8));
    await expect(rows(page)).toHaveCount(2);
    await expect(me).toContainText("You");
    await me.dblclick();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(uid.slice(-8));
    await expect(dialog).toContainText("Working");
    await expect(dialog.getByRole("listitem")).toHaveCount(3);
    fail = true;
    await expect(dialog).toContainText("Live status is unavailable.", { timeout: 6500 });
    await expect(dialog).not.toContainText("Working");
    await expect(dialog).toContainText(member.name);
    await page.keyboard.press("Escape");
    await expect(me).toBeFocused();
    await expect(search).toHaveValue(member.name);
    await search.focus();
    fail = false;
    await live(page);
    await expect(search).toBeFocused();
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).filter({ hasText: "Working" })).toHaveCount(1);
    hold = true;
    await expect(page.getByText("Live status is unavailable.")).toBeVisible({ timeout: 6200 });
    await expect(rows(page).filter({ hasText: "Working" })).toHaveCount(0);
    hold = false;
    await expect(rows(page).filter({ hasText: "Working" })).toHaveCount(1);
    await expect(search).toBeFocused();
    await search.fill("");

    await visibility(page, "hidden");
    await expect(rows(page).filter({ hasText: "Working" })).toHaveCount(0);
    const hiddenCount = count;
    await page.waitForTimeout(4300);
    expect(count).toBe(hiddenCount);
    total = 101;
    await visibility(page, "visible");
    await expect(page.getByText("100 of 100 members on this page")).toBeVisible();
    await page.getByRole("link", { name: "Next page" }).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByText("1 of 1 member on this page")).toBeVisible();
    await page.getByRole("link", { name: "First page" }).click();
    await expect(rows(page)).toHaveCount(100);
    await page.goto(team + "/sharing");
    await expect(preview(page)).toContainText("Working");
  } finally {
    await lead.context().close();
  }
});

test("Each switch reconciles refused, lost and late replies and blocks double presses", async ({
  page,
  browser,
}) => {
  test.setTimeout(90000);
  const { lead, sharing, api } = await setup(page, browser);
  try {
    await page.goto(sharing);
    await expect(toggle(page, 2)).toBeDisabled();
    let mode = "refused";
    let writes = 0;
    let release!: () => void;
    let delayed: Promise<void>;
    await page.route("**/api/v1/workspaces/*/*", async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      writes++;
      if (mode === "refused") return route.fulfill({ status: 400 });
      if (mode === "conflict") return route.fulfill({ status: 409 });
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      if (mode === "lost") return route.abort();
      await delayed;
      await route.fulfill({ response });
    });
    for (const index of [0, 1, 2, 3]) {
      const control = toggle(page, index);
      await expect(control).not.toBeChecked();
      mode = "refused";
      await control.click();
      await expect(status(page)).toHaveText(
        "Check the values and try again. " + subjects[index] + " is off.",
      );
      await expect(control).not.toBeChecked();
      mode = "lost";
      await control.click();
      await expect(status(page)).toHaveText(
        "Could not confirm the change. " + subjects[index] + " is on.",
      );
      await expect(control).toBeChecked();
      mode = "late";
      delayed = new Promise((resolve) => {
        release = resolve;
      });
      const before = writes;
      if (index === 3) {
        await control.click();
        await page.getByRole("button", { name: "Turn off and delete" }).click();
      } else await control.dblclick();
      await expect(control).toBeDisabled();
      await expect.poll(() => writes).toBe(before + 1);
      await expect(control).toBeChecked();
      await expect
        .poll(async () => {
          const path = ["presence", "work-status", "work-status", "last-active"][index];
          const field = [
            "shareOnlinePresence",
            "shareWorkStatus",
            "shareWorkProject",
            "shareLastActive",
          ][index]!;
          return (await (await page.request.get(api + "/" + path)).json()).data[field];
        })
        .toBe(false);
      release();
      await expect(control).not.toBeChecked();
      await expect(status(page)).toHaveText("Saved. " + subjects[index] + " is off.");
      expect(writes).toBe(before + 1);
      if (index === 1) {
        mode = "lost";
        await control.click();
        await expect(control).toBeChecked();
      }
    }
    mode = "conflict";
    await toggle(page, 0).click();
    await expect(status(page)).toHaveText(
      "Your membership changed. Online presence sharing is off.",
    );
    await expect(toggle(page, 0)).not.toBeChecked();
  } finally {
    await lead.context().close();
  }
});

const activitySignal = (page: Page) =>
  page.waitForResponse((r) => r.url().endsWith("/presence") && r.request().method() === "POST", {
    timeout: 10000,
  });

for (const [view, online] of [
  ["Sharing", true],
  ["Sharing", false],
  ["Members", false],
] as const) {
  const mode = online ? "both switches on" : "only last active on";
  test(
    view + " updates the membership without an idle signal with " + mode,
    async ({ page, browser }) => {
      const { lead, team, sharing, api, id, uid } = await setup(page, browser);
      try {
        await withTestDatabase((db) =>
          db.query(
            'UPDATE "WorkspaceMember" SET "shareLastActive"=true, "shareOnlinePresence"=$3 WHERE "workspaceId"=$1 AND "userId"=$2',
            [id, uid, online],
          ),
        );
        const presence = api + "/presence";
        const version = async () =>
          (await (await page.request.get(presence)).json()).data.membershipVersion;
        const membershipVersion = await version();
        const posts: string[] = [];
        page.on("request", (request) => {
          if (request.method() === "POST" && request.url().endsWith(presence))
            posts.push(request.postDataJSON().membershipVersion);
        });
        const opening = activitySignal(page);
        await page.goto(view === "Sharing" ? sharing : team);
        expect((await opening).status()).toBe(204);
        expect(posts).toEqual([membershipVersion]);
        posts.length = 0;
        if (view === "Sharing") {
          await toggle(page, 3).click();
          await expect(page.getByRole("dialog")).toBeVisible();
        }
        const expired = await withTestDatabase((db) =>
          db.query(
            `UPDATE "WorkspaceMember" SET "onlineUntil"=CASE WHEN "shareOnlinePresence" THEN now()-interval '1 minute' END,
         "lastActiveHour"=date_trunc('hour',now())-interval '2 days'
         WHERE "workspaceId"=$1 AND "userId"=$2 RETURNING "onlineUntil","lastActiveHour"`,
            [id, uid],
          ),
        );
        await page.waitForTimeout(5100);
        expect(
          (
            await lead.request.patch(api + "/members", {
              headers,
              data: { userId: uid, membershipVersion },
            })
          ).ok(),
        ).toBe(true);
        await expect(page.locator('aside a[href$="/finances"]')).toBeVisible({ timeout: 10000 });
        await live(page);
        expect(posts).toEqual([]);
        const idle = await withTestDatabase((db) =>
          db.query(
            'SELECT "onlineUntil","lastActiveHour" FROM "WorkspaceMember" WHERE "workspaceId"=$1 AND "userId"=$2',
            [id, uid],
          ),
        );
        expect(idle.rows).toEqual(expired.rows);
        if (view === "Sharing") {
          await expect(page.getByRole("dialog")).toHaveCount(0);
          await expect(toggle(page, 3)).toBeFocused();
        }
        const next = await version();
        expect(next).not.toBe(membershipVersion);
        const check = page.waitForResponse(
          (r) => r.url().endsWith("/last-active") && r.request().method() === "GET",
          { timeout: 3000 },
        );
        const sent = activitySignal(page);
        await page.keyboard.press("Shift");
        expect((await check).ok()).toBe(true);
        expect((await sent).status()).toBe(204);
        expect(posts).toEqual([next]);
      } finally {
        await lead.context().close();
      }
    },
  );
}

test("Switching off after an idle interval does not send an extra signal", async ({
  page,
  browser,
}) => {
  const { lead, sharing, id, uid } = await setup(page, browser);
  try {
    await withTestDatabase((db) =>
      db.query(
        'UPDATE "WorkspaceMember" SET "shareLastActive"=true, "shareOnlinePresence"=true WHERE "workspaceId"=$1 AND "userId"=$2',
        [id, uid],
      ),
    );
    const opened = activitySignal(page);
    await page.goto(sharing);
    expect((await opened).status()).toBe(204);
    let signals = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/presence") && r.method() === "POST") signals++;
    });
    // The key press is inside the sampling interval. The release changes the switch after it.
    await toggle(page, 0).focus();
    await page.keyboard.down("Space");
    await page.waitForTimeout(5100);
    await page.keyboard.up("Space");
    await expect(toggle(page, 0)).not.toBeChecked();
    await live(page);
    expect(signals).toBe(0);
  } finally {
    await lead.context().close();
  }
});

test("An unreadable activity check cancels the last-active question", async ({ page, browser }) => {
  const { lead, sharing } = await setup(page, browser);
  try {
    await page.goto(sharing);
    await toggle(page, 3).click();
    await expect(toggle(page, 3)).toBeChecked();
    await toggle(page, 3).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(5100);
    await page.route("**/last-active", (route) => route.fulfill({ status: 503 }), { times: 1 });
    await page.keyboard.press("Shift");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(toggle(page, 3)).toBeFocused();
    await expect(toggle(page, 3)).toBeChecked();
    await toggle(page, 3).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(5100);
    await page.route("**/last-active", (route) => route.fulfill({ status: 503 }));
    await page.keyboard.press("Shift");
    await expect(page.getByText(/Cannot verify sharing settings/)).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "My sharing preferences" }).locator(".."),
    ).toBeFocused();
  } finally {
    await lead.context().close();
  }
});

test("An activity check cancels a stale stop question across browser contexts", async ({
  page,
  browser,
}) => {
  const { lead, sharing, id, uid } = await setup(page, browser);
  const second = await browser.newPage({ baseURL: BASE_URL });
  try {
    await second.goto("/sign-in");
    await signIn(second, member.email);
    await expect(second).toHaveURL("/app");
    await page.goto(sharing);
    await toggle(page, 3).click();
    await expect(toggle(page, 3)).toBeChecked();
    await second.goto(sharing);
    await expect(toggle(second, 3)).toBeChecked();
    await page.bringToFront();
    await toggle(page, 3).click();
    const question = page.getByRole("dialog", { name: "Stop sharing last active?" });
    await expect(question).toBeVisible();
    await toggle(second, 3).click();
    await second.getByRole("button", { name: "Turn off and delete" }).click();
    await expect(toggle(second, 3)).not.toBeChecked();
    await page.waitForTimeout(5100);
    await expect(question).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(question).toHaveCount(0);
    await expect(toggle(page, 3)).toBeFocused();
    await expect(toggle(page, 3)).not.toBeChecked();
    await toggle(second, 3).click();
    await expect(toggle(second, 3)).toBeChecked();
    await expect(preview(second)).toContainText("Within the last hour", { timeout: 8000 });
    await expect(page.getByRole("button", { name: "Turn off and delete" })).toHaveCount(0);
    const saved = await withTestDatabase((db) =>
      db.query(
        'SELECT "shareLastActive", "lastActiveHour" FROM "WorkspaceMember" WHERE "workspaceId"=$1 AND "userId"=$2',
        [id, uid],
      ),
    );
    expect(saved.rows[0]).toEqual({ shareLastActive: true, lastActiveHour: expect.any(Date) });
  } finally {
    await second.close();
    await lead.context().close();
  }
});

test("An activity check updates online presence and detects a new membership on Sharing", async ({
  page,
  browser,
}) => {
  const { lead, sharing, id, uid } = await setup(page, browser);
  try {
    await page.goto(sharing);
    await toggle(page, 3).click();
    await expect(toggle(page, 3)).toBeChecked();
    await toggle(page, 3).click();
    const question = page.getByRole("dialog");
    await expect(question).toBeVisible();
    await withTestDatabase((db) =>
      db.query(
        'UPDATE "WorkspaceMember" SET "shareOnlinePresence"=true WHERE "workspaceId"=$1 AND "userId"=$2',
        [id, uid],
      ),
    );
    await page.waitForTimeout(5100);
    await page.keyboard.press("Shift");
    await expect(page.locator('[aria-describedby="shareOnlinePresence"]')).toBeChecked();
    await expect(question).toBeVisible();
    await withTestDatabase((db) =>
      db.query(
        'UPDATE "WorkspaceMember" SET "membershipVersion"=gen_random_uuid() WHERE "workspaceId"=$1 AND "userId"=$2',
        [id, uid],
      ),
    );
    await page.waitForTimeout(5100);
    const reread = page.waitForResponse("**/work-status", { timeout: 5000 });
    await page.keyboard.press("Shift");
    expect((await reread).ok()).toBe(true);
    await expect(question).toHaveCount(0);
    await expect(toggle(page, 3)).toBeFocused();
  } finally {
    await lead.context().close();
  }
});

test("Member details refresh assignments after removal and rejoining in another tab", async ({
  page,
  browser,
}) => {
  const { lead, team, api, uid } = await setup(page, browser);
  try {
    await page.goto(team);
    await person(page, member.name).click();
    const panel = page.getByRole("dialog");
    await expect(panel.getByRole("listitem")).toHaveCount(3);
    await visibility(page, "hidden");
    const membershipVersion = (await (await page.request.get(api + "/presence")).json()).data
      .membershipVersion;
    expect(
      (
        await lead.request.delete(api + "/members", {
          headers,
          data: { userId: uid, membershipVersion },
        })
      ).ok(),
    ).toBe(true);
    const tab = await page.context().newPage();
    await tab.goto("/app");
    await tab.goto("/app/teams/invitations");
    await tab.getByRole("button", { name: "Send verification code" }).click();
    await expect(tab.getByText("Code sent.")).toBeVisible();
    await tab.getByLabel("Verification code").fill(await capturedMail("invitation", member.email));
    await tab.getByRole("button", { name: "Verify email" }).click();
    await expect(
      tab.getByText("No pending invitations for your verified email address."),
    ).toBeVisible();
    expect(
      (
        await lead.request.post(api + "/invitations", { headers, data: { email: member.email } })
      ).ok(),
    ).toBe(true);
    await tab.reload();
    await tab.getByRole("button", { name: "Accept invitation" }).click();
    await expect(tab).toHaveURL(/\/team$/);
    const search = "**/api/v1/tasks/search";
    let pending: Route | undefined;
    await page.route(
      search,
      (route) => {
        pending = route;
      },
      { times: 1 },
    );
    await visibility(page, "visible");
    await expect.poll(() => Boolean(pending)).toBe(true);
    await expect(panel.getByRole("listitem")).toHaveCount(3);
    await pending!.continue();
    await expect(panel).toContainText("No assigned tasks.");
    await visibility(page, "hidden");
    await page.route(search, (route) => route.fulfill({ status: 503 }));
    await visibility(page, "visible");
    await expect(panel).toContainText("Assigned tasks are unavailable.");
  } finally {
    await lead.context().close();
  }
});

test("A stop question cannot delete last active after another tab restarts sharing", async ({
  page,
  browser,
}) => {
  const { lead, sharing, id, uid } = await setup(page, browser);
  const second = await page.context().newPage();
  try {
    await page.goto(sharing);
    await toggle(page, 3).click();
    await expect(toggle(page, 3)).toBeChecked();
    await second.goto(sharing);
    await expect(toggle(second, 3)).toBeChecked();
    await page.bringToFront();
    await toggle(page, 3).click();
    const question = page.getByRole("dialog", { name: "Stop sharing last active?" });
    await expect(question).toBeVisible();
    await second.bringToFront();
    await toggle(second, 3).click();
    await second.getByRole("button", { name: "Turn off and delete" }).click();
    await expect(toggle(second, 3)).not.toBeChecked();
    await page.bringToFront();
    await expect(page.locator('[aria-describedby="shareLastActive"]')).not.toBeChecked();
    await expect(question).toHaveCount(0);
    await expect(toggle(page, 3)).toBeFocused();
    await second.bringToFront();
    await toggle(second, 3).click();
    await expect(toggle(second, 3)).toBeChecked();
    await second.waitForTimeout(5100);
    await second.keyboard.press("Shift");
    await expect(preview(second)).toContainText("Within the last hour", { timeout: 8000 });
    await page.bringToFront();
    await expect(toggle(page, 3)).toBeChecked();
    await expect(page.getByRole("button", { name: "Turn off and delete" })).toHaveCount(0);
    await toggle(page, 3).click();
    await expect(question).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(toggle(page, 3)).toBeFocused();
    const saved = await withTestDatabase((db) =>
      db.query(
        'SELECT "shareLastActive", "lastActiveHour" FROM "WorkspaceMember" WHERE "workspaceId"=$1 AND "userId"=$2',
        [id, uid],
      ),
    );
    expect(saved.rows[0]).toEqual({ shareLastActive: true, lastActiveHour: expect.any(Date) });
  } finally {
    await second.close();
    await lead.context().close();
  }
});

test("An unverifiable setting closes the stop question and focuses the preferences panel", async ({
  page,
  browser,
}) => {
  const { lead, sharing } = await setup(page, browser);
  try {
    await page.goto(sharing);
    await toggle(page, 3).click();
    await expect(toggle(page, 3)).toBeChecked();
    await toggle(page, 3).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.route("**/work-status", (route) => route.fulfill({ status: 503 }));
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText(/Cannot verify sharing settings/)).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "My sharing preferences" }).locator(".."),
    ).toBeFocused();
  } finally {
    await lead.context().close();
  }
});

test("Last active alone uses foreground Team signals. Other tabs follow consent and stale writes cannot enable project sharing", async ({
  page,
  browser,
}) => {
  test.setTimeout(80000);
  const { lead, sharing, team, api, base, id, uid } = await setup(page, browser);
  try {
    const second = await page.context().newPage();
    let signals = 0;
    page.context().on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/presence")) signals++;
    });
    await page.goto(sharing);
    await second.goto(sharing);
    await expect(toggle(second, 3)).not.toBeChecked();
    await expect(toggle(page, 3)).not.toBeChecked();
    await page.keyboard.press("Shift");
    await page.bringToFront();
    await toggle(page, 1).click();
    await expect(toggle(second, 1)).toBeChecked();
    expect(signals).toBe(0);
    await toggle(second, 2).click();
    await expect(toggle(page, 2)).toBeChecked();
    await expect(page.getByText(/also turn off project sharing/)).toBeVisible();
    await toggle(page, 1).click();
    await expect(toggle(second, 2)).toBeDisabled();
    await expect(toggle(second, 2)).not.toBeChecked();
    const recorded = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/presence"),
    );
    await toggle(page, 3).click();
    expect((await recorded).status()).toBe(204);
    await expect(toggle(second, 3)).toBeChecked();
    await expect(preview(page)).toContainText("Within the last hour", { timeout: 8000 });
    await expect(preview(page)).toContainText("Online presence—");
    const projectSignal = second.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/presence"),
    );
    await second.goto(base + "/projects");
    expect((await projectSignal).status()).toBe(204);
    await page.bringToFront();
    await toggle(page, 3).click();
    await page.getByRole("button", { name: "Turn off and delete" }).click();
    await expect(toggle(page, 3)).not.toBeChecked();
    const stopped = signals;
    await page.waitForTimeout(5100);
    for (const tab of [page, second]) {
      await tab.bringToFront();
      await tab.keyboard.press("Shift");
      await tab.waitForTimeout(300);
    }
    expect(signals).toBe(stopped);
    const saved = await withTestDatabase((db) =>
      db.query(
        'SELECT "lastActiveHour" FROM "WorkspaceMember" WHERE "workspaceId"=$1 AND "userId"=$2',
        [id, uid],
      ),
    );
    expect(saved.rows[0].lastActiveHour).toBeNull();
    await page.goto(team);
    await page.goto(sharing);
    await expect(toggle(page, 0)).toBeEnabled();
    await withTestDatabase((db) =>
      db.query(
        'UPDATE "WorkspaceMember" SET "membershipVersion"=gen_random_uuid() WHERE "workspaceId"=$1 AND "userId"=$2',
        [id, uid],
      ),
    );
    await toggle(page, 0).click();
    await expect(status(page)).toContainText("Sharing settings changed.");
    expect(
      (await (await page.request.get(api + "/presence")).json()).data.shareOnlinePresence,
    ).toBe(false);
    const resumed = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/presence"),
    );
    await toggle(page, 3).click();
    expect((await resumed).status()).toBe(204);
    await toggle(page, 3).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await withTestDatabase((db) =>
      db.query(
        'UPDATE "WorkspaceMember" SET "membershipVersion"=gen_random_uuid(), "shareWorkStatus"=true WHERE "workspaceId"=$1 AND "userId"=$2',
        [id, uid],
      ),
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator('[aria-describedby="shareWorkStatus"]')).toBeChecked();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(toggle(page, 3)).toBeFocused();
    await expect(toggle(page, 3)).toBeChecked();
    expect((await (await page.request.get(api + "/last-active")).json()).data.shareLastActive).toBe(
      true,
    );
  } finally {
    await lead.context().close();
  }
});

test("Transfer and leave in another tab change the open panel, directory and management link", async ({
  page,
  browser,
}) => {
  const { lead, team, api, uid } = await setup(page, browser);
  try {
    const tab = await lead.context().newPage();
    await tab.goto(team);
    await page.goto(team);
    await person(tab, member.name).click();
    await person(page, owner.name).click();
    const version = (await (await page.request.get(api + "/presence")).json()).data
      .membershipVersion;
    expect(
      (
        await lead.request.patch(api + "/members", {
          headers,
          data: { userId: uid, membershipVersion: version },
        })
      ).ok(),
    ).toBe(true);
    await expect(page.getByRole("dialog").locator("dd").first()).toHaveText("Member", {
      timeout: 8000,
    });
    await expect(tab.getByRole("dialog").locator("dd").first()).toHaveText("Owner");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("link", { name: management })).toBeVisible();
    await expect(page.locator("aside").getByRole("link", { name: "Finances" })).toBeVisible();
    await person(page, owner.name).click();
    const membershipVersion = (await (await lead.request.get(api + "/presence")).json()).data
      .membershipVersion;
    expect(
      (
        await lead.request.delete(api + "/members/self", { headers, data: { membershipVersion } })
      ).ok(),
    ).toBe(true);
    await expect(tab.getByRole("heading", { name: "Page not found" })).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(rows(page)).toHaveCount(1);
    expect(await page.content()).not.toContain(owner.name);
  } finally {
    await lead.context().close();
  }
});

test("Search survives refused navigation. Sign-out, Back, Forward and another account clear private rows", async ({
  page,
  browser,
}) => {
  test.setTimeout(90000);
  const { team, lead, sharing } = await setup(page, browser);
  try {
    const outsider = await page.context().newPage();
    await outsider.goto("/app");
    await page.goto(sharing);
    await page.goto(team);
    const search = page.getByRole("searchbox");
    await search.fill(owner.name);
    await checkDraftSignOut(page);
    for (const action of [
      () => page.getByRole("link", { name: "Sharing", exact: true }).press("Enter"),
      () => page.evaluate(() => history.back()),
      () => page.evaluate(() => location.reload()),
    ]) {
      const dialog = page.waitForEvent("dialog", { timeout: 5000 });
      const running = action().catch(() => undefined);
      const prompt = await dialog;
      expect(prompt.type()).toBe("beforeunload");
      await prompt.dismiss();
      await running;
      await expect(search).toHaveValue(owner.name);
    }
    await person(page, owner.name).click();
    await (await menuItem(outsider, "Sign out")).click();
    await expect(outsider).toHaveURL("/sign-in");
    await expect(page).toHaveURL("/sign-in", { timeout: 10000 });
    async function historyCheck() {
      for (const go of [() => page.goBack(), () => page.goForward(), () => page.reload()]) {
        await go();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(page.getByRole("table", { name: "Team members" })).toHaveCount(0);
        expect(await page.content()).not.toContain(owner.name);
      }
    }
    await historyCheck();
    await signUp(outsider, other);
    await historyCheck();
  } finally {
    await lead.context().close();
  }
});
