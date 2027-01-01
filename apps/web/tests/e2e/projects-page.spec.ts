import { leaveWarning } from "./support/unsaved-sign-out";
import { openTeamProjects, openPersonal } from "./support/overview";
import { editProject, projectTab, changeProjectState } from "./support/new-project";
import { controlDeadline } from "./support/deadline";
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS, serverLogFile } from "./support/env";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";
import { newProject, openCreatedProject } from "./support/new-project";
import { scanAccessibility } from "./support/scan-accessibility";
import { seedDirectory } from "./support/test-db";

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const desktop = { width: 1440, height: 960 };
const mobile = { width: 360, height: 800 };
const orbit = "Orbit dashboard";
const reports =
  /Completed sessions only|budget|trackedSeconds|tracked time|1500\.00|unratedSeconds|otherCurrencies|usagePercent|\btracked\b/i;
const main = (page: Page) => page.getByRole("main");
const link = (page: Page, name: string) => main(page).getByRole("link", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const menu = (page: Page, label: string) =>
  main(page).locator('summary[aria-label^="' + label + '"]');
const grid = (page: Page) => main(page).getByRole("list", { name: "Projects" });
// Exercise cached returns independently of links that now load a new document.
async function openInRouter(page: Page, name: string, href: string) {
  await expect(link(page, name)).toHaveAttribute("href", href);
  await page.evaluate((path) => Reflect.get(window, "next").router.push(path), href);
  await expect(page).toHaveURL(href);
}

async function projects(page: Page, user: { name: string; email: string }, team = false) {
  await signUp(page, user);
  if (team) {
    await page.goto("/app/teams");
    await page.getByLabel("Team workspace name").fill("Atlas Studio");
    await button(page, "Create team workspace").click();
    await expect(page).toHaveURL(/\/team$/);
    await openTeamProjects(page, "Atlas Studio");
  } else await openPersonal(page, "Projects");
  await expect(page).toHaveURL(/\/projects$/);
  await expect(button(page, "New project")).toBeEnabled();
  return new URL(page.url()).pathname;
}
async function inspect(page: Page, label: string) {
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectNoHorizontalScroll(page);
    await page.screenshot({
      path: test.info().outputPath(label + "-" + colorScheme + ".png"),
      animations: "disabled",
    });
    expect(await scanAccessibility(page), label + " " + colorScheme).toEqual([]);
  }
}
async function views(page: Page, role: string) {
  await page.setViewportSize(desktop);
  for (const view of ["Grid", "List"]) {
    await link(page, view).click();
    await expect(
      view === "List" ? page.getByRole("table", { name: "Projects" }) : grid(page),
    ).toBeVisible();
    await inspect(page, role + "-" + view);
    await page.setViewportSize(mobile);
    if (view === "List" && role !== "personal") {
      const row = page.getByRole("row").filter({ hasText: orbit });
      await expect(row.getByText("Shared status", { exact: true })).toBeVisible();
    }
    await inspect(page, role + "-" + view + "-360");
    await page.setViewportSize(desktop);
  }
}
async function act(page: Page, name: string, action: string) {
  await menu(page, "Actions for " + name)
    .first()
    .press("Enter");
  await button(page, action + " project").press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
}

