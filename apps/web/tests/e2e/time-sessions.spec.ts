import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { Temporal } from "@js-temporal/polyfill";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { seedWorkHistory, setE2eTimeZone } from "./support/test-db";
import { scanAccessibility } from "./support/scan-accessibility";
import { controlDeadline } from "./support/deadline";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const select = (page: Page, name: string) => page.getByRole("combobox", { name, exact: true });
const search = (page: Page) => page.getByRole("searchbox");
const totals = (page: Page) => page.locator('dl[aria-label="Period totals"]');
const day = "?from=2024-03-31&to=2024-03-31";
const api = "**/work-history/search";
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}
async function personal(page: Page, user: { name: string; email: string }) {
  await signUp(page, user);
  await setE2eTimeZone(user.email, "Europe/Sofia");
  const id = (await (await page.request.get("/api/v1/workspaces")).json()).data[0].id as string;
  return { id, path: "/app/workspaces/" + id + "/time" };
}
async function inspect(page: Page, label: string) {
  await expect(search(page)).toBeEnabled();
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["dark", "light"] as const) {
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
}

test("Personal work uses the local end day, saved prices, pauses and clipped totals", async ({
  page,
}) => {
  const { id, path } = await personal(page, E2E_USERS.historyPersonal);
  const { projectId, taskId } = await seedWorkHistory(id, "personal");
  await expectPageCsp(page, await page.goto(path + day));
  await expect(page.getByText("2024-03-31 to 2024-03-31 · Europe/Sofia")).toBeVisible();
  await expect(page.getByText("The running timer is not included.")).toBeVisible();
  await expect(totals(page)).toHaveText(
    "Total tracked2 hRows2Estimated earningsEUR 30.00USD 60.00Missing rate",
  );
  const rows = page.getByRole("article");
  await expect(rows).toHaveCount(2);
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["2024-04-01", "2024-03-31"]);
  await expect(rows.first()).toContainText("Manual");
  await expect(rows.first()).toContainText("No rate");
  await expect(rows.first()).toContainText("In period 15 min");
  await expect(rows.first().getByRole("link")).toHaveAttribute(
    "href",
    /\/time-entries\/[\da-f-]+$/,
  );
  await expect(rows.last()).toContainText("2024-03-30 23:30:00 UTC+02:00");
  await expect(rows.last()).toContainText("05:00:00 UTC+03:00");
  await expect(rows.last()).toContainText("Paused 2 h 15 min");
  await expect(rows.last()).toContainText("In period 1 h 45 min");
  await expect(rows.last()).toContainText("Not decided or mixedEUR 60.00USD 60.00");
  await expect(rows.last().getByRole("link")).toHaveAttribute(
    "href",
    /\/sessions\/[\da-f-]+\?from=2024-03-31&to=2024-03-31$/,
  );
  await inspect(page, "personal");
  await totals(page).getByRole("link", { name: "Missing rate" }).press("Enter");
  await expect(page).toHaveURL(/billing=missing/);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Manual");
  await page.goBack();
  await expect(rows).toHaveCount(2);
  await select(page, "Billing").selectOption("billable");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Billable");
  await select(page, "Billing").selectOption("nonbillable");
  await expect(page.getByText("No sessions match these filters.")).toBeVisible();
  await button(page, "Clear filters").press("Enter");
  await expect(rows).toHaveCount(2);
  const projects = select(page, "Project");
  const labels = await projects.locator("option").allTextContents();
  expect(new Set(labels.filter((name) => name.startsWith("Atlas mobile"))).size).toBe(2);
  expect(labels).toContain("Release notes (archived)");
  await projects.selectOption({ label: "Release notes (archived)" });
  await expect(page.getByText("No sessions match these filters.")).toBeVisible();
  await projects.selectOption(projectId);
  await expect(page).toHaveURL(new RegExp("projectId=" + projectId));
  await expect(rows).toHaveCount(2);
  await page.goto(path + day + "&taskId=" + taskId);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Review the map");
  await expect(page.getByText("Task from link")).toBeVisible();
  await button(page, "Clear filters").click();
  await expect(rows).toHaveCount(2);
  await expect(page).not.toHaveURL(/taskId/);
});

