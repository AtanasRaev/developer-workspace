import { responseBeforeNavigation } from "./support/response-before-navigation";
import { menuItem } from "./support/frame";
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS, serverLogFile } from "./support/env";
import { expect, expectNoHorizontalScroll, signIn, signUp, test } from "./support/fixtures";
import { controlDeadline } from "./support/deadline";
import { scanAccessibility } from "./support/scan-accessibility";
import { team as projectTeam } from "./support/project-pages";
import {
  withTestDatabase,
  deleteE2eUsers,
  seedTaskPages,
  archiveSurvey,
  moveSurvey,
} from "./support/test-db";

const api = "/api/v1/tasks/search";
const main = (page: Page) => page.getByRole("main");
const link = (page: Page, name: string) => main(page).getByRole("link", { name, exact: true });
const active = (page: Page) => main(page).locator('nav[aria-label="Task lists"] a[aria-current]');
const select = (page: Page, name: string) => page.getByRole("combobox", { name, exact: true });
const rows = (page: Page) => main(page).locator("tbody tr");
const board = (page: Page, name: string) =>
  page.getByRole("region", { name: new RegExp("^" + name) });
const search = (page: Page) => page.getByRole("searchbox", { name: "Search by title" });
const sort = async (page: Page, name: string) => {
  await main(page).locator('summary[aria-label^="Sort:"]').press("Enter");
  await link(page, name).press("Enter");
};
test("an empty account has no Team tab and links to projects", async ({ page }) => {
  await signUp(page, E2E_USERS.taskEmpty);
  await page
    .getByRole("navigation", { name: "Workspace navigation" })
    .getByRole("link", { name: "Tasks" })
    .press("Enter");
  await expect(active(page)).toHaveText("My tasks0");
  await expect(link(page, "Open projects")).toHaveAttribute("href", /\/projects$/);
  await expect(link(page, "Team")).toHaveCount(0);
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(search(page)).toBeEnabled();
  await link(page, "Board").press("Enter");
  await expect(link(page, "Board")).toHaveAttribute("aria-current", "page");
  await expect(link(page, "Open projects")).toBeVisible();
  await expect(link(page, "Board")).toBeFocused();
  await link(page, "List").click();
  for (const [tab, message] of [
    ["Personal", "You have no active Personal tasks."],
    ["All tasks", "There are no active tasks in your workspaces."],
    ["Archived", "There are no archived tasks in your workspaces."],
  ] as const) {
    await link(page, tab).click();
    await expect(main(page).getByText(message)).toBeVisible();
  }
});
test("Show more restarts once on List and on all Board columns after changes elsewhere", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.taskPaging);
  const project = await seedTaskPages("taskPaging");
  await page.goto("/app/tasks?tab=personal");
  await expect(rows(page)).toHaveCount(20);
  const calls: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith(api)) calls.push(request.postDataJSON().cursor ? "more" : "first");
  });
  await archiveSurvey(project.id, "Survey 21");
  await main(page).getByRole("button", { name: "Show more" }).click();
  await expect(main(page).getByText(/list changed/)).toBeVisible();
  expect(calls).toEqual(["more", "first"]);
  await expect(active(page)).toHaveText("Personal23");
  await main(page).getByRole("button", { name: "Show more" }).click();
  await expect(rows(page)).toHaveCount(23);
  await link(page, "Board").press("Enter");
  const todo = board(page, "To do");
  await expect(todo.getByRole("listitem")).toHaveCount(20);
  await expect(board(page, "Done").getByRole("listitem")).toHaveCount(1);
  await expect(board(page, "In progress").getByRole("listitem")).toHaveCount(1);
  await archiveSurvey(project.id, "Survey 20");
  calls.length = 0;
  await todo.getByRole("button", { name: "Show more" }).click();
  await expect(todo.getByText(/list changed/)).toBeVisible();
  expect(calls).toEqual(["more", "first", "first", "first"]);
  await expect(todo.getByRole("heading")).toHaveText("To do20");
  await expect(active(page)).toHaveText("Personal22");
  await expect(todo.getByRole("button")).toHaveCount(0);
  await expect(link(page, "Survey 20")).toHaveCount(0);
  await expect(link(page, "Review notes")).toBeVisible();
  await archiveSurvey(project.id, "Review notes");
  calls.length = 0;
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
  await expect(board(page, "Done").getByRole("heading")).toHaveText("Done0");
  await expect(active(page)).toHaveText("Personal21");
  await expect(link(page, "Review notes")).toHaveCount(0);
  expect(calls).toEqual(["first", "first", "first"]);
});

test("private title search rejects invalid lengths, discards late answers and recovers after timeout", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.taskNetwork);
  const project = await seedTaskPages("taskNetwork");
  await page.goto("/app/tasks");
  const expire = await controlDeadline(page);
  const field = search(page);
  const secret = "NoSuchTitle981";
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requests: string[] = [];
  await page.route(api, async (route) => {
    const body = route.request().postDataJSON();
    requests.push(body.text);
    if (body.text === "notes" || body.text === "research") {
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response }).catch(() => {});
    } else await route.continue();
  });
  for (const value of ["🙂", "x".repeat(101)]) {
    await field.fill(value);
    await expect(main(page).getByText("Enter 2 to 100 characters to search.")).toBeVisible();
    await expect(rows(page)).toHaveCount(0);
  }
  await field.fill("notes");
  await expect.poll(() => requests).toEqual(["notes"]);
  await expect(active(page)).toHaveText("My tasks");
  await field.fill(secret);
  await expect(main(page).getByText("No matching tasks.")).toBeVisible();
  expect(page.url()).not.toContain(secret);
  expect(await page.title()).not.toContain(secret);
  expect(await readFile(serverLogFile(), "utf8")).not.toContain(secret);
  await field.fill("research");
  await expect.poll(() => requests.at(-1)).toBe("research");
  await expire();
  await expect(main(page).getByRole("alert")).toContainText("Tasks unavailable.");
  await page.unroute(api);
  await main(page).getByRole("button", { name: "Try again" }).click();
  await expect(link(page, "Plan field research")).toBeVisible();
  release();
  await expect(rows(page)).toHaveCount(1);
  await expect(link(page, "Review notes")).toHaveCount(0);
  await main(page).getByRole("button", { name: "Clear filters" }).click();
  await expect(rows(page)).toHaveCount(3);
  await page.route(api, async (route) => {
    if (route.request().postDataJSON().status[0] === "IN_PROGRESS")
      await route.fulfill({ status: 503, json: {} });
    else await route.continue();
  });
  await link(page, "Board").click();
  const column = board(page, "In progress");
  await expect(column.getByRole("alert")).toBeVisible();
  await expect(link(page, "Plan field research")).toBeVisible();
  await expect(link(page, "Review notes")).toBeVisible();
  await expect(link(page, "Fix map labels")).toHaveCount(0);
  await expect(active(page)).toHaveText("My tasks");
  await moveSurvey(project.id, "Plan field research", "IN_PROGRESS");
  await page.unroute(api);
  await column.getByRole("button", { name: "Try again" }).click();
  await expect(link(page, "Fix map labels")).toBeVisible();
  await expect(column.getByRole("link", { name: "Plan field research" })).toBeVisible();
  await expect(link(page, "Plan field research")).toHaveCount(1);
  await expect(board(page, "To do").getByRole("heading")).toHaveText("To do0");
  await expect(active(page)).toHaveText("My tasks3");
  const spaces = "**/api/v1/workspaces?*";
  const checks: (string | null)[] = [];
  let releaseSpaces!: () => void;
  const waiting = new Promise<void>((resolve) => {
    releaseSpaces = resolve;
  });
  await page.route(spaces, async (route) => {
    const params = new URL(route.request().url()).searchParams;
    checks.push(params.get("cursor"));
    if (checks.length === 1) {
      await waiting;
      await route.fulfill({ status: 503, json: {} }).catch(() => {});
    } else if (!params.has("cursor")) {
      await route.fulfill({ json: { data: [], pagination: { nextCursor: "second" } } });
    } else {
      const response = await page.request.get("/api/v1/workspaces");
      const body = await response.json();
      body.data[0].name = "Renamed";
      await route.fulfill({ json: body });
    }
  });
  const finished = page.waitForResponse(
    (r) => r.url().endsWith(api) && r.request().postDataJSON().status[0] === "IN_PROGRESS",
  );
  await select(page, "Type").selectOption("bug");
  await finished;
  await expect.poll(() => checks).toEqual([null]);
  await expect(link(page, "Fix map labels")).toHaveCount(0);
  releaseSpaces();
  await expect(main(page).getByRole("alert")).toHaveCount(3);
  await column.getByRole("button", { name: "Try again" }).click();
  await expect(active(page)).toHaveText("My tasks1");
  expect(checks).toEqual([null, null, "second"]);
  await page.unroute(spaces);
  await page.context().clearCookies();
  await select(page, "Type").selectOption("feature");
  await expect(page).toHaveURL(/sign-in/);
  expect(await page.content()).not.toContain("Fix map labels");
});