test("Personal projects render without scripts, page, sort and search without exposing text", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const path = await projects(page, E2E_USERS.directoryPersonal);
  await seedDirectory(path.split("/")[3]!);
  const plain = await browser.newPage({
    baseURL: BASE_URL,
    storageState: await page.context().storageState(),
    javaScriptEnabled: false,
    viewport: { width: 1280, height: 840 },
  });
  try {
    await plain.goto(path + "?cursor=old");
    await expect(grid(plain).getByRole("listitem").first()).toContainText(orbit);
    await expect(main(plain).getByRole("heading", { name: "Projects" })).toBeInViewport({
      ratio: 1,
    });
    await expect(link(plain, orbit)).toBeInViewport({ ratio: 1 });
    await plain.screenshot({ path: test.info().outputPath("without-scripts.png") });
    await menu(plain, "Sort").click();
    await link(plain, "Oldest").click();
    await expect(grid(plain).getByRole("listitem").first()).toContainText("Search engine");
    await link(plain, "Archived 0").click();
    await expect(main(plain)).toContainText("No archived projects.");
  } finally {
    await plain.close();
  }
  await page.goto(path);
  await expect(link(page, "Active 13")).toBeVisible();
  const tiles = grid(page).getByRole("listitem");
  await expect(tiles).toHaveCount(12);
  await expect(tiles.first()).toContainText("2 / 4 · 50%");
  await expect(tiles.first()).toContainText("Synthetic/Repo · Needs attention");
  await expect(main(page)).not.toContainText("Shared status");
  await button(page, "Show more").click();
  await expect(tiles).toHaveCount(13);
  const beacon = await link(page, "Beacon").getAttribute("href");
  const last = await link(page, "Search engine").getAttribute("href");
  await expect(button(page, "Show more")).toHaveCount(0);
  for (const [sort, name] of [
    ["Oldest", "Search engine"],
    ["Newest", "Atlas platform"],
    ["Name Z–A", "Zenith mobile"],
    ["Name A–Z", "Atlas platform"],
    ["Recently updated", orbit],
  ] as const) {
    await menu(page, "Sort").press("Enter");
    await link(page, sort).press("Enter");
    await expect(tiles.first()).toContainText(name);
    await expect(tiles).toHaveCount(12);
  }
  const search = main(page).getByRole("searchbox");
  await search.fill("A");
  await expect(main(page)).toContainText("Enter 2 to 100");
  const delayed = gate();
  const release = gate();
  const finished = gate();
  await page.route("**/projects/search", async (route) => {
    const req = route.request();
    expect(req.method()).toBe("POST");
    if (req.postDataJSON().text === "Atlas" && req.postDataJSON().archived === "exclude") {
      const response = await route.fetch();
      delayed.resolve();
      await release.promise;
      await route.fulfill({ response });
      finished.resolve();
    } else await route.continue();
  });
  await search.fill("Atlas");
  await delayed.promise;
  await expect(main(page)).toContainText("Loading…");
  const figures = page.waitForRequest(/\/project-figures\?/);
  await search.fill("Synthetic/Repo");
  const requested = new URL((await figures).url()).searchParams.getAll("projectId");
  await expect(link(page, "Active 1")).toBeVisible();
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toContainText(orbit);
  expect(requested).toEqual([(await link(page, orbit).getAttribute("href"))!.split("/").at(-1)]);
  release.resolve();
  await finished.promise;
  await expect(tiles.first()).toContainText(orbit);
  const privateQuery = "unmatched-directory-text";
  await search.fill(privateQuery);
  await expect(main(page)).toContainText("No matching projects.");
  await link(page, "Archived 0").click();
  await expect(main(page)).toContainText("No matching projects.");
  expect(page.url()).not.toContain(privateQuery);
  expect(await page.title()).not.toContain(privateQuery);
  expect((await readFile(serverLogFile(), "utf8")).includes(privateQuery)).toBe(false);
  await search.clear();
  await expect(main(page)).toContainText("No archived projects.");
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.addEventListener("hashchange", () => resolve(), { once: true });
        location.hash = "create-project-name";
      }),
  );
  await expect(link(page, "Archived 0")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.route("**/projects/search", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await link(page, "Active 13").click();
  await button(page, "Try again").click();
  await expect(tiles).toHaveCount(12);
  await search.fill("Field notes");
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toContainText("Field notes");
  await search.clear();
  await expect(tiles).toHaveCount(12);
  await views(page, "personal");

  await link(page, "Grid").click();
  const renamed = await page.request.patch(last!.replace("/app/", "/api/v1/"), {
    headers: { origin: BASE_URL },
    data: { revision: 0, name: orbit },
  });
  expect(renamed.ok()).toBe(true);
  await button(page, "Show more").click();
  await expect(main(page).getByRole("status")).toHaveText(
    "The list changed. It starts from the beginning.",
  );
  await expect(link(page, "Active 13")).toBeVisible();
  await expect(tiles).toHaveCount(12);
  await expect(tiles.first().getByRole("link", { name: orbit })).toHaveAttribute("href", last!);
  await link(page, "List").click();
  await expect(main(page).getByRole("status")).toHaveCount(0);
  await link(page, "Grid").click();
  const moved = await page.request.patch(beacon!.replace("/app/", "/api/v1/"), {
    headers: { origin: BASE_URL },
    data: { revision: 0, name: "Beacon app" },
  });
  expect(moved.ok()).toBe(true);
  await button(page, "Show more").click();
  await expect(main(page).getByRole("status")).toHaveText(
    "The list changed. It starts from the beginning.",
  );
  await menu(page, "Tracked time").click();
  await link(page, "Today").click();
  await expect(main(page).getByRole("status")).toHaveCount(0);
  await button(page, "Show more").click();
  await expect(tiles).toHaveCount(13);
  await expect(link(page, orbit)).toHaveCount(2);
  await search.fill("Synthetic/Repo");
  await expect(link(page, "Active 1")).toBeVisible();
  const selected = await link(page, orbit).getAttribute("href");
  for (const action of ["Edit", "Archive"]) {
    await act(page, orbit, action);
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Synthetic/Repo");
    await expect(dialog).toContainText(selected!.split("/").at(-1)!);
    await expect(dialog).not.toContainText(last!.split("/").at(-1)!);
    if (action === "Archive") {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.screenshot({ path: test.info().outputPath("archive-dark.png") });
    }
    await page.keyboard.press("Escape");
  }
});

