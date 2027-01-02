import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, expectNoHorizontalScroll, test } from "./support/fixtures";
import { BASE_URL, E2E_USERS } from "./support/env";
import { personal } from "./support/project-pages";
import { deleteE2eUsers, setE2eTimeZone } from "./support/test-db";
import { sampleActivity } from "./support/overview-github";

const owner = E2E_USERS.teamPageOwner;
test.beforeEach(async () => deleteE2eUsers([owner.email]));
const daily = (page: Page) => page.getByRole("region", { name: "Daily activity" });
const counts = (page: Page) =>
  page.locator("[data-project-row]").getByText("Open PRs", { exact: true }).locator("..");
const retry = (page: Page) =>
  daily(page).getByRole("button", { name: "Try again for GitHub" }).first();
const path = "**/github-activity?*";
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
  const p = await personal(page);
  await setE2eTimeZone(owner.email, "Europe/Sofia");
  await page.clock.install({ time: new Date("2026-10-25T18:00Z") });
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
  const p = await personal(page);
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
  const p = await personal(page);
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
