import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS, serverLogFile } from "./support/env";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";
import { controlDeadline } from "./support/deadline";
import { scanAccessibility } from "./support/scan-accessibility";
import { seedTaskPages, archiveSurvey, moveSurvey } from "./support/test-db";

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
    await main(page).getByRole("button", { name: "Remove Priority filter" }).press("Enter");
    await expect(select(page, "Priority")).toHaveValue("");
    await page.goBack();
    await expect(select(page, "Priority")).toHaveValue("high");
    await page.goForward();
    await expect(select(page, "Priority")).toHaveValue("");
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
    await main(page).locator("summary").press("Enter");
    await expect(link(page, "Status")).toHaveCount(0);
    await main(page).locator("summary").press("Escape");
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
  await todo.getByRole("button", { name: "Show more" }).click();
  await expect(todo.getByText(/list changed/)).toBeVisible();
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

test("a former Owner loses member choices and a removed Member loses Team rows and page data", async ({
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
    await change(owner, "PATCH");
    await link(owner, "Board").press("Enter");
    await expect(active(owner)).toHaveText("Team5");
    await expect(select(owner, "Assignee").locator("option")).toHaveText([
      "Assignee",
      "Me",
      "Unassigned",
    ]);
    await expect(main(owner).getByRole("listitem")).toHaveCount(5);
    await change(page, "PATCH");
    await page.goto("/app/tasks?tab=all");
    await expect(active(page)).toHaveText("All tasks26");
    await expect(rows(page).filter({ hasText: "Atlas mobile" })).toHaveCount(5);
    await change(owner, "DELETE");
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