test("Team roles share status while only the Owner receives time and budgets", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const guest = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(guest, E2E_USERS.directoryMember);
    const path = await projects(page, E2E_USERS.directoryOwner, true);
    const id = await seedDirectory(path.split("/")[3]!, true);
    await guest.goto(path + "/" + id);
    const timer = guest.getByRole("region", { name: "Project timer" });
    await timer.getByRole("button", { name: "Start timer" }).click();
    await expect(timer.getByRole("button", { name: "Pause timer" })).toBeVisible();
    await page.goto(path);
    const tile = grid(page).getByRole("listitem").first();
    await expect(tile).toContainText("Jamie River · Working");
    await expect(main(page).getByText("Completed sessions only")).toBeVisible();
    await expect(main(page)).toContainText("Others may also be working.");
    for (const period of ["Today", "This week", "This month", "All time"]) {
      await menu(page, "Tracked time").click();
      await link(page, period).click();
      await expect(tile).toContainText(period + (period === "All time" ? "3 h" : "0 h"));
      await expect(tile).toContainText("75.00 / 1500.00 USD · 5.00%");
      await expect(tile).toContainText("Unpriced time: 1 h");
      await expect(tile).toContainText("Excluded from usage: 30.00 EUR");
    }
    await views(page, "owner");
    await expect(page.getByRole("row").filter({ hasText: orbit })).toContainText("3 h");
    await act(page, orbit, "Archive");
    await button(page, "Archive project").click();
    await expect(page.getByRole("dialog")).toContainText("Unfinished timer");
    const reload = page.waitForResponse("**/projects/search");
    await button(page, "Cancel").click();
    expect((await reload).ok()).toBe(true);
    await timer.getByRole("button", { name: "Pause timer" }).click();
    await expect(timer.getByRole("button", { name: "Resume timer" })).toBeVisible();
    for (const rsc of [false, true]) {
      const response = await guest.request.get(path, { headers: rsc ? { RSC: "1" } : {} });
      expect(response.status()).toBe(200);
      const body = await response.text();
      expect(body).toContain(orbit);
      expect(body).not.toMatch(reports);
    }
    await guest.goto(path + "?period=allTime#create-project-name");
    await expect(grid(guest)).toContainText("Jamie River · Paused");
    await expect(main(guest)).not.toContainText(reports);
    await expect(menu(guest, "Tracked time")).toHaveCount(0);
    await expect(guest.getByRole("dialog")).toHaveCount(0);
    await expect(link(guest, "Clients")).toHaveCount(0);
    await expect(button(guest, "New project")).toHaveCount(0);
    await menu(guest, "Actions for " + orbit).click();
    await expect(link(guest, "Open project")).toBeVisible();
    await expect(main(guest).locator("details[open] button")).toHaveCount(0);
    await expect(link(guest, "Open on GitHub")).toHaveCount(0);
    await guest.keyboard.press("Escape");
    await views(guest, "member");
    const privateReads: string[] = [];
    guest.on("request", (r) => {
      if (/project-(figures|budgets)/.test(r.url())) privateReads.push(r.url());
    });
    const responses = ["**/work-status/shared", "**/projects/search"].map((path) =>
      guest.waitForResponse(path),
    );
    await main(guest).getByRole("searchbox").fill("Orbit");
    await expect(link(guest, "Active 1")).toBeVisible();
    for (const response of responses) expect(await (await response).text()).not.toMatch(reports);
    await expect(main(guest).getByRole("table", { name: "Projects" })).toContainText(
      "Jamie River · Paused",
    );
    expect(privateReads).toEqual([]);
    await expect(main(guest)).not.toContainText(reports);

    const members = path.replace("/app/", "/api/v1/").replace("/projects", "/members");
    async function transfer(owner: Page) {
      const { userId, membershipVersion } = (
        await (await owner.request.get(members)).json()
      ).data.find((item: { role: string }) => item.role === "MEMBER");
      expect(
        (
          await owner.request.patch(members, {
            headers: { origin: BASE_URL },
            data: { userId, membershipVersion },
          })
        ).ok(),
      ).toBe(true);
    }
    for (let n = 1; n <= 7; n++) await addProject(page, path, "Poster " + n);
    for (const action of ["Show more", "search", "edit", "no matches"]) {
      // The access boundary allows one automatic reload per history entry.
      await page.goto("/app");
      await page.goto(path);
      await expect(grid(page)).toContainText("1500.00 USD");
      if (action === "edit") await act(page, orbit, "Edit");
      await transfer(page);
      const reload = page.waitForResponse(
        (r) => r.request().isNavigationRequest() && new URL(r.url()).pathname === path,
      );
      const extra: string[] = [];
      if (action === "edit") await button(page, "Save changes").click();
      else if (action === "search") await main(page).getByRole("searchbox").fill("Orbit");
      else if (action === "no matches") {
        const release = gate();
        page.on("request", (request) => {
          if (/project-figures|work-status\/shared/.test(request.url())) extra.push(request.url());
        });
        await page.route(
          "**/project-budgets",
          async (route) => {
            await release.promise;
            await route.continue();
          },
          { times: 1 },
        );
        await main(page).getByRole("searchbox").fill("Missing project");
        await expect(main(page)).toContainText("No matching projects.");
        release.resolve();
      } else await button(page, "Show more").click();
      await expect(button(page, "New project")).toHaveCount(0);
      await expect(grid(page)).toContainText(orbit);
      expect(await (await reload).text()).not.toMatch(reports);
      expect(extra).toEqual([]);
      await expect(main(page)).not.toContainText(reports);
      await expect(link(page, "Clients")).toHaveCount(0);
      await expect(button(page, "New project")).toHaveCount(0);
      await expect(menu(page, "Tracked time")).toHaveCount(0);
      await menu(page, "Actions for " + orbit).click();
      await expect(main(page).locator("details[open] button")).toHaveCount(0);
      await transfer(guest);
    }
  } finally {
    await guest.close();
  }
});