test("My tasks, Personal, Team and archive respect membership, filters, history and keyboard navigation", async ({
  page,
  browser,
}) => {
  test.setTimeout(180000);
  const owner = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(owner, E2E_USERS.taskLead);
    await signUp(page, E2E_USERS.taskReader);
    const team = await seedTaskPages("taskReader");
    const path = "/app/tasks?tab=team&team=" + team.workspaceId;
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of [1440, 360]) {
        await page.setViewportSize({ width, height: width === 360 ? 800 : 960 });
        for (const [name, url] of [
          ["my", "/app/tasks"],
          ["member", path],
        ] as const) {
          for (const view of ["list", "board"]) {
            await page.goto(url + (name === "my" ? "?" : "&") + "view=" + view);
            await expect(link(page, "Design a route planner")).toBeVisible();
            await expect(search(page)).toBeEnabled();
            await expectNoHorizontalScroll(page);
            const viewLink = link(page, view === "list" ? "List" : "Board");
            await expect(viewLink).toHaveAttribute("aria-current", "page");
            await expect(viewLink).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
            if (name === "member") {
              const teamLink = link(page, "Atlas Studio");
              await expect(teamLink).toHaveAttribute("aria-current", "page");
              await expect(teamLink).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
            }
            await expect(main(page)).not.toContainText(/Private launch plans|Private roadmap/);
            if (view === "board") {
              const top = await board(page, "To do").boundingBox();
              const second = await board(page, "In progress").boundingBox();
              expect(second!.y === top!.y).toBe(width >= 1024);
            }
            await page.screenshot({
              path: test.info().outputPath([name, view, width, colorScheme].join("-") + ".png"),
              animations: "disabled",
              fullPage: true,
            });
            expect.soft(await scanAccessibility(page)).toEqual([]);
          }
        }
      }
    }
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto("/app/tasks");
    await expect(active(page)).toHaveText("My tasks6");
    await expect(rows(page)).toHaveCount(6);
    await expect(link(page, "Check sign-in")).toHaveCount(0);
    const pr = rows(page).filter({ hasText: "Fix map labels" });
    await expect(pr.getByRole("link", { name: /^#/ })).toHaveCount(3);
    await expect(pr).toContainText("Pull requests 4");
    await expect(pr.getByRole("link", { name: /^#/ }).first()).toHaveAttribute(
      "href",
      /^https:\/\/github.com\/synthetic\/maps\/pull\/\d+$/,
    );
    await expect(select(page, "Assignee")).toHaveCount(0);
    await expect(select(page, "Project")).toHaveCount(0);
    await link(page, "Personal").press("Enter");
    await expect(active(page)).toHaveText("Personal3");
    await expect(main(page).getByRole("columnheader", { name: /Workspace|Assignee/ })).toHaveCount(
      0,
    );
    await select(page, "Project").selectOption({ label: "Field notes" });
    await select(page, "Type").selectOption("bug");
    await select(page, "Priority").selectOption("high");
    await select(page, "Status").selectOption("in_progress");
    await expect(rows(page)).toHaveCount(1);
    await expect(link(page, "Fix map labels")).toBeVisible();
    await expect(main(page).getByRole("button", { name: /^Remove/ })).toHaveCount(4);
    await page.reload();
    await expect(rows(page)).toHaveCount(1);
    await expect(select(page, "Priority")).toHaveValue("high");
    await expect(main(page).getByRole("button", { name: "Remove Priority filter" })).toBeEnabled();
    await main(page).getByRole("button", { name: "Remove Priority filter" }).press("Enter");
    await expect(select(page, "Priority")).toHaveValue("");
    await page.goBack();
    await expect(select(page, "Priority")).toHaveValue("high");
    await page.goForward();
    await expect(select(page, "Priority")).toHaveValue("");
    await expect(main(page).getByRole("button", { name: "Clear filters" })).toBeEnabled();
    await main(page).getByRole("button", { name: "Clear filters" }).press("Enter");
    await expect(rows(page)).toHaveCount(3);
    for (const [order, title] of [
      ["Newest", "Review notes"],
      ["Priority", "Fix map labels"],
      ["Status", "Plan field research"],
      ["Recently updated", "Plan field research"],
    ] as const) {
      await sort(page, order);
      await expect(main(page).locator('summary[aria-label^="Sort:"]')).toBeFocused();
      await expect(rows(page).first()).toContainText(title);
    }
    await select(page, "Status").selectOption("done");
    await expect(rows(page)).toHaveCount(1);
    await expect(active(page)).toHaveText("Personal3");
    await link(page, "Review notes").press("Enter");
    await expect(page).toHaveURL(/\/projects\/[^/]+\/tasks\/[^/]+$/);
    await page.goBack();
    await expect(select(page, "Status")).toHaveValue("done");
    await expect(rows(page)).toHaveCount(1);
    await link(page, "Board").press("Enter");
    await expect(select(page, "Status")).toHaveCount(0);
    await main(page).locator('summary[aria-label^="Sort:"]').press("Enter");
    await expect(link(page, "Status")).toHaveCount(0);
    await main(page).locator('summary[aria-label^="Sort:"]').press("Escape");
    await link(page, "Plan field research").click();
    await expect(page).toHaveURL(/\/projects\/[^/]+\/tasks\/[^/]+$/);
    await page.goBack();
    await expect(board(page, "To do")).toBeVisible();
    await link(page, "List").click();
    await link(page, "All tasks").click();
    await expect(active(page)).toHaveText("All tasks8");
    await expect(main(page)).not.toContainText(/Private launch plans|Private roadmap/);
    await link(page, "Archived").click();
    await expect(link(page, "Archive old colors")).toBeVisible();
    await expect(rows(page)).toHaveCount(1);
    await link(page, "Team").click();
    await expect(active(page)).toHaveText("Team5");
    await expect(select(page, "Assignee").locator("option")).toHaveText([
      "Assignee",
      "Me",
      "Unassigned",
      E2E_USERS.taskLead.name,
    ]);
    await select(page, "Assignee").selectOption("me");
    await expect(rows(page)).toHaveCount(3);
    await select(page, "Assignee").selectOption("none");
    await expect(rows(page)).toHaveCount(2);
    await expect(link(page, "Check sign-in")).toBeVisible();
    await select(page, "Project").selectOption(team.id);
    await page.reload();
    await expect(select(page, "Project")).toHaveValue(team.id);
    await expect(select(page, "Assignee")).toHaveValue("none");

    await owner.goto(path);
    await link(owner, "River Studio").click();
    await expect(main(owner)).toContainText("This Team has no active tasks.");
    await link(owner, "Atlas Studio").click();
    await select(owner, "Assignee").selectOption({ label: E2E_USERS.taskReader.name });
    await expect(rows(owner)).toHaveCount(3);
    await owner.reload();
    await expect(rows(owner)).toHaveCount(3);
    const members = "/api/v1/workspaces/" + team.workspaceId + "/members";
    const member = (await (await owner.request.get(members)).json()).data.find(
      (item: { role: string }) => item.role === "MEMBER",
    );
    expect(
      (
        await owner.request.delete(members, {
          headers: { origin: BASE_URL },
          data: { userId: member.userId, membershipVersion: member.membershipVersion },
        })
      ).ok(),
    ).toBe(true);
    await select(page, "Type").selectOption("bug");
    await expect(active(page)).toHaveText("My tasks1");
    expect(page.url()).not.toContain(team.workspaceId);
    await expect(link(page, "Team")).toHaveCount(0);
    expect(await page.content()).not.toMatch(
      /Atlas Studio|Atlas mobile|Check sign-in|Private launch plans/,
    );
    await page.goto(
      "/app/tasks?tab=personal&project=" + team.id + "&assignee=" + member.userId + "&sort=foreign",
    );
    await expect(rows(page)).toHaveCount(3);
    await expect(select(page, "Project")).toHaveValue("");
    const plain = await browser.newPage({
      baseURL: BASE_URL,
      storageState: await page.context().storageState(),
      javaScriptEnabled: false,
    });
    try {
      await plain.goto("/app/tasks");
      await expect(rows(plain)).toHaveCount(3);
      await link(plain, "Personal").click();
      await sort(plain, "Priority");
      await expect(rows(plain).first()).toContainText("Fix map labels");
      await link(plain, "Board").click();
      await expect(board(plain, "Done").getByRole("link", { name: "Review notes" })).toBeVisible();
    } finally {
      await plain.close();
    }
  } finally {
    await owner.close();
  }
});

test("Board restarts all columns when an unseen task moves before Show more", async ({ page }) => {
  await signUp(page, E2E_USERS.taskMove);
  const project = await seedTaskPages("taskMove");
  await page.goto("/app/tasks?view=board");
  const todo = board(page, "To do");
  await expect(active(page)).toHaveText("My tasks24");
  await expect(link(page, "Survey 21")).toHaveCount(0);
  await moveSurvey(project.id, "Survey 21", "DONE");
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith(api)) calls.push(r.postDataJSON().status?.[0] ?? "list");
    if (new URL(r.url()).pathname === "/api/v1/workspaces") calls.push("spaces");
  });
  const source = card(page, "Plan field research");
  const target = board(page, "Done");
  const drag = await page.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent("dragstart", { dataTransfer: drag });
  await expect(target).toHaveAttribute("data-target", "true");
  const id = (await link(page, "Plan field research").getAttribute("id"))!.slice(5);
  expect(await drag.evaluate((d) => d.getData("application/x-task"))).toBe(id);
  const unrelated = await page.evaluateHandle((value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    data.setData("application/x-task", "another-task");
    return data;
  }, id);
  await target.dispatchEvent("drop", { dataTransfer: unrelated });
  await expect(target).not.toHaveAttribute("data-target", "true");
  await source.dispatchEvent("dragstart", { dataTransfer: drag });
  await expect(target).toHaveAttribute("data-target", "true");
  await todo.getByRole("button", { name: "Show more" }).click();
  await expect(todo.getByText(/list changed/)).toBeVisible();
  await expect(target).not.toHaveAttribute("data-target", "true");
  await expect(source).toBeVisible();
  await expect(board(page, "Done").getByRole("link", { name: "Survey 21" })).toBeVisible();
  await expect(active(page)).toHaveText("My tasks24");
  expect(calls.sort()).toEqual(["DONE", "IN_PROGRESS", "TODO", "TODO", "spaces", "spaces"]);
  calls.length = 0;
  await todo.getByRole("button", { name: "Show more" }).click();
  await expect(todo.getByRole("listitem")).toHaveCount(21);
  expect(calls.sort()).toEqual(["TODO", "spaces"]);

  // Return an older To do snapshot twice, after the new Done row is visible.
  await link(page, "List").click();
  await expect(rows(page)).toHaveCount(20);
  const old = await (
    await page.request.post(api, {
      headers: { origin: BASE_URL },
      data: { assignee: "me", status: ["TODO"], archived: "exclude", sort: "updated", limit: 20 },
    })
  ).json();
  await moveSurvey(project.id, "Plan field research", "DONE");
  let reads = 0;
  await page.route(api, async (route) => {
    if (route.request().postDataJSON().status[0] !== "TODO") return route.continue();
    reads++;
    await expect(
      board(page, "Done").getByRole("link", { name: "Plan field research" }),
    ).toBeVisible();
    await expect(active(page)).toHaveText("My tasks");
    await route.fulfill({ json: old });
  });
  await link(page, "Board").click();
  await expect(todo.getByText(/list changed/)).toBeVisible();
  expect(reads).toBe(2);
  await expect(
    board(page, "Done").getByRole("link", { name: "Plan field research" }),
  ).toBeVisible();
  await expect(link(page, "Plan field research")).toHaveCount(1);
  await expect(active(page)).toHaveText("My tasks");
});