test("period steps, custom limits, UTC fallback and empty state", async ({ page }) => {
  const { path } = await personal(page, E2E_USERS.historyPeriods);
  await page.goto(path);
  await expect(page.getByText("No saved work in this period.")).toBeVisible();
  await inspect(page, "empty");
  const today = Temporal.Now.plainDateISO("Europe/Sofia");
  const period = select(page, "Period");
  const range = (from: Temporal.PlainDate, to: Temporal.PlainDate) =>
    expect(
      page.getByText(from.toString() + " to " + to.toString() + " · Europe/Sofia"),
    ).toBeVisible();
  await expect(period).toHaveValue("last30");
  await range(today.subtract({ days: 29 }), today);
  await button(page, "Previous period").press("Enter");
  await range(today.subtract({ days: 59 }), today.subtract({ days: 30 }));
  await button(page, "Next period").press("Enter");
  await range(today.subtract({ days: 29 }), today);
  await period.selectOption("today");
  await range(today, today);
  await period.selectOption("week");
  await range(
    today.subtract({ days: today.dayOfWeek - 1 }),
    today.add({ days: 7 - today.dayOfWeek }),
  );
  await period.selectOption("month");
  await range(today.with({ day: 1 }), today.with({ day: today.daysInMonth }));
  await button(page, "Previous period").press("Enter");
  const month = today.subtract({ months: 1 });
  await range(month.with({ day: 1 }), month.with({ day: month.daysInMonth }));
  await period.selectOption("custom");
  await page.getByLabel("From", { exact: true }).fill("2024-01-01");
  const to = page.getByLabel("To", { exact: true });
  await to.fill("2025-01-01");
  await button(page, "Apply dates").press("Enter");
  await expect(page.getByText(/Choose 1 to 366/)).toBeFocused();
  await to.focus();
  await page.keyboard.press("Tab");
  await expect(page.getByText(/Choose 1 to 366/)).not.toBeFocused();
  await to.fill("2024-12-31");
  await button(page, "Apply dates").press("Enter");
  await expect(period).toBeFocused();
  await expect(page.getByText("2024-01-01 to 2024-12-31 · Europe/Sofia")).toBeVisible();
  await setE2eTimeZone(E2E_USERS.historyPeriods.email, "Unknown/Zone");
  await page.reload();
  await expect(page.getByText(/The server used UTC/)).toBeVisible();
});