test("Owner creates with a mark, edits, handles a conflict, archives and restores", async ({
  page,
}) => {
  test.setTimeout(90000);
  const path = await projects(page, E2E_USERS.directoryChanges);
  const api = path.replace("/app/", "/api/v1/");
  const dialog = page.getByRole("dialog");
  const name = dialog.getByLabel("Project name");
  await page.goto(path + "#create-project-name");
  await expect(name).toBeFocused();
  await name.fill("Studio");
  await name.press("Tab");
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("group", { name: "Icon" }).getByRole("radio")).toHaveCount(11);
  await expect(dialog.getByRole("group", { name: "Color" }).getByRole("radio")).toHaveCount(9);
  await expect(dialog.getByRole("radio", { name: "Logo" })).toBeChecked();
  await page.keyboard.press("Tab");
  await page.keyboard.press("ArrowRight");
  await expect(dialog.getByRole("radio", { name: "Purple" })).toBeChecked();
  const saved = page.waitForResponse(
    (r) => r.request().method() === "PATCH" && r.url().includes(api + "/"),
  );
  await button(page, "Create project").press("Enter");
  const result = (await (await saved).json()).data;
  expect(result).toMatchObject({ name: "Studio", color: "purple", icon: "logo" });
  await expect(
    main(page).getByRole("status").filter({ hasText: "Project created." }),
  ).toBeFocused();
  await expect(link(page, "Open project Studio")).toHaveAttribute("href", path + "/" + result.id);
  await openCreatedProject(page);
  await expect(page).toHaveURL(path + "/" + result.id);
  await page.goBack();
  await expect(link(page, "Active 1")).toBeVisible();
  await expect(link(page, "Archived 0")).toBeVisible();
  await act(page, "Studio", "Edit");
  await expect(dialog).toContainText(result.id);
  await expect(dialog).toContainText("No repository");
  await page.setViewportSize(desktop);
  await inspect(page, "edit");
  await page.setViewportSize(mobile);
  await inspect(page, "edit-360");
  await name.fill("Outdated");
  const changed = await page.request.patch(api + "/" + result.id, {
    headers: { origin: BASE_URL },
    data: { revision: result.revision, name: "Studio design" },
  });
  expect(changed.ok()).toBe(true);
  await button(page, "Save changes").click();
  await expect(dialog).toContainText("changed elsewhere");
  await expect(dialog).toContainText("Saved name: Studio design");
  await expect(name).toHaveValue("Outdated");
  const discard = page.waitForEvent("dialog").then(async (question) => {
    await question.accept();
    expect(question.message()).toBe(leaveWarning + " Discard your project details?");
  });
  await button(page, "Reload projects").click();
  await discard;
  await act(page, "Studio design", "Edit");
  await name.fill("Archive demo");
  await dialog.getByRole("group", { name: "Icon" }).getByRole("radio", { name: "Default" }).check();
  await dialog.getByRole("radio", { name: "Mint" }).check();
  await button(page, "Save changes").click();
  await link(page, "Archive demo").click();
  await expect(page).toHaveURL(path + "/" + result.id);
  await page.goBack();
  await expect(link(page, "Archive demo")).toBeVisible();
  await expect(link(page, "Studio design")).toHaveCount(0);
  await openInRouter(page, "Archive demo", path + "/" + result.id);
  const historyRead = gate();
  await page.route(
    api + "/search",
    async (route) => {
      await historyRead.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await page.goBack();
  await expect(main(page).getByRole("status")).toHaveText("Loading…");
  await expect(grid(page)).toHaveCount(0);
  await expect(link(page, "Active 1")).toHaveCount(0);
  historyRead.resolve();
  await expect(link(page, "Archive demo")).toBeVisible();
  await expect(link(page, "Studio design")).toHaveCount(0);
  await act(page, "Archive demo", "Edit");
  await expect(dialog.getByRole("radio", { name: "Mint" })).toBeChecked();
  await expect(
    dialog.getByRole("group", { name: "Icon" }).getByRole("radio", { name: "Default" }),
  ).toBeChecked();
  await button(page, "Cancel").click();
  await act(page, "Archive demo", "Archive");
  const release = gate();
  await page.route(
    api + "/" + result.id,
    async (route) => {
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await button(page, "Archive project").click();
  const working = dialog.getByRole("status");
  await expect(working).toBeFocused();
  for (const key of ["Escape", "Tab", "Shift+Tab"]) {
    await page.keyboard.press(key);
    await expect(working).toBeFocused();
  }
  release.resolve();
  await expect(main(page)).toContainText("No active projects.");
  await link(page, "Archived 1").click();
  await link(page, "Archive demo").click();
  await expect(page).toHaveURL(path + "/" + result.id);
  await page.goBack();
  await expect(link(page, "Active 0")).toBeVisible();
  await expect(link(page, "Archived 1")).toHaveAttribute("aria-current", "page");
  await act(page, "Archive demo", "Restore");
  await expect(dialog).toContainText(result.id);
  await expect(dialog).toContainText("No repository");
  await button(page, "Restore project").click();
  await expect(main(page)).toContainText("No archived projects.");
  await link(page, "Active 1").click();
  await expect(link(page, "Archive demo")).toBeVisible();

  let creates = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname === api) creates++;
  });
  await page.route("**/projects/*", (route) =>
    route.request().method() === "PATCH" ? route.fulfill({ status: 403 }) : route.continue(),
  );
  await newProject(page);
  await name.fill("Archive demo");
  await dialog.getByRole("radio", { name: "Orbit" }).check();
  await button(page, "Create project").click();
  const notice = main(page).getByRole("status").filter({ hasText: "Project created." });
  await expect(notice).toBeFocused();
  await expect(notice).toContainText("Project created. The icon and color were not saved.");
  await expect(link(page, "Open project Archive demo")).toBeVisible();
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { level: 1, name: "Archive demo" })).toBeVisible();
  expect(creates).toBe(1);
  await page.goto(path);
  await expect(link(page, "Archive demo")).toHaveCount(2);
  for (const action of ["Edit", "Archive"]) {
    await act(page, "Archive demo", action);
    const first = await link(page, "Archive demo").first().getAttribute("href");
    await expect(dialog).toContainText("Archive demo");
    await expect(dialog).toContainText(first!.split("/").at(-1)!);
    await button(page, "Cancel").click();
  }
});