test("a former Owner keeps the assignee filter and a removed Member loses Team rows and page data", async ({
  page,
  browser,
}) => {
  const owner = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(owner, E2E_USERS.taskTransfer);
    await signUp(page, E2E_USERS.taskRemoved);
    const team = await seedTaskPages("taskRemoved");
    const path = "/app/tasks?tab=team&team=" + team.workspaceId;
    const members = "/api/v1/workspaces/" + team.workspaceId + "/members";
    async function change(owner: Page, method: "PATCH" | "DELETE") {
      const { userId, membershipVersion } = (
        await (await owner.request.get(members)).json()
      ).data.find((item: { role: string }) => item.role === "MEMBER");
      expect(
        (
          await owner.request.fetch(members, {
            method,
            headers: { origin: BASE_URL },
            data: { userId, membershipVersion },
          })
        ).ok(),
      ).toBe(true);
    }
    await owner.goto(path);
    await select(owner, "Assignee").selectOption({ label: E2E_USERS.taskRemoved.name });
    await expect(rows(owner)).toHaveCount(3);
    const saved = owner.url();
    async function ownTasks() {
      await expect(select(page, "Assignee")).toHaveValue("me");
      await expect(rows(page)).toHaveCount(3);
      await expect(main(page)).not.toContainText("This person is no longer available");
    }
    await page.goto(path);
    await page.goto(saved);
    await ownTasks();
    await select(page, "Assignee").selectOption("");
    await expect(rows(page)).toHaveCount(5);
    await page.goBack();
    await ownTasks();
    await page.goBack();
    await expect(rows(page)).toHaveCount(5);
    await page.goForward();
    await ownTasks();
    await change(owner, "PATCH");
    await link(owner, "Board").press("Enter");
    await expect(active(owner)).toHaveText("Team3");
    await expect(select(owner, "Assignee").locator("option")).toHaveText([
      "Assignee",
      "Me",
      "Unassigned",
      E2E_USERS.taskRemoved.name,
    ]);
    await expect(main(owner).getByRole("listitem")).toHaveCount(3);
    await change(page, "PATCH");
    await page.goto("/app/tasks?tab=all");
    await expect(active(page)).toHaveText("All tasks26");
    await expect(rows(page).filter({ hasText: "Atlas mobile" })).toHaveCount(5);
    await change(owner, "DELETE");
    const notice = main(owner).getByText(
      "This person is no longer available in this Team, so the assignee filter was not applied.",
    );
    for (const url of [saved, path + "&assignee=" + crypto.randomUUID()]) {
      await owner.goto(url);
      await expect(notice).toBeVisible();
      await expect(select(owner, "Assignee")).toHaveValue("");
      await expect(rows(owner)).toHaveCount(5);
      await expect(main(owner)).not.toContainText(E2E_USERS.taskRemoved.name);
      await select(owner, "Status").selectOption("todo");
      await expect(notice).toHaveCount(0);
      expect(new URL(owner.url()).searchParams.has("assignee")).toBe(false);
      await owner.goBack();
      await expect(notice).toBeVisible();
    }
    await main(page).getByRole("button", { name: "Show more" }).click();
    await expect(active(page)).toHaveText("All tasks21");
    await expect(link(page, "Team")).toHaveCount(0);
    await expect(rows(page)).toHaveCount(20);
    const html = await page.content();
    expect(html).not.toContain(team.workspaceId);
    expect(html).not.toContain(team.id);
    expect(html).not.toMatch(
      /Atlas Studio|Atlas mobile|Check sign-in|Design a route planner|Repair offline sync|Publish beta notes|Translate the guide/,
    );
    await main(page).getByRole("button", { name: "Show more" }).click();
    await expect(rows(page)).toHaveCount(21);
  } finally {
    await owner.close();
  }
});