test("Members see only their own work on every Time address, until removal or transfer", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const owner = await browser.newPage({ baseURL: BASE_URL });
  const second = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(page, E2E_USERS.historyMember);
    await signUp(second, E2E_USERS.historySecond);
    await signUp(owner, E2E_USERS.historyOwner);
    const headers = { origin: BASE_URL };
    const created = await owner.request.post("/api/v1/workspaces", {
      headers,
      data: { name: "Atlas Studio", creationKey: randomUUID() },
    });
    expect(created.status()).toBe(201);
    const id = (await created.json()).data.id;
    const path = "/app/workspaces/" + id + "/time";
    await seedWorkHistory(id, "team");
    await owner.goto(path);
    await expect(owner.getByText("All work in this Team.")).toBeVisible();
    await expect(owner.getByRole("article")).toHaveCount(3);
    await expect(totals(owner)).toContainText("EUR 90.00");
    await expect(owner.getByRole("link", { name: "Week", exact: true })).toBeVisible();
    await page.goto("/app/workspaces/" + id + "/projects");
    const privateWork =
      /Owner design review|Second release plan|billable|amounts?|hasMissingRate|rateAmount|invoice|timesheet|Download CSV|EUR\b|Estimated earnings|Week total|All billing|No rate/i;
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    const navigation = page.waitForResponse(
      (response) => new URL(response.url()).pathname === path,
    );
    await page.getByRole("link", { name: "Time tracking" }).press("Enter");
    expect(await (await navigation).text()).not.toMatch(privateWork);
    await expect(page.getByText("Only your own work.")).toBeVisible();
    for (const suffix of [
      "",
      "?view=week",
      "?billing=missing",
      "?date=2024-03-31",
      "?projectCursor=test",
      "?entryCursor=test",
    ]) {
      const response = await page.goto(path + suffix);
      expect(await response!.text()).not.toMatch(privateWork);
      await expect(page.getByRole("article")).toHaveCount(1);
      await expect(page.getByRole("article")).toContainText("Update search results");
      await expect(page.getByRole("article").getByRole("link")).toHaveAttribute(
        "href",
        /\/sessions\/[\da-f-]+\?/,
      );
      await expect(page.getByRole("link", { name: "Week", exact: true })).toHaveCount(0);
      await expect(select(page, "Billing")).toHaveCount(0);
      await expect(totals(page)).toHaveText("Total tracked30 minRows1");
    }
    await inspect(page, "member");
    const response = page.waitForResponse(api);
    await search(page).fill("search results");
    const answer = await response;
    expect(answer.request().postData()).not.toMatch(/billable|missingRate/);
    expect(await answer.text()).not.toMatch(privateWork);
    await expect(page.getByRole("article")).toHaveCount(1);
    expect(requests.filter((url) => /time-summary|timesheet\.csv|time-entries/.test(url))).toEqual(
      [],
    );
    const members = "/api/v1/workspaces/" + id + "/members";
    const roster = await owner.request.get(members);
    const member = (await roster.json()).data.find(
      (item: { name: string }) => item.name === E2E_USERS.historyMember.name,
    );
    const removed = await owner.request.delete(members, {
      headers,
      data: { userId: member.userId, membershipVersion: member.membershipVersion },
    });
    expect(removed.ok()).toBe(true);
    await search(page).fill("update");
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("Update search results");

    await owner.goto(path + day);
    await expect(owner.getByRole("article")).toHaveCount(50);
    const successor = (await roster.json()).data.find(
      (item: { name: string }) => item.name === E2E_USERS.historySecond.name,
    );
    const transfer = await owner.request.patch(members, {
      headers,
      data: { userId: successor.userId, membershipVersion: successor.membershipVersion },
    });
    expect(transfer.ok()).toBe(true);
    const refused = owner.waitForResponse(api);
    await button(owner, "Show more").click();
    expect((await refused).status()).toBe(400);
    await expect(owner.getByText("Only your own work.")).toBeVisible();
    await expect(owner.getByRole("link", { name: "Week", exact: true })).toHaveCount(0);
    await expect(select(owner, "Billing")).toHaveCount(0);
    await expect(owner.getByRole("article")).toHaveCount(0);
    await expect(totals(owner)).toHaveText("Total tracked0 sRows0");
  } finally {
    await owner.close();
    await second.close();
  }
});

test("paging preserves totals, cancels old searches and recovers from timeout and sign-out", async ({
  page,
}) => {
  const { id, path } = await personal(page, E2E_USERS.historySearch);
  await seedWorkHistory(id, "pages");
  await page.goto(path + day);
  const rows = page.getByRole("article");
  await expect(rows).toHaveCount(50);
  await expect(totals(page)).toContainText("Rows53");
  const totalsBefore = await totals(page).textContent();
  const request = page.waitForRequest(api);
  await button(page, "Show more").press("Enter");
  expect((await request).postDataJSON().cursor).toBeTruthy();
  await expect(rows).toHaveCount(53);
  expect(new Set(await rows.getByRole("link").allTextContents()).size).toBe(53);
  await expect(totals(page)).toHaveText(totalsBefore!);
  await expect(button(page, "Show more")).toHaveCount(0);
  await expect(page.getByText("End of results.")).toBeFocused();
  const input = search(page);
  for (const text of ["x", "z".repeat(101)]) {
    await input.fill(text);
    await expect(page.getByText("Enter 2 to 100 characters to search.")).toBeVisible();
    await expect(totals(page)).toHaveCount(0);
  }
  const held = gate(),
    delivered = gate();
  await page.route(
    api,
    async (route) => {
      const response = await route.fetch();
      await held.promise;
      await route.fulfill({ response });
      delivered.resolve();
    },
    { times: 1 },
  );
  const slow = page.waitForRequest(api);
  await input.fill("launch notes");
  expect((await slow).postDataJSON().q).toBe("launch notes");
  await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(0);
  await expect(totals(page)).toHaveCount(0);
  await input.fill("Night survey");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Review the map");
  held.resolve();
  await delivered.promise;
  await expect(page).toHaveURL(path + day);
  await expect(totals(page)).toContainText("Rows1");
  await expect(input).toBeFocused();
  const expire = await controlDeadline(page);
  const delayed = gate();
  await page.route(
    api,
    async (route) => {
      await delayed.promise;
      await route.abort();
    },
    { times: 1 },
  );
  const pending = page.waitForRequest(api);
  await input.fill("route");
  await pending;
  await expire();
  await expect(button(page, "Try again")).toBeVisible();
  await expect(totals(page)).toHaveCount(0);
  delayed.resolve();
  await button(page, "Try again").press("Enter");
  await expect(totals(page)).toContainText("Rows51");
  await page.context().clearCookies();
  await input.fill("change");
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(rows).toHaveCount(0);
});