test("Leaving an unconfirmed change reloads the list and both counts", async ({ page }) => {
  const path = await projects(page, E2E_USERS.directoryRecovery);
  const api = path.replace("/app/", "/api/v1/");
  const dialog = page.getByRole("dialog");
  const search = main(page).getByRole("searchbox");
  const name = dialog.getByLabel("Project name");
  for (const [index, exit] of ["Reload projects", "Cancel", "Escape"].entries()) {
    await menu(page, "Sort").click();
    await link(page, "Oldest").click();
    await search.fill("Hidden");
    await expect(link(page, "Active 0")).toBeVisible();
    await page.route(
      api,
      async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(201);
        await route.abort();
      },
      { times: 1 },
    );
    await newProject(page);
    const title = "Saved " + index;
    await name.fill(title);
    await button(page, "Create project").click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "We could not confirm that the project was created. Reload the projects. If it was saved, it is first in the list.",
    );
    page.once("dialog", (dialog) => dialog.accept());
    if (exit === "Escape") await page.keyboard.press("Escape");
    else await button(page, exit!).click();
    await expect(link(page, "Active " + (index + 1))).toHaveAttribute("aria-current", "page");
    await expect(link(page, "Archived 0")).toBeVisible();
    await expect(grid(page).getByRole("listitem").first()).toContainText(title);
    await expect(search).toHaveValue("");
    await expect(menu(page, "Sort")).toContainText("Recently updated");
    await expect(page).toHaveURL(path);
  }

  await page.route("**/projects/*", async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort();
  });
  await act(page, "Saved 0", "Archive");
  await button(page, "Archive project").click();
  await expect(dialog.getByRole("alert")).toContainText("We could not confirm the change.");
  await button(page, "Cancel").click();
  await expect(link(page, "Active 2")).toBeVisible();
  await expect(link(page, "Archived 1")).toBeVisible();
  await expect(link(page, "Saved 0")).toHaveCount(0);
  await page.unroute("**/projects/*");
  await link(page, "Saved 1").click();
  await expect(page.getByRole("heading", { level: 1, name: "Saved 1" })).toBeVisible();
  await page.goBack();
  await expect(link(page, "Active 2")).toBeVisible();
  await expect(link(page, "Archived 1")).toBeVisible();
  await expect(link(page, "Saved 0")).toHaveCount(0);

  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
  await page.goForward();
  await expect(link(page, "Active 2")).toBeVisible();
  await expect(link(page, "Archived 1")).toBeVisible();
  await link(page, "Saved 1").click();
  await editProject(page);
  await page.getByLabel("Project name").fill("From project");
  await button(page, "Save changes").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("From project");
  await page.goBack();
  await expect(projectTab(page, "Overview")).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(link(page, "From project")).toBeVisible();
  await expect(link(page, "Saved 1")).toHaveCount(0);
  await link(page, "From project").click();
  await changeProjectState(page);
  await expect(button(page, "Restore project")).toBeVisible();
  await page.goBack();
  await expect(projectTab(page, "Overview")).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(link(page, "Active 1")).toBeVisible();
  await expect(link(page, "Archived 2")).toBeVisible();
  await expect(link(page, "From project")).toHaveCount(0);
});