test("Board retries all columns once for different counts without duplicate rows", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.taskCounts);
  await page.goto("/app/tasks");
  const calls: string[] = [];
  await page.route(api, async (route) => {
    const status = route.request().postDataJSON().status[0];
    calls.push(status);
    const countsByStatus = { TODO: 0, IN_PROGRESS: 0, DONE: status === "TODO" ? 1 : 0 };
    await route.fulfill({ json: { data: { items: [], nextCursor: null, countsByStatus } } });
  });
  await link(page, "Board").click();
  await expect(main(page).getByText(/list changed/)).toBeVisible();
  for (const name of ["To do", "In progress", "Done"])
    await expect(board(page, name).getByRole("heading")).toHaveText(name + "0");
  expect(calls.sort()).toEqual(["DONE", "DONE", "IN_PROGRESS", "IN_PROGRESS", "TODO", "TODO"]);
  await expect(active(page)).toHaveText("My tasks");
});

const action = (page: Page, title: string) =>
  main(page).locator('summary[aria-label="Actions for ' + title + '"]');
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const card = (page: Page, title: string) =>
  main(page)
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: title, exact: true }) });
const feedback = (page: Page) => main(page).locator('p[tabindex="-1"]');
async function snapshot(page: Page, name: string) {
  await page.setViewportSize({ width: 360, height: 920 });
  if (name === "menu")
    await main(page)
      .locator("details[open] > div")
      .evaluate((node) => node.scrollIntoView({ block: "center" }));
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectNoHorizontalScroll(page);
    await page.screenshot({
      path: test.info().outputPath(name + "-360-" + colorScheme + ".png"),
      animations: "disabled",
    });
    expect.soft(await scanAccessibility(page)).toEqual([]);
  }
}

test("Personal menu, drag, conflict and timeout refresh the entire Board and restore focus", async ({
  page,
}) => {
  test.setTimeout(120000);
  await signUp(page, E2E_USERS.taskWriter);
  const project = await seedTaskPages("taskWriter");
  const title = "Plan field research";
  await page.goto("/app/tasks?tab=personal");
  const menu = action(page, title);
  await menu.press("Enter");
  await page.keyboard.press("Tab");
  await expect(button(page, "Move to In progress")).toBeFocused();
  await expect(button(page, "Take task")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(feedback(page)).toHaveText("Moved to In progress.");
  await expect(link(page, title)).toBeFocused();
  await link(page, "Board").click();
  const progress = board(page, "In progress");
  const done = board(page, "Done");
  await expect(progress.getByRole("link", { name: title })).toBeVisible();
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith(api)) calls.push(r.postDataJSON().status?.[0] ?? "all");
  });
  const path = "**/projects/" + project.id + "/tasks/*";
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    path,
    async (route) => {
      await wait;
      await route.continue();
    },
    { times: 1 },
  );
  await card(page, title).dragTo(done);
  await expect(card(page, title).getByRole("status")).toHaveText("Saving…");
  await expect(progress.getByRole("link", { name: title })).toBeVisible();
  await expect(done.getByRole("link", { name: title })).toHaveCount(0);
  await card(page, title).scrollIntoViewIfNeeded();
  await snapshot(page, "saving");
  let resume!: () => void;
  const refresh = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route(
    api,
    async (route) => {
      await refresh;
      await route.continue();
    },
    { times: 3 },
  );
  release();
  await expect.poll(() => calls.length).toBe(3);
  await expect(active(page)).toHaveText("Personal");
  await expect(main(page).getByRole("region").getByRole("listitem")).toHaveCount(0);
  await expect(done.getByRole("heading")).toHaveText("Done");
  resume();
  await expect(done.getByRole("link", { name: title })).toBeFocused();
  expect(calls.sort()).toEqual(["DONE", "IN_PROGRESS", "TODO"]);
  await moveSurvey(project.id, title, "IN_PROGRESS");
  calls.length = 0;
  await menu.click();
  await button(page, "Move to To do").click();
  await expect(feedback(page)).toHaveText("The server reported a conflict.");
  await expect(progress.getByRole("link", { name: title })).toBeFocused();
  expect(calls.sort()).toEqual(["DONE", "IN_PROGRESS", "TODO"]);
  await feedback(page).scrollIntoViewIfNeeded();
  await snapshot(page, "refused");
  const expire = await controlDeadline(page);
  calls.length = 0;
  let sent = 0;
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route(path, async (route) => {
    sent++;
    await held;
    await route.abort().catch(() => {});
  });
  await menu.click();
  await button(page, "Move to Done").click();
  await expect.poll(() => sent).toBe(1);
  await expire();
  await expect(feedback(page)).toHaveText(
    "We could not confirm the change. Reload the tasks to see the result.",
  );
  await expect(progress.getByRole("link", { name: title })).toBeFocused();
  finish();
  expect(calls.sort()).toEqual(["DONE", "IN_PROGRESS", "TODO"]);
  expect(sent).toBe(1);
  await page.unroute(path);
  await archiveSurvey(project.id, title);
  await menu.click();
  await button(page, "Move to Done").click();
  await expect(feedback(page)).toHaveText("This task is archived.");
  await expect(feedback(page)).toBeFocused();
  await link(page, "Archived").click();
  await expect(link(page, title)).toBeVisible();
  await expect(card(page, title)).not.toHaveAttribute("draggable", "true");
  for (const view of ["Board", "List"]) {
    if (view === "List") await link(page, "List").press("Enter");
    await menu.press("Enter");
    await expect(main(page).locator("details[open] button")).toHaveText(["Restore"]);
    await page.keyboard.press("Tab");
    await expect(button(page, "Restore")).toBeFocused();
    const searches = view === "Board" ? ["DONE", "IN_PROGRESS", "TODO"] : ["all"];
    calls.length = 0;
    await page.keyboard.press("Enter");
    await expect(feedback(page)).toHaveText("Restored.");
    await expect(feedback(page)).toBeFocused();
    expect(calls.sort()).toEqual(searches);
    await expect(link(page, title)).toHaveCount(0);
    await link(page, "Personal").press("Enter");
    await expect(link(page, view)).toHaveAttribute("aria-current", "page");
    await menu.press("Enter");
    calls.length = 0;
    await button(page, "Archive").press("Enter");
    await expect(feedback(page)).toHaveText("Archived. Find this task in Archived.");
    await expect(feedback(page)).toBeFocused();
    expect(calls.sort()).toEqual(searches);
    await expect(link(page, title)).toHaveCount(0);
    await link(page, "Archived").press("Enter");
    await expect(link(page, title)).toBeVisible();
  }
});

async function fillTask(page: Page, title: string) {
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByLabel("Description").fill("Survey notes\nSecond line");
  await dialog.getByLabel("Type", { exact: true }).selectOption("FEATURE");
  await dialog.getByLabel("Priority").selectOption("HIGH");
  await dialog.getByLabel("Status").selectOption("IN_PROGRESS");
  await expect(button(page, "Create task")).toBeEnabled();
  return dialog;
}