test("Show more updates the totals after an addition, a time correction and a billing change", async ({
  page,
}) => {
  const { id, path } = await personal(page, E2E_USERS.historyCount);
  const { projectId } = await seedWorkHistory(id, "pages");
  await page.goto(path + day + "&projectId=" + projectId);
  await search(page).fill("route");
  await expect(totals(page)).toContainText("Total tracked51 minRows51");
  const entries = `/api/v1/workspaces/${id}/projects/${projectId}/time-entries`;
  const entry = await page.request.post(entries, {
    headers: { origin: BASE_URL },
    data: {
      creationKey: randomUUID(),
      description: "New route",
      startsAt: "2024-03-31T08:00:00Z",
      endsAt: "2024-03-31T09:00:00Z",
    },
  });
  expect(entry.status()).toBe(201);
  const created = (await entry.json()).data;
  await button(page, "Show more").click();
  await expect(page.getByRole("article")).toHaveCount(52);
  await expect(totals(page)).toContainText("Total tracked1 h 51 minRows52");
  await expect(page.getByRole("article").last()).toContainText("New route");
  await expect(page.getByText("End of results.")).toBeVisible();

  await page.reload();
  await search(page).fill("route");
  await expect(totals(page)).toContainText("Total tracked1 h 51 minRows52");
  const url = entries + "/" + created.id;
  const corrected = { startsAt: "2024-03-31T07:00:00Z", endsAt: "2024-03-31T09:00:00Z" };
  const change = await page.request.patch(url, {
    headers: { origin: BASE_URL },
    data: { ...corrected, revision: created.revision },
  });
  expect(change.ok()).toBeTruthy();
  await button(page, "Show more").click();
  await expect(page.getByRole("article")).toHaveCount(52);
  await expect(page.getByRole("article").last()).toContainText("2 h");
  await expect(totals(page)).toContainText("Total tracked2 h 51 minRows52");
  await expect(page.getByText("End of results.")).toBeVisible();

  await page.reload();
  await search(page).fill("route");
  await expect(totals(page)).toContainText("Total tracked2 h 51 minRows52");
  await expect(totals(page).getByRole("link", { name: "Missing rate" })).toHaveCount(0);
  const billing = await page.request.patch(url, {
    headers: { origin: BASE_URL },
    data: { ...corrected, revision: (await change.json()).data.revision, billable: true },
  });
  expect(billing.ok()).toBeTruthy();
  await button(page, "Show more").click();
  await expect(page.getByRole("article")).toHaveCount(52);
  await expect(page.getByRole("article").last()).toContainText("Billable");
  await expect(totals(page)).toContainText("Total tracked2 h 51 minRows52");
  await expect(totals(page).getByRole("link", { name: "Missing rate" })).toBeVisible();
  await expect(page.getByText("End of results.")).toBeVisible();
});