async function addProject(page: Page, path: string, name: string) {
  const response = await page.request.post(path.replace("/app/", "/api/v1/"), {
    headers: { origin: BASE_URL },
    data: { name, creationKey: crypto.randomUUID() },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).data.id as string;
}

test("Cancel and Escape refresh a project archived elsewhere after an edit conflict", async ({
  page,
}) => {
  const path = await projects(page, E2E_USERS.directoryConflict);
  for (const [index, exit] of ["Cancel", "Escape"].entries()) {
    const id = await addProject(page, path, "Canvas");
    await page.goto(path);
    const release = gate();
    await page.route(
      "**/project-budgets",
      async (route) => {
        await release.promise;
        await route.continue();
      },
      { times: 1 },
    );
    await main(page).getByRole("searchbox").fill("Canvas");
    await expect(grid(page)).toContainText("0 h");
    await expect(grid(page)).toContainText("Loading…");
    let reads = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/projects/search")) reads++;
    });
    await act(page, "Canvas", "Edit");
    const name = page.getByLabel("Project name");
    await name.fill("   ");
    const alert = page.getByRole("dialog").getByRole("alert");
    await button(page, "Save changes").click();
    await expect(alert).toContainText("Enter a project name");
    await expect(alert).toBeFocused();
    await name.fill("Rain");
    release.resolve();
    await expect(main(page)).toContainText("No budget");
    await page.keyboard.type(" drops");
    await expect(name).toHaveValue("Rain drops");
    await name.fill("   ");
    await button(page, "Save changes").click();
    await expect(alert).toBeFocused();
    page.once("dialog", (dialog) => dialog.accept());
    await button(page, "Cancel").click();
    await act(page, "Canvas", "Edit");
    expect(reads).toBe(0);
    const archive = await page.request.patch(path.replace("/app/", "/api/v1/") + "/" + id, {
      headers: { origin: BASE_URL },
      data: { revision: 0, archive: true },
    });
    expect(archive.ok()).toBe(true);
    await button(page, "Save changes").click();
    await expect(page.getByRole("dialog")).toContainText("changed elsewhere");
    if (exit === "Escape") await page.keyboard.press("Escape");
    else await button(page, exit!).click();
    await expect(link(page, "Active 0")).toBeVisible();
    await expect(link(page, "Archived " + (index + 1))).toBeVisible();
    await expect(link(page, "Canvas")).toHaveCount(0);
  }
});