test("New task keeps Personal text, focuses each error and links to a filtered result", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.taskCreate);
  const project = await seedTaskPages("taskCreate");
  await page.goto("/app/tasks?tab=personal&type=bug");
  await page.route("**/projects/search", (route) => route.abort(), { times: 1 });
  await expect(button(page, "New task")).toBeEnabled();
  await button(page, "New task").press("Enter");
  await expect(page.getByRole("dialog").getByRole("alert")).toBeFocused();
  await expect(button(page, "Create task")).toBeDisabled();
  await button(page, "Try again").press("Enter");
  const dialog = await fillTask(page, "   ");
  const create = button(page, "Create task");
  const alert = dialog.getByRole("alert");
  await expect(dialog).toContainText("Private. Only you can see this task.");
  await expect(dialog.getByLabel("Title")).toHaveAttribute("maxlength", "200");
  await create.press("Enter");
  await expect(alert).toBeFocused();
  await expect(dialog.getByLabel("Title")).toHaveAttribute("aria-invalid", "true");
  const title = "Prepare the survey";
  await dialog.getByLabel("Title").fill(title);
  const path = "**/projects/" + project.id + "/tasks";
  const keys: string[] = [];
  let reads = 0;
  page.on("request", (r) => {
    if (r.url().endsWith(api)) reads++;
  });
  await page.route(path, async (route) => {
    const data = route.request().postDataJSON();
    expect(data).toMatchObject({
      title,
      type: "FEATURE",
      priority: "HIGH",
      status: "IN_PROGRESS",
      description: "Survey notes\nSecond line",
    });
    keys.push(data.creationKey);
    if (keys.length === 1)
      return route.fulfill({ status: 400, json: { error: { details: [{ path: ["title"] }] } } });
    if (keys.length === 2) return route.abort();
    return route.continue();
  });
  await create.click();
  await expect.poll(() => reads).toBe(1);
  await expect(alert).toHaveText("Enter a valid title.");
  await expect(alert).toBeFocused();
  await create.click();
  await expect.poll(() => reads).toBe(2);
  await expect(alert).toContainText("could not confirm");
  await expect(alert).toBeFocused();
  await expect(dialog.getByLabel("Title")).toHaveValue(title);
  await expect(dialog.getByLabel("Description")).toHaveValue("Survey notes\nSecond line");
  expect(keys).toHaveLength(2);
  await button(page, "Try again").click();
  await expect(feedback(page)).toBeFocused();
  await expect(feedback(page)).toContainText("Task created.");
  await expect(feedback(page)).toContainText("outside the current tab, filters or page");
  await expect(link(page, title)).toHaveCount(0);
  await expect(link(page, "Open task")).toHaveAttribute(
    "href",
    new RegExp("/projects/" + project.id + "/tasks/"),
  );
  expect(reads).toBe(3);
  expect(keys[2]).toBe(keys[1]);
  await button(page, "New task").click();
  await fillTask(page, "Field research");
  await snapshot(page, "new-personal");
  page.once("dialog", (dialog) => dialog.accept());
  await page.keyboard.press("Escape");
  await expect(button(page, "New task")).toBeFocused();
  await link(page, "Open task").click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(title);

  await page.unroute(path);
  for (const secondDraft of [true, false]) {
    await test.step(`session ends during refresh with ${secondDraft ? "a new draft" : "no dialog"}`, async () => {
      const session = await holdSession(page);
      await page.goto("/app/tasks?tab=personal");
      await button(page, "New task").click();
      await fillTask(page, "Private survey results");
      const refresh = gate();
      await page.route(
        "**/tasks/search",
        async (route) => {
          await refresh.wait;
          await route.continue();
        },
        { times: 1 },
      );
      try {
        const started = page.waitForRequest(api);
        await button(page, "Create task").click();
        await started;
        await expect(feedback(page)).toContainText("Task created.");
        await expect(page.getByRole("dialog")).toHaveCount(0);
        if (secondDraft) {
          await button(page, "New task").click();
          const dialog = page.getByRole("dialog");
          await dialog.getByLabel("Title").fill("Next survey");
          await dialog.getByLabel("Description").fill("New notes");
          session.release();
          await expect(main(page).locator("dd")).toHaveText(["Next survey", "New notes"]);
          await expect(main(page).getByRole("status")).toHaveCount(0);
        } else {
          await page.context().clearCookies();
          session.release();
          await expect(page).toHaveURL(/\/sign-in/);
        }
      } finally {
        session.release();
        refresh.release();
      }
    });
  }
});

test("Team Owner and Member move, create and assign tasks with current permissions", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const owner = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(owner, E2E_USERS.taskManager);
    await signUp(page, E2E_USERS.taskMember);
    const team = await seedTaskPages("taskMember");
    const path = "/app/tasks?tab=team&team=" + team.workspaceId;
    const title = "Design a route planner";
    for (const user of [owner, page]) {
      await user.goto(path);
      await action(user, title).press("Enter");
      if (user === page) {
        await expect(button(page, "Assign task")).toHaveCount(0);
        await expect(button(page, "Archive")).toHaveCount(0);
        await expect(button(page, "Give back")).toBeVisible();
        await snapshot(page, "menu");
      }
      const target = user === page ? "To do" : "Done";
      await button(user, "Move to " + target).press("Enter");
      await expect(feedback(user)).toHaveText("Moved to " + target + ".");
      await expect(link(user, title)).toBeFocused();
      if (user === page) await user.setViewportSize({ width: 1280, height: 800 });
      await link(user, "Board").press("Enter");
      await expect(board(user, target).getByRole("link", { name: title })).toBeVisible();
      await card(user, title).dragTo(board(user, "In progress"));
      await expect(board(user, "In progress").getByRole("link", { name: title })).toBeFocused();
    }
    const race = "Check sign-in";
    await action(page, race).click();
    await expect(button(page, "Take task")).toBeVisible();
    await expect(main(page).getByRole("button", { name: /^Move to/ })).toHaveCount(0);
    await expect(card(page, race)).not.toHaveAttribute("draggable", "true");
    await action(owner, race).click();
    await button(owner, "Take task").click();
    await expect(link(owner, race)).toBeFocused();
    await button(page, "Take task").press("Enter");
    await expect(feedback(page)).toHaveText("This task is assigned to another person.");
    await expect(link(page, race)).toBeFocused();
    await expect(action(page, race)).toHaveCount(0);
    await expect(card(page, race)).not.toHaveAttribute("draggable", "true");

    await action(owner, race).press("Enter");
    const download = gate();
    await owner.route("**/_next/static/chunks/*.js*", async (route) => {
      await download.wait;
      await route.continue();
    });
    await button(owner, "Assign task").press("Enter");
    const loading = main(owner).getByRole("status").filter({ hasText: "Loading…" });
    await expect(loading).toBeVisible();
    download.release();
    await expect(owner.getByRole("dialog")).toBeVisible();
    await expect(loading).toHaveCount(0);
    await owner.unroute("**/_next/static/chunks/*.js*");
    await owner
      .getByRole("dialog")
      .getByLabel("Assign to")
      .selectOption({ label: E2E_USERS.taskMember.name });
    await button(owner, "Save assignment").press("Enter");
    await expect(link(owner, race)).toBeFocused();
    await expect(card(owner, race)).toContainText(E2E_USERS.taskMember.name);
    await page.goto("/app/tasks");
    await action(page, race).press("Enter");
    await button(page, "Give back").press("Enter");
    await expect(feedback(page)).toContainText("No longer in My tasks.");
    await expect(feedback(page)).toBeFocused();
    await expect(link(page, race)).toHaveCount(0);
    await page.goto(path);
    await action(page, race).press("Enter");
    await button(page, "Take task").press("Enter");
    await expect(link(page, race)).toBeFocused();
    await expect(rows(page).filter({ hasText: race })).toContainText(E2E_USERS.taskMember.name);

    await action(page, race).press("Enter");
    await action(owner, race).press("Enter");
    await button(owner, "Assign task").press("Enter");
    await owner.getByRole("dialog").getByLabel("Assign to").selectOption({ label: "Unassigned" });
    await button(owner, "Save assignment").press("Enter");
    await expect(link(owner, race)).toBeFocused();
    await button(page, "Move to Done").press("Enter");
    await expect(feedback(page)).toContainText("do not have permission");
    await expect(link(page, race)).toBeFocused();
    await action(page, race).press("Enter");
    await expect(button(page, "Take task")).toBeVisible();
    await expect(main(page).getByRole("button", { name: /^Move to/ })).toHaveCount(0);
    await page.keyboard.press("Escape");

    for (const user of [owner, page]) {
      const name = user === page ? "Member research" : "Owner research";
      if (user === page) await user.goto("/app/tasks");
      await expect(button(user, "New task")).toBeEnabled();
      await button(user, "New task").press("Enter");
      const dialog = user.getByRole("dialog");
      if (user === page) await dialog.getByLabel("Workspace").selectOption(team.workspaceId);
      await fillTask(user, name);
      await expect(dialog.getByLabel("Project")).toHaveValue(team.id);
      await expect(dialog).toContainText(
        "Shared with everyone in the Team Atlas Studio. This task starts unassigned.",
      );
      if (user === page) await snapshot(page, "new-team-member");
      await button(user, "Create task").press("Enter");
      await expect(feedback(user)).toBeFocused();
      await expect(link(user, "Open task")).toHaveAttribute(
        "href",
        new RegExp("/projects/" + team.id + "/tasks/"),
      );
      if (user === page) {
        await expect(feedback(user)).toContainText("outside the current tab");
        await user.goto(path);
      }
      await expect(link(user, name)).toBeVisible();
      await expect(
        user === page ? rows(page).filter({ hasText: name }) : card(owner, name),
      ).toContainText("Unassigned");
    }

    await action(page, title).press("Enter");
    const members = "/api/v1/workspaces/" + team.workspaceId + "/members";
    const { userId, membershipVersion } = (
      await (await owner.request.get(members)).json()
    ).data.find((item: { role: string }) => item.role === "MEMBER");
    expect(
      (
        await owner.request.delete(members, {
          headers: { origin: BASE_URL },
          data: { userId, membershipVersion },
        })
      ).ok(),
    ).toBe(true);
    await button(page, "Move to Done").press("Enter");
    await expect(main(page).getByRole("status")).toHaveText("The change was refused.");
    await expect(link(page, "Team")).toHaveCount(0);
    expect(await page.content()).not.toContain(team.workspaceId);
    expect(await page.content()).not.toContain(title);
    await button(page, "Reload page").click();
    await expect(active(page)).toHaveText("My tasks3");
    await expect(link(page, "Team")).toHaveCount(0);
    expect(await page.content()).not.toContain(team.workspaceId);
    expect(await page.content()).not.toContain(title);
  } finally {
    await owner.close();
  }
});

