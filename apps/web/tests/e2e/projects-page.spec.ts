import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { BASE_URL, E2E_USERS, serverLogFile } from "./support/env";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";
import { newProject } from "./support/new-project";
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
  /budget|trackedSeconds|tracked time|1500\.00|unratedSeconds|otherCurrencies|usagePercent|\btracked\b/i;
const main = (page: Page) => page.getByRole("main");
const link = (page: Page, name: string) => main(page).getByRole("link", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const menu = (page: Page, label: string) =>
  main(page).locator('summary[aria-label^="' + label + '"]');
const grid = (page: Page) => main(page).getByRole("list", { name: "Projects" });
async function projects(page: Page, user: { name: string; email: string }, team = false) {
  await signUp(page, user);
  if (team) {
    await page.getByLabel("Team workspace name").fill("Atlas Studio");
    await button(page, "Create team workspace").click();
  }
  const workspace = page
    .getByRole("list", { name: "Workspaces" })
    .getByRole("listitem")
    .filter({ hasText: team ? "Atlas Studio" : "Personal workspace" });
  await workspace.getByRole("link", { name: "Projects", exact: true }).click();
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
  });
  try {
    await plain.goto(path + "?cursor=old");
    await expect(grid(plain).getByRole("listitem").first()).toContainText(orbit);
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
  await search.fill("Synthetic/Repo");
  await expect(link(page, "Active 1")).toBeVisible();
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toContainText(orbit);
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
    await button(page, "Cancel").click();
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
    const response = guest.waitForResponse(
      (r) => r.request().method() === "POST" && !!r.request().headers()["next-action"],
    );
    await main(guest).getByRole("searchbox").fill("Orbit");
    await expect(link(guest, "Active 1")).toBeVisible();
    expect(await (await response).text()).not.toMatch(reports);
    await expect(main(guest)).not.toContainText(reports);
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
  await expect(page).toHaveURL(path + "/" + result.id);
  await page.goto(path);
  await act(page, "Studio", "Edit");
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
  await button(page, "Reload projects").click();
  await act(page, "Studio design", "Edit");
  await name.fill("Archive demo");
  await dialog.getByRole("group", { name: "Icon" }).getByRole("radio", { name: "Default" }).check();
  await dialog.getByRole("radio", { name: "Mint" }).check();
  await button(page, "Save changes").click();
  await act(page, "Archive demo", "Edit");
  await expect(dialog.getByRole("radio", { name: "Mint" })).toBeChecked();
  await expect(
    dialog.getByRole("group", { name: "Icon" }).getByRole("radio", { name: "Default" }),
  ).toBeChecked();
  await button(page, "Cancel").click();
  await act(page, "Archive demo", "Archive");
  await button(page, "Archive project").click();
  await expect(main(page)).toContainText("No active projects.");
  await link(page, "Archived 1").click();
  await act(page, "Archive demo", "Restore");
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
  await expect(page.getByRole("heading", { level: 1, name: "Archive demo" })).toBeVisible();
  await expect(page.getByText("Project created. The icon and color were not saved.")).toBeVisible();
  expect(creates).toBe(1);
  await page.goto(path);
  await expect(link(page, "Archive demo")).toHaveCount(2);
  for (const action of ["Edit", "Archive"]) {
    await act(page, "Archive demo", action);
    await expect(dialog).toContainText(/Archive demo · [a-f0-9]{8}/);
    await button(page, "Cancel").click();
  }
});