test("creation stays on the list and the next edit dismisses the status", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize(desktop);
  const path = await projects(page, E2E_USERS.directoryCreated);
  await addProject(page, path, "Other");
  await link(page, "List").click();
  await menu(page, "Sort").click();
  await link(page, "Oldest").click();
  const search = main(page).getByRole("searchbox");
  await search.fill("Other");
  await expect(link(page, "Other")).toBeVisible();
  await newProject(page);
  await page.getByLabel("Project name").fill("Saved");
  await button(page, "Create project").click();
  const status = main(page).getByRole("status").filter({ hasText: "Project created." });
  await expect(status).toBeFocused();
  await expect(status).toContainText("Project created.");
  await expect(link(page, "Open project Saved")).toBeVisible();
  await expect(link(page, "Active 2")).toHaveAttribute("aria-current", "page");
  await expect(main(page).getByRole("row").nth(1)).toContainText("Saved");
  await expect(search).toHaveValue("");
  await expect(menu(page, "Sort")).toContainText("Recently updated");
  await expect(page).toHaveURL(path + "?view=list");
  await expect(main(page)).not.toContainText("Loading…");
  await page.screenshot({ path: test.info().outputPath("created-dark.png") });
  await act(page, "Other", "Edit");
  await page.getByLabel("Project name").fill("Renamed");
  await expect(status).toHaveCount(0);
  const patch = page.waitForRequest(
    (r) => r.method() === "PATCH" && r.url().includes("/projects/"),
  );
  await button(page, "Save changes").click();
  expect((await patch).postDataJSON()).toEqual({ revision: expect.any(Number), name: "Renamed" });
  await expect(link(page, "Renamed")).toBeVisible();
  await expect(link(page, "Saved")).toBeVisible();
});

test("same-page Back and Forward restore controls and read the selected list", async ({ page }) => {
  const path = await projects(page, E2E_USERS.directoryHistory);
  await addProject(page, path, "Canvas");
  await page.goto(path);
  await page.evaluate(() => {
    location.hash = "create-project-name";
  });
  await button(page, "Cancel").click();
  await link(page, "Archived 0").click();
  await link(page, "List").click();
  await menu(page, "Sort").click();
  await link(page, "Oldest").click();
  await menu(page, "Tracked time").click();
  await link(page, "Today").click();
  await expect(main(page)).toContainText("No archived projects.");
  await addProject(page, path, "Poster");
  await page.goBack();
  await expect(page).toHaveURL(path);
  await expect(link(page, "Active 2")).toHaveAttribute("aria-current", "page");
  await expect(link(page, "Grid")).toHaveAttribute("aria-current", "page");
  await expect(grid(page)).toContainText("Poster");
  await page.goForward();
  await expect(link(page, "Archived 0")).toHaveAttribute("aria-current", "page");
  await expect(link(page, "List")).toHaveAttribute("aria-current", "page");
  await expect(menu(page, "Sort")).toContainText("Oldest");
  await expect(menu(page, "Tracked time")).toContainText("Today");
  await expect(main(page)).toContainText("No archived projects.");
});