test("the dialog loads on demand and a failed download can be retried", async ({ page }) => {
  await signUp(page, E2E_USERS.taskLoad);
  await page.goto("/app/tasks");
  await expect(button(page, "New task")).toBeEnabled();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/_next/static/chunks/*.js*", async (route) => {
    await wait;
    await route.abort();
  });
  await button(page, "New task").click();
  await expect(button(page, "Loading…")).toBeDisabled();
  release();
  await expect(main(page).getByRole("alert")).toContainText("Could not load the task dialog.");
  await page.unroute("**/_next/static/chunks/*.js*");
  await button(page, "Try again").click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

async function recoveryScreens(page: Page, name: string) {
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 1050 });
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expectNoHorizontalScroll(page);
      await page.screenshot({
        path: test.info().outputPath(name + "-" + width + "-" + colorScheme + ".png"),
        animations: "disabled",
      });
      expect.soft(await scanAccessibility(page)).toEqual([]);
    }
  }
}

test("duplicate project choices and a lost creation reply keep the original destination until Start a new task", async ({
  page,
}) => {
  test.setTimeout(120000);
  await signUp(page, E2E_USERS.taskLost);
  const first = await seedTaskPages("taskLost");
  const projects = "/api/v1/workspaces/" + first.workspaceId + "/projects";
  const second = await page.request.post(projects, {
    headers: { origin: BASE_URL },
    data: { name: "Field notes", creationKey: crypto.randomUUID() },
  });
  expect(second.status()).toBe(201);
  const other = (await second.json()).data.id as string;
  await page.goto("/app/tasks?tab=personal");
  const labels = await select(page, "Project").locator("option").allTextContents();
  for (const id of [first.id, other]) {
    expect(
      labels.some(
        (label) => label.includes("Field notes · ") && label.includes(" UTC · " + id.slice(-8)),
      ),
    ).toBe(true);
  }
  const expectedUser = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
  const requests: { url: string; body: string; key: string }[] = [];
  let reads = 0;
  page.on("request", (r) => {
    if (r.url().endsWith(api)) reads++;
  });
  await page.route("**/projects/*/tasks", async (route) => {
    const r = route.request();
    expect(r.headers()["x-expected-user-id"]).toBe(expectedUser);
    requests.push({ url: r.url(), body: r.postData()!, key: r.postDataJSON().creationKey });
    if (requests.length === 1 || requests.length === 3) {
      expect((await route.fetch()).status()).toBe(201);
      return route.abort();
    }
    return route.continue();
  });
  const title = "Map the survey area";
  await button(page, "New task").click();
  const dialog = await fillTask(page, title);
  const project = dialog.getByLabel("Project");
  await expect(project.locator("option")).toHaveText(labels.slice(1));
  await project.selectOption(first.id);
  await button(page, "Create task").click();
  await expect(dialog.getByRole("alert")).toContainText("could not confirm");
  for (const field of [
    "Workspace",
    "Project",
    "Title",
    "Description",
    "Type",
    "Priority",
    "Status",
  ])
    await expect(
      dialog.getByRole(field === "Title" || field === "Description" ? "textbox" : "combobox", {
        name: field,
        exact: true,
      }),
    ).toBeDisabled();
  await recoveryScreens(page, "locked");
  await button(page, "Try again").click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "The first request may already have created the task. The server reported a conflict.",
  );
  await expect(project).toHaveValue(first.id);
  await expect(project).toBeDisabled();
  await expect(dialog.getByLabel("Title")).toHaveValue(title);
  await expect(button(page, "Try again")).toBeEnabled();
  await expect(button(page, "Start a new task")).toBeEnabled();
  const discard = page.waitForEvent("dialog").then(async (question) => {
    await question.accept();
    expect(question.message()).toBe(
      "The change may already be saved. Check the task list before you create another task. Discard your task details?",
    );
  });
  await page.keyboard.press("Escape");
  await discard;
  await expect(feedback(page)).toHaveText(
    "We could not confirm that the task was created. Check the list before you create it again.",
  );
  await expect(link(page, title)).toHaveCount(1);
  expect(reads).toBe(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(requests[0]?.url).toContain(projects + "/" + first.id + "/tasks");

  await button(page, "New task").click();
  await expect(dialog.getByLabel("Title")).toHaveValue("");
  await expect(dialog.getByLabel("Description")).toHaveValue("");
  await expect(project).toBeEnabled();
  await fillTask(page, "Collect field samples");
  await project.selectOption(first.id);
  await button(page, "Create task").click();
  await button(page, "Start a new task").click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "The first task may already exist. Check the list before you create another.",
  );
  await expect(dialog.getByLabel("Title")).toHaveValue("Collect field samples");
  await expect(dialog.getByLabel("Description")).toHaveValue("Survey notes\nSecond line");
  await project.selectOption(other);
  await dialog.getByLabel("Title").fill("Collect more samples");
  await button(page, "Create task").click();
  await expect(link(page, "Open task")).toHaveAttribute(
    "href",
    new RegExp("/projects/" + other + "/tasks/"),
  );
  expect(requests[2]?.key).not.toBe(requests[0]?.key);
  expect(requests[3]?.key).toBeTruthy();
  expect(requests[3]?.key).not.toBe(requests[2]?.key);
  await expect(link(page, "Collect field samples")).toHaveCount(1);
  await expect(link(page, "Collect more samples")).toHaveCount(1);
});

test("access changes during creation preserve only text and outcome, including a removed Member", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const owner = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(owner, E2E_USERS.taskDraftOwner);
    await signUp(page, E2E_USERS.taskDraft);
    const team = await seedTaskPages("taskDraft");
    const path = "/app/tasks?tab=team&team=" + team.workspaceId;
    const members = "/api/v1/workspaces/" + team.workspaceId + "/members";
    async function change(actor: Page, method: "PATCH" | "DELETE") {
      const { userId, membershipVersion } = (
        await (await actor.request.get(members)).json()
      ).data.find((item: { role: string }) => item.role === "MEMBER");
      expect(
        (
          await actor.request.fetch(members, {
            method,
            headers: { origin: BASE_URL },
            data: { userId, membershipVersion },
          })
        ).ok(),
      ).toBe(true);
    }
    async function panel(title: string, message: string) {
      await expect(main(page).getByRole("heading", { level: 1 })).toHaveText(
        "Your workspace access changed.",
      );
      await expect(main(page).getByRole("status")).toHaveText(message);
      await expect(main(page).locator("dd")).toHaveText([title, "Survey notes\nSecond line"]);
      await expect(page.getByRole("button")).toHaveCount(1);
      await expect(main(page).locator("a,select,table,nav")).toHaveCount(0);
      const html = await page.content();
      expect(html).not.toContain(team.workspaceId);
      expect(html).not.toContain(team.id);
      expect(html).not.toMatch(/Atlas Studio|Atlas mobile|Check sign-in|Kim Park|Field notes/);
      expect(page.url()).not.toContain("Survey");
    }
    await page.goto(path + "&type=bug");
    // Let the Board detect the role change while the creation reply is still pending.
    const membership = gate();
    await page.route("**/api/v1/workspaces?*", async (route) => {
      await membership.wait;
      await route.continue();
    });
    const checking = page.waitForRequest("**/api/v1/workspaces?*");
    await link(page, "Board").click();
    await checking;
    await button(page, "New task").click();
    await fillTask(page, "Check survey answers");
    await page.route(
      "**/projects/" + team.id + "/tasks",
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(201);
        await change(owner, "PATCH");
        membership.release();
        await expect(button(page, "Reload page")).toBeVisible();
        await expect(main(page).getByRole("status")).toHaveText("Saving…");
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await button(page, "Create task").click();
    await panel("Check survey answers", "The task was created.");
    await button(page, "Reload page").click();
    await expect(select(page, "Assignee").locator("option")).toHaveCount(4);
    await change(page, "PATCH");
    await owner.goto(path);
    await action(owner, "Check sign-in").click();
    await button(owner, "Assign task").click();
    const assign = owner.getByRole("dialog").getByLabel("Assign to");
    await expect(assign.locator("option")).toHaveText([
      /Kim Park · (Owner|Member)/,
      /Kim Park · (Owner|Member)/,
    ]);
    await assign.selectOption({ label: "Kim Park · Member" });
    await page.goto(path);
    await button(page, "New task").click();
    await fillTask(page, "Plan the next survey");
    await change(owner, "DELETE");
    await button(page, "Create task").click();
    await panel("Plan the next survey", "The change was refused.");
    await recoveryScreens(page, "panel");
    await button(owner, "Save assignment").click();
    await expect(feedback(owner)).toHaveText("This person is no longer a member of the Team.");
    await button(page, "Reload page").click();
    await expect(active(page)).toHaveText("My tasks3");
  } finally {
    await owner.close();
  }
});