test("relative periods use the account clock at local midnight and on restore", async ({
  page,
}) => {
  const { path } = await personal(page, E2E_USERS.historyMidnight);
  await page.clock.setFixedTime(new Date("2024-03-31T20:59:59Z"));
  await page.goto(path);
  const period = select(page, "Period");
  await period.selectOption("today");
  const dates = (from: string, to: string) =>
    expect(page.getByText(from + " to " + to + " · Europe/Sofia")).toBeVisible();
  await dates("2024-03-31", "2024-03-31");
  await page.clock.setFixedTime(new Date("2024-03-31T21:00:00Z"));
  await search(page).fill("map");
  await dates("2024-04-01", "2024-04-01");
  await period.selectOption("week");
  await dates("2024-04-01", "2024-04-07");
  await period.selectOption("month");
  await dates("2024-04-01", "2024-04-30");
  await page.clock.setFixedTime(new Date("2024-04-30T21:00:00Z"));
  await page.goBack();
  await dates("2024-04-29", "2024-05-05");
  await page.goForward();
  await dates("2024-05-01", "2024-05-31");
  await period.selectOption("last30");
  await dates("2024-04-02", "2024-05-01");
  await page.clock.setFixedTime(new Date("2024-05-01T21:00:00Z"));
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
  await dates("2024-04-03", "2024-05-02");
  await button(page, "Previous period").click();
  await dates("2024-03-04", "2024-04-02");

  await setE2eTimeZone(E2E_USERS.historyMidnight.email, "Pacific/Honolulu");
  for (const state of ["pending", "one character", "error"]) {
    await test.step(`Previous period keeps the confirmed date during search (${state})`, async () => {
      await page.clock.setFixedTime(new Date("2024-04-01T09:59:59Z"));
      await page.goto(path);
      await select(page, "Period").selectOption("today");
      await expect(page.getByText("2024-03-31 to 2024-03-31 · Pacific/Honolulu")).toBeVisible();
      await page.clock.setFixedTime(new Date("2024-04-01T10:00:00Z"));
      await search(page).fill("route");
      await expect(page.getByText("2024-04-01 to 2024-04-01 · Pacific/Honolulu")).toBeVisible();
      const held = gate();
      try {
        if (state === "one character") {
          await search(page).fill("s");
          await expect(page.getByText("Enter 2 to 100 characters to search.")).toBeVisible();
        } else {
          await page.route(
            api,
            async (route) => {
              if (state === "error") return route.fulfill({ status: 500 });
              const response = await route.fetch();
              await held.promise;
              await route.fulfill({ response });
            },
            { times: 1 },
          );
          const request = page.waitForRequest(api);
          await search(page).fill("survey");
          expect((await request).postDataJSON().from).toBe("2024-04-01");
          if (state === "error") await expect(button(page, "Try again")).toBeVisible();
          else await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
        }
        await select(page, "Period").selectOption("custom");
        for (const name of ["From", "To"])
          await expect(page.getByLabel(name, { exact: true })).toHaveValue("2024-04-01");
        await button(page, "Previous period").click();
        await expect(page).toHaveURL(path + day);
      } finally {
        held.resolve();
      }
      await search(page).fill("route");
      await expect(page.getByText("2024-03-31 to 2024-03-31 · Pacific/Honolulu")).toBeVisible();
    });
  }
});

test("a new account zone corrects relative dates and preserves explicit dates", async ({
  page,
}) => {
  const user = E2E_USERS.historyZone;
  const { path } = await personal(page, user);
  await page.goto(path + day);
  await page.clock.setFixedTime(new Date("2024-03-31T22:00:00Z"));
  await setE2eTimeZone(user.email, "Pacific/Honolulu");
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/work-history/search")) reads.push(request.postDataJSON().from);
  });
  await select(page, "Period").selectOption("today");
  await expect(page.getByText("2024-03-31 to 2024-03-31 · Pacific/Honolulu")).toBeVisible();
  expect(reads).toEqual(["2024-04-01", "2024-03-31"]);
  await search(page).fill("map");
  await expect(page.getByText("No sessions match these filters.")).toBeVisible();
  expect(reads.slice(2)).toEqual(["2024-03-31"]);
  await button(page, "Previous period").click();
  await expect(page.getByText("2024-03-30 to 2024-03-30 · Pacific/Honolulu")).toBeVisible();
  await setE2eTimeZone(user.email, "Europe/Sofia");
  await search(page).fill("plan");
  await expect(page.getByText("2024-03-30 to 2024-03-30 · Europe/Sofia")).toBeVisible();
  expect(reads.slice(3)).toEqual(["2024-03-30", "2024-03-30"]);
});

test("Today keeps Week after reload", async ({ page }) => {
  const { path } = await personal(page, E2E_USERS.historyWeek);
  await page.goto(path + "?date=2024-03-31");
  await page.getByRole("link", { name: "Today", exact: true }).click();
  await expect(page.getByRole("link", { name: "Week", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page).not.toHaveURL(/date=/);
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Calendar navigation" })).toBeVisible();
  await expect(page).toHaveURL(path + "?view=week");
});