for (const scenario of ["without search", "with search", "after a newer rename"]) {
  const filtered = scenario === "with search";
  test("a timer refresh updates the open list " + scenario, async ({ page }) => {
    const path = await projects(
      page,
      filtered
        ? E2E_USERS.directoryFilter
        : scenario === "without search"
          ? E2E_USERS.directoryTimer
          : E2E_USERS.directoryRefresh,
      true,
    );
    const id = await addProject(page, path, "Canvas");
    await addProject(page, path, "Other");
    await page.goto(path);
    await openInRouter(page, "Canvas", path + "/" + id);
    const timer = page.getByRole("region", { name: "Project timer" });
    await timer.getByRole("button", { name: "Start timer" }).click();
    await expect(timer.getByRole("status")).toHaveText("Timer running.");
    const started = gate();
    const release = gate();
    await page.route(
      "**/timer",
      async (route) => {
        started.resolve();
        await release.promise;
        await route.continue();
      },
      { times: 1 },
    );
    await timer.getByRole("button", { name: "Stop timer" }).click();
    await started.promise;
    await page.goBack();
    const search = main(page).getByRole("searchbox");
    if (filtered) await search.fill("Canvas");
    await expect(link(page, filtered ? "Active 1" : "Active 2")).toBeVisible();
    await expect(link(page, "Canvas")).toBeVisible();
    if (scenario === "after a newer rename") {
      const captured = gate();
      const deliver = gate();
      await page.route(
        path + "?*",
        async (route) => {
          const response = await route.fetch();
          captured.resolve();
          await deliver.promise;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      release.resolve();
      await captured.promise;
      await act(page, "Canvas", "Edit");
      await page.getByLabel("Project name").fill("Canvas updated");
      await button(page, "Save changes").click();
      await expect(link(page, "Canvas updated")).toBeVisible();
      const read = page.waitForResponse("**/projects/search");
      deliver.resolve();
      await read;
      await expect(grid(page)).toContainText("No budget");
      await expect(link(page, "Canvas updated")).toBeVisible();
      await expect(link(page, "Canvas")).toHaveCount(0);
      return;
    }
    if (filtered) await act(page, "Canvas", "Edit");
    const edit = await page.request.patch(path.replace("/app/", "/api/v1/") + "/" + id, {
      headers: { origin: BASE_URL },
      data: { revision: 0, name: "Canvas updated" },
    });
    expect(edit.ok()).toBe(true);
    let searches = 0;
    page.on("request", (r) => {
      if (r.url().endsWith("/projects/search")) searches++;
    });
    release.resolve();
    await expect(link(page, "Canvas updated")).toBeVisible();
    await expect(search).toHaveValue(filtered ? "Canvas" : "");
    await expect(link(page, "Other")).toHaveCount(filtered ? 0 : 1);
    expect(searches).toBe(2);
    if (filtered) {
      await button(page, "Cancel").click();
      await expect(main(page).getByRole("heading", { level: 1 })).toBeFocused();
    }
  });
}

test("a search timeout allows a retry and report timeouts leave the other fields usable", async ({
  page,
}) => {
  const path = await projects(page, E2E_USERS.directoryDeadline);
  const id = await addProject(page, path, "Canvas");
  await page.goto(path);
  const expire = await controlDeadline(page);
  const search = main(page).getByRole("searchbox");
  for (const phase of ["search", "budgets", "empty"]) {
    const started = gate();
    const release = gate();
    const finished = gate();
    await page.route(
      phase === "search" ? "**/projects/search" : "**/project-budgets",
      async (route) => {
        const response = await route.fetch();
        started.resolve();
        await release.promise;
        await route.fulfill({ response });
        finished.resolve();
      },
      { times: 1 },
    );
    await search.fill(phase === "search" ? "Canvas" : phase === "empty" ? "Missing" : "updated");
    await started.promise;
    if (phase === "budgets") {
      await expect(grid(page)).toContainText("0 h");
      await expect(grid(page)).toContainText("Loading…");
    }
    if (phase === "empty") {
      await expect(main(page)).toContainText("No matching projects.");
      await expire();
      release.resolve();
      await finished.promise;
      await expect(main(page)).toContainText("No matching projects.");
      await expect(main(page)).not.toContainText(/Unavailable|Try again/i);
      continue;
    }
    await expire();
    if (phase === "search") {
      await expect(main(page).getByRole("alert")).toContainText("Projects unavailable.");
      await expect(grid(page)).toHaveCount(0);
      const edit = await page.request.patch(path.replace("/app/", "/api/v1/") + "/" + id, {
        headers: { origin: BASE_URL },
        data: { revision: 0, name: "Canvas updated" },
      });
      expect(edit.ok()).toBe(true);
      await button(page, "Try again").click();
    } else {
      await expect(grid(page).getByText(/Lifetime budget\s*Unavailable/)).toHaveCount(1);
      await expect(grid(page)).toContainText("0 h");
      await expect(link(page, "Canvas updated")).toBeVisible();
      await search.clear();
    }
    await expect(link(page, "Canvas updated")).toBeVisible();
    await expect(grid(page)).toContainText("No budget");
    release.resolve();
    await finished.promise;
    await expect(link(page, "Canvas")).toHaveCount(0);
    await expect(grid(page)).toContainText("No budget");
  }
});