test("document links wait for a move and only the last click follows a confirmed result", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.taskDelay);
  const project = await seedTaskPages("taskDelay");
  const path = "/app/tasks?tab=personal";
  await page.goto(path);
  const title = "Plan field research";
  const all = main(page).getByRole("link", { name: /All tasks$/ });
  const task = main(page).getByRole("link", { name: /Plan field research$/ });
  for (const result of ["refused", "unknown", "confirmed"]) {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/projects/" + project.id + "/tasks/*",
      async (route) => {
        await wait;
        if (result === "refused") return route.fulfill({ status: 403 });
        if (result === "unknown") return route.abort();
        await route.continue();
      },
      { times: 1 },
    );
    await action(page, title).click();
    await button(page, "Move to Done").click();
    await expect(main(page).getByText("Saving…")).toBeVisible();
    await task.click();
    await expect(task).toHaveAttribute("aria-busy", "true");
    if (result === "confirmed") {
      const popup = page.context().waitForEvent("page");
      await link(page, "Archived").click({ modifiers: ["Control"] });
      const other = await popup;
      await expect(other).toHaveURL("/app/tasks?tab=archived");
      await other.close();
      await expect(task).toHaveAttribute("aria-busy", "true");
    }
    await all.press("Enter");
    await expect(task).not.toHaveAttribute("aria-busy", "true");
    await expect(all).toHaveAttribute("aria-busy", "true");
    await expect(all).toHaveAccessibleName("Waiting… All tasks");
    await expect(page).toHaveURL(path);
    release();
    if (result === "confirmed") {
      await expect(page).toHaveURL("/app/tasks?tab=all");
      await expect(rows(page).filter({ hasText: title })).toContainText("Done");
    } else {
      await expect(feedback(page)).toContainText(
        result === "refused" ? "do not have permission" : "could not confirm",
      );
      await expect(all).not.toHaveAttribute("aria-busy", "true");
      await expect(task).toBeFocused();
      await expect(page).toHaveURL(path);
    }
  }

  // A read can clear the frame before the response to a write arrives.
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route(
    "**/projects/" + project.id + "/tasks/*",
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await held;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await page.route("**/api/v1/workspaces?*", (route) => route.fulfill({ status: 401 }));
  await action(page, title).click();
  await button(page, "Move to To do").click();
  await link(page, "Board").click();
  await expect(main(page).getByRole("heading", { level: 1 })).toHaveText(
    "You are signed out. Sign in again.",
  );
  await expect(main(page).getByRole("status")).toHaveText("Saving…");
  await expect(main(page).getByRole("heading", { level: 1 })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(button(page, "Reload page")).toBeFocused();
  finish();
  await expect(main(page).getByRole("status")).toHaveText("Moved to To do.");
  await expect(button(page, "Reload page")).toBeFocused();
  expect(await page.content()).not.toContain(title);
});

test("an ended session preserves a draft before any write and reload leads to sign-in", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.taskSignOut);
  await page.goto("/app/tasks");
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/projects/search", async (route) => {
    await wait;
    await route.fulfill({ status: 401 });
  });
  await button(page, "New task").click();
  await page.getByRole("dialog").getByLabel("Description").fill("Only my draft");
  await page.context().clearCookies();
  release();
  await expect(main(page).getByRole("heading", { level: 1 })).toHaveText(
    "You are signed out. Sign in again.",
  );
  await expect(main(page).getByText("Only my draft")).toBeVisible();
  await expect(main(page).getByRole("status")).toHaveCount(0);
  await button(page, "Reload page").click();
  await expect(page).toHaveURL(/\/sign-in/);
});

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

async function holdSession(page: Page) {
  await page.goto("/beta");
  const session = gate();
  await page.unroute("**/api/v1/me");
  await page.route("**/api/v1/me", async (route) => {
    await session.wait;
    await route.fulfill({ status: 401 });
  });
  return session;
}

async function expireAgain(page: Page, session: ReturnType<typeof gate>) {
  const check = await button(page, "Reload page").evaluateHandle((reload) => ({
    reload,
    prevented: new Promise<boolean>((resolve) => {
      window.addEventListener(
        "devaxis:session-expired",
        (event) => resolve(event.defaultPrevented),
        { once: true },
      );
    }),
  }));
  session.release();
  expect(await check.evaluate(({ prevented }) => prevented)).toBe(true);
  expect(await check.evaluate(({ reload }) => reload.isConnected)).toBe(true);
}

test("a signed-out retry cannot rule out creation after a lost reply or a late session check", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.taskRepeat);
  await seedTaskPages("taskRepeat");
  const session = await holdSession(page);
  await page.goto("/app/tasks");
  await page.route(
    "**/projects/*/tasks",
    async (route) => {
      expect((await route.fetch()).status()).toBe(201);
      await route.abort();
    },
    { times: 1 },
  );
  await button(page, "New task").click();
  await fillTask(page, "Check the field report");
  await button(page, "Create task").click();
  await expect(button(page, "Try again")).toBeEnabled();
  await expect(page.locator("tbody")).toContainText("Check the field report");
  await page.context().clearCookies();
  await button(page, "Try again").click();
  await expect(main(page).getByRole("status")).toHaveText(
    "The first request may already have created the task. You are signed out.",
  );
  await expireAgain(page, session);
  await expect(main(page).locator("dd")).toHaveText([
    "Check the field report",
    "Survey notes\nSecond line",
  ]);
});

test("Back, Forward and the side menu cancel a waiting task link", async ({ page }) => {
  await signUp(page, E2E_USERS.taskNavigate);
  const project = await seedTaskPages("taskNavigate");
  await page.goto("/app/tasks?tab=personal");
  const move = gate();
  await page.route("**/projects/" + project.id + "/tasks/*", async (route) => {
    await move.wait;
    await route.continue();
  });
  await link(page, "Board").click();
  await action(page, "Plan field research").click();
  await button(page, "Move to Done").click();
  const all = main(page).getByRole("link", { name: /All tasks$/ });
  async function queue() {
    await all.click();
    await expect(all).toHaveAttribute("aria-busy", "true");
  }
  await queue();
  await page.goBack();
  await expect(all).not.toHaveAttribute("aria-busy", "true");
  await queue();
  await page.goForward();
  await expect(all).not.toHaveAttribute("aria-busy", "true");
  await queue();
  await link(page, "List").click();
  await expect(rows(page).filter({ hasText: "Plan field research" })).toBeVisible();
  await expect(all).not.toHaveAttribute("aria-busy", "true");
  await queue();
  const projects = gate();
  const path = "/app/workspaces/" + project.workspaceId + "/projects";
  await page.route(path + "*", async (route) => {
    await projects.wait;
    await route.continue();
  });
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.isNavigationRequest() || url.pathname === api) requests.push(url.pathname);
  });
  try {
    await page
      .getByRole("navigation", { name: "Workspace navigation" })
      .getByRole("link", { name: "Projects" })
      .click({ noWaitAfter: true });
    await expect.poll(() => requests).toEqual([path]);
    move.release();
    // A confirmed move refreshes the list instead of following the old link.
    await expect.poll(() => requests).toEqual([path, api]);
  } finally {
    projects.release();
  }
  await expect(page).toHaveURL(path);
});

test("a late session check preserves open text and redirects after a locked draft closes", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.taskExpiry);
  await seedTaskPages("taskExpiry");
  for (const state of ["draft", "saving", "repeated", "closed"]) {
    const session = await holdSession(page);
    await page.goto("/app/tasks");
    if (state === "saving" || state === "repeated") {
      const move = gate();
      await page.route(
        "**/projects/*/tasks/*",
        async (route) => {
          await move.wait;
          await route.continue();
        },
        { times: 1 },
      );
      await action(page, "Plan field research").click();
      const target = state === "saving" ? "Done" : "To do";
      await button(page, "Move to " + target).click();
      await expect(main(page).getByText("Saving…")).toBeVisible();
      if (state === "saving") session.release();
      else {
        await page.route("**/api/v1/workspaces?*", (route) => route.fulfill({ status: 401 }), {
          times: 1,
        });
        await page.locator("summary[aria-label^='Switch workspace']").click();
      }
      await expect(button(page, "Reload page")).toBeVisible();
      await expect(main(page).getByRole("status")).toHaveText("Saving…");
      if (state === "repeated") await expireAgain(page, session);
      move.release();
      await expect(main(page).getByRole("status")).toHaveText("Moved to " + target + ".");
      continue;
    }
    await button(page, "New task").click();
    await fillTask(page, "Survey draft");
    if (state === "closed") {
      const search = gate();
      await page.route("**/projects/*/tasks", (route) => route.abort());
      await page.route("**/tasks/search", async (route) => {
        await search.wait;
        await route.continue();
      });
      await button(page, "Create task").click();
      await expect(button(page, "Try again")).toBeEnabled();
      page.once("dialog", (dialog) => dialog.accept());
      await button(page, "Cancel").click();
      await expect(feedback(page)).toContainText("Check the list before you create it again.");
      await page.context().clearCookies();
      session.release();
      await expect(page).toHaveURL(/\/sign-in/);
      search.release();
    } else {
      session.release();
      await expect(main(page).getByRole("heading", { level: 1 })).toHaveText(
        "You are signed out. Sign in again.",
      );
      await expect(main(page).locator("dd")).toHaveText([
        "Survey draft",
        "Survey notes\nSecond line",
      ]);
    }
  }
});

for (const retry of [false, true])
  test(
    "Tasks discards the previous account's draft on " + (retry ? "retry" : "creation"),
    async ({ page, browser }) => {
      const owner = E2E_USERS.teamPageOwner,
        member = E2E_USERS.teamPageMember;
      await deleteE2eUsers([owner.email, member.email]);
      await signUp(page, owner);
      const t = await projectTeam(browser);
      await t.guest.close();
      const second = await page.context().newPage();
      await second.goto("/app");
      await page.addInitScript(() => {
        Reflect.deleteProperty(window, "BroadcastChannel");
      });
      await page.goto("/app/tasks?tab=team&team=" + t.workspaceId);
      await button(page, "New task").click();
      const title = "Private survey proposal";
      await fillTask(page, title);
      const path = t.project + "/tasks";
      if (retry) {
        await page.route(path, (route) => route.abort(), { times: 1 });
        await button(page, "Create task").click();
        await expect(button(page, "Try again")).toBeEnabled();
      }
      await (await menuItem(second, "Sign out")).click();
      await expect(second).toHaveURL("/sign-in");
      await signIn(second, member.email);
      await expect(second).toHaveURL("/app");
      const pending = gate();
      // Keep interception active while the task response replaces the document.
      let first = true;
      await page.route("/api/v1/me", async (route) => {
        if (first) {
          first = false;
          await pending.wait;
        }
        await route.continue();
      });
      const checking = page.waitForRequest("/api/v1/me");
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await checking;
      const { status, body } = await responseBeforeNavigation({
        page,
        path,
        send: () => button(page, retry ? "Try again" : "Create task").click(),
      });
      expect(status).toBe(401);
      expect(body.error.details[0].code).toBe("account_changed");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      pending.release();
      await withTestDatabase(async (db) => {
        expect((await db.query('SELECT id FROM "Task" WHERE title=$1', [title])).rows).toEqual([]);
      });
      const id = (await (await second.request.get("/api/v1/me")).json()).data.user.id;
      await expect(page.locator("#page-account")).toHaveAttribute("data-user-id", id);
      expect(await page.content()).not.toMatch(/Private survey proposal|Survey notes/);
      await page.context().clearCookies();
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(await page.content()).not.toMatch(/Private survey proposal|Survey notes/);
    },
  );

test("Task recovery hides text until the account check succeeds and checks again on return", async ({
  page,
  browser,
}) => {
  const owner = E2E_USERS.teamPageOwner,
    member = E2E_USERS.teamPageMember;
  await deleteE2eUsers([owner.email, member.email]);
  await signUp(page, owner);
  const t = await projectTeam(browser);
  await t.guest.close();
  await page.goto("/app/tasks?tab=team&team=" + t.workspaceId);
  await button(page, "New task").click();
  const title = "Private survey proposal";
  await fillTask(page, title);
  await page.route(t.project + "/tasks", (route) => route.fulfill({ status: 401 }));
  const first = gate();
  await page.route(
    "/api/v1/me",
    async (route) => {
      await first.wait;
      await route.fulfill({ status: 503 });
    },
    { times: 1 },
  );
  const check = page.waitForRequest("/api/v1/me");
  await button(page, "Create task").click();
  await check;
  await expect(button(page, "Reload page")).toBeVisible();
  expect(await page.content()).not.toContain(title);
  first.release();
  await expect(main(page).getByRole("alert")).toHaveText("Could not check the account.");
  expect(await page.content()).not.toContain(title);
  await button(page, "Try again").press("Enter");
  await expect(main(page).locator("dd")).toHaveText([title, "Survey notes\nSecond line"]);
  const second = gate();
  await page.route(
    "/api/v1/me",
    async (route) => {
      await second.wait;
      await route.fulfill({ status: 401 });
    },
    { times: 1 },
  );
  const returning = page.waitForRequest("/api/v1/me");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await returning;
  expect(await page.content()).not.toContain(title);
  second.release();
  await expect(main(page).locator("dd")).toHaveText([title, "Survey notes\nSecond line"]);
});
