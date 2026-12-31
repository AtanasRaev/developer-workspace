import { randomUUID } from "node:crypto";
import type { APIResponse, Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { seed } from "./support/finance";
import { goBackAndSignOut } from "./support/go-back-and-sign-out";
import { scanAccessibility } from "./support/scan-accessibility";
import { setE2eTimeZone, withTestDatabase } from "./support/test-db";

const headers = { origin: BASE_URL };
const zone = "Pacific/Kiritimati";
const boxes = (page: Page) => page.getByRole("checkbox");
const create = (page: Page) => page.getByRole("button", { name: "Create draft" });
const select = (page: Page, code = "EUR") =>
  page.getByRole("button", { name: "Select all " + code });
const main = (page: Page) => page.getByRole("main");

async function setup(page: Page, user: { name: string; email: string }, team = false) {
  await signUp(page, user);
  await setE2eTimeZone(user.email, zone);
  const personal = (await page
    .getByRole("link", { name: "Finances", exact: true })
    .getAttribute("href"))!.split("/")[3]!;
  const workspace: string = team
    ? (
        await (
          await page.request.post("/api/v1/workspaces", {
            headers,
            data: { name: "Studio", creationKey: randomUUID() },
          })
        ).json()
      ).data.id
    : personal;
  const data = await seed(workspace);
  const root = "/app/workspaces/" + workspace;
  const projectPath = root + "/projects/" + data.project;
  const old = projectPath + "/invoices";
  const list = root + "/invoices?projectId=" + data.project;
  const api = old.replace("/app", "/api/v1");
  return { ...data, root, projectPath, old, list, api, path: old + "/new", workspace };
}

async function entries(project: string, count: number, currency = "EUR", sameTime = false) {
  return withTestDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `WITH added AS (
      INSERT INTO "TimeEntry" (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,description,"updatedAt")
      SELECT gen_random_uuid(),p."workspaceId",p.id,gen_random_uuid(),t,t+interval '1 second',true,'Private entry note',now()
      FROM "Project" p, (SELECT '2026-03-04 09:59:59Z'::timestamptz - (CASE WHEN $4 THEN 0 ELSE n END)*interval '1 minute' AS t
        FROM generate_series(0,$2::int-1) n) times WHERE p.id=$1 RETURNING *)
      INSERT INTO "TimeEntryPriceSegment" ("workspaceId","entryId","startsAt","endsAt","rateAmount",currency,"rateRevision")
      SELECT "workspaceId",id,"startsAt","endsAt",18,$3::"ProjectCurrency",1 FROM added RETURNING "entryId" AS id`,
      [project, count, currency, sameTime],
    );
    return rows.map((row) => row.id);
  });
}

test("equal sessions stay distinct and the rounded selection matches the draft after a double click", async ({
  page,
}) => {
  const { path, project, api } = await setup(page, E2E_USERS.prepareRates);
  const ids = await entries(project, 2, "EUR", true);
  const [yen] = await entries(project, 1, "JPY");
  await page.goto(path);
  await expect(main(page)).toContainText(zone);
  await expect(main(page)).not.toContainText("Private entry note");
  const ordered = [...ids, yen!].sort().reverse();
  await expect(main(page)).not.toContainText(project);
  for (const [index, id] of ordered.entries()) {
    await expect(boxes(page).nth(index)).toHaveValue(id);
    await expect(boxes(page).nth(index)).toHaveAccessibleName(
      new RegExp("Entry " + id.slice(-8) + " · Row " + (index + 1) + "$"),
    );
    await expect(main(page)).not.toContainText(id);
  }
  await expect(main(page).getByText(/^Entry /)).toHaveCount(3);
  const yenBox = page.getByRole("checkbox", { name: new RegExp("Entry " + yen!.slice(-8)) });
  await yenBox.check();
  await expect(select(page)).toBeDisabled();
  await expect(main(page)).toContainText("only one currency");
  await yenBox.uncheck();
  for (const id of ids) {
    const box = page.getByRole("checkbox", {
      name: new RegExp("Harbour.*2026-03-04 23:59:59.*2026-03-05 00:00:00.*Entry " + id.slice(-8)),
    });
    await expect(box).toHaveValue(id);
    await box.press("Space");
    await expect(box).toBeChecked();
    await expect(yenBox).toBeDisabled();
    await expect(box.locator("xpath=ancestor::tr")).toContainText("0.01 EUR");
    if (id === ids[0]) await expect(main(page)).not.toContainText("Rounding");
  }
  await expect(main(page)).toContainText("2 selected · 2 s");
  await expect(main(page)).toContainText("Total · 0.01 EUR");
  await expect(main(page)).toContainText("the total is exact");
  const due = page.getByLabel("Draft due date");
  await expect(due).toHaveAttribute("min", "0001-01-01");
  await expect(due).toHaveAttribute("max", "9999-12-31");
  await due.fill("2020-03-31");
  await expect(main(page)).toContainText("cannot finalize");
  let writes = 0;
  page.on("request", (r) => {
    if (r.url().endsWith(api) && r.method() === "POST") writes++;
  });
  // Keep the real response body available after the browser opens the draft.
  let created!: APIResponse;
  await page.route(
    "**" + api,
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      created = await route.fetch({ maxRedirects: 0 });
      await route.fulfill({ response: created });
    },
    { times: 1 },
  );
  const response = page.waitForResponse((r) => r.url().endsWith(api) && r.status() === 201);
  await create(page).dblclick();
  await response;
  const draft = (await created.json()).data;
  expect(draft).toMatchObject({
    total: "0.01",
    currency: "EUR",
    dueDate: "2020-03-31",
    lines: [{ amount: "0.01" }, { amount: "0.00" }],
  });
  expect(draft.lines.map((l: { sourceEntryId: string }) => l.sourceEntryId)).toEqual(ids.sort());
  await expect(page).toHaveURL(path.replace(/new$/, draft.id));
  await expect(main(page)).toContainText("0.01 EUR");
  expect(writes).toBe(1);
});

test("100 and 101 entries use work order and a selection on one page", async ({ page }) => {
  const { project, path } = await setup(page, E2E_USERS.preparePages);
  const added = await entries(project, 97);
  await page.goto(path);
  await expect(boxes(page)).toHaveCount(100);
  await expect(boxes(page).first()).toHaveValue(added[0]!);
  const more = page.getByRole("link", { name: "More entries" });
  await expect(more).toHaveCount(0);
  const pageIds = () =>
    boxes(page).evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
  await expect(boxes(page).last()).toHaveAccessibleName(/2025-03-03 02:00:00/);
  const firstIds = await pageIds();
  expect(firstIds.slice(0, 97)).toEqual(added);
  const paging = "Pages follow the order in which the work was recorded, newest first.";
  await expect(main(page)).not.toContainText(paging);
  const [extra] = await entries(project, 1, "EUR", true);
  const byId = [...firstIds, extra!].sort().reverse();
  await page.reload();
  await expect(boxes(page)).toHaveCount(100);
  await expect(main(page)).toContainText("only to this page");
  await expect(main(page)).toContainText(paging);
  expect((await pageIds()).sort().reverse()).toEqual(byId.slice(0, 100));
  await expect(more).toHaveAttribute("href", path + "?after=" + byId[99]);
  await select(page).click();
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(100);
  await expect(main(page)).toContainText("100 selected");
  page.once("dialog", (dialog) => dialog.dismiss());
  await more.click();
  await expect(boxes(page).first()).toBeChecked();
  page.once("dialog", (dialog) => dialog.accept());
  await more.click();
  await expect(boxes(page)).toHaveCount(1);
  await expect(boxes(page)).not.toBeChecked();
  await expect(main(page)).toContainText(paging);
  await expect(boxes(page)).toHaveValue(byId[100]!);
  await expect(boxes(page)).toHaveAccessibleName(/Harbour.*202[56]-/);
  await expect(main(page).getByText(/^Entry /)).toHaveCount(0);
  await page.getByRole("link", { name: "First entries" }).click();
  await expect(page).toHaveURL(path);
  await expect(boxes(page)).toHaveCount(100);
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
});

test("other tab claims an entry, edits another, deletes it and changes the client", async ({
  page,
}) => {
  const { path, api, client, other, project } = await setup(page, E2E_USERS.prepareConflict);
  const tab = await page.context().newPage();
  await tab.goto(path);
  await page.goto(path);
  await select(page).click();
  await page.getByLabel("Draft due date").fill("2035-02-01");
  const taken = await boxes(page).first().inputValue();
  const changed = await boxes(page).nth(1).inputValue();
  const kept = await boxes(page).last().inputValue();
  const selected = page.locator(`input[type=checkbox][value="${kept}"]`);
  // Claim it after the browser checks the entries, before the POST gets the lock.
  await page.route(
    api,
    async (route) => {
      await tab.locator(`input[type=checkbox][value="${taken}"]`).check();
      await create(tab).click();
      await expect(tab.getByRole("heading", { name: "Draft invoice" })).toBeVisible();
      await route.continue();
    },
    { times: 1 },
  );
  await create(page).click();
  await expect(boxes(page)).toHaveCount(2);
  await expect(page.getByText(/available entries changed/)).toBeFocused();
  await expect(selected).toBeChecked();
  await expect(page.getByLabel("Draft due date")).toHaveValue("2035-02-01");
  await withTestDatabase(async (db) => {
    await db.query('UPDATE "TimeEntryPriceSegment" SET "rateAmount"=70 WHERE "entryId"=$1', [
      changed,
    ]);
  });
  await create(page).click();
  await expect(main(page)).toContainText("70.0000 EUR");
  await expect(main(page)).toContainText("2 selected");
  await withTestDatabase(async (db) => {
    await db.query('DELETE FROM "TimeEntry" WHERE id=$1', [changed]);
  });
  await create(page).click();
  await expect(boxes(page)).toHaveCount(1);
  await expect(selected).toBeChecked();
  await withTestDatabase(async (db) => {
    await db.query('UPDATE "Client" SET name=$2 WHERE id=$1', [client, "New client name"]);
  });
  await create(page).click();
  await expect(main(page)).toContainText("New client name");
  await expect(selected).toBeChecked();
  for (const clientId of [other, null]) {
    const response = await tab.request.patch(api.replace(/\/invoices$/, ""), {
      headers,
      data: { clientId, revision: clientId ? 0 : 1 },
    });
    expect(response.status()).toBe(200);
    await create(page).click();
    if (clientId) {
      await expect(main(page)).toContainText("Check the selection");
      await expect(main(page).locator("dd").last()).toHaveText("vale");
      await expect(selected).toBeChecked();
    } else {
      await expect(main(page)).toContainText("No client assigned");
      await expect(main(page)).toContainText("No draft was created");
      await expect(create(page)).toHaveCount(0);
    }
  }
  const drafts = await withTestDatabase((db) =>
    db.query('SELECT "clientId" FROM "Invoice" WHERE "projectId"=$1 AND number IS NULL', [project]),
  );
  expect(drafts.rows).toEqual([{ clientId: client }, { clientId: client }]);
});

test("a refusal keeps input and a lost answer opens only this project's drafts", async ({
  page,
}) => {
  const { path, api, list } = await setup(page, E2E_USERS.prepareLost);
  await page.goto(path);
  await select(page).click();
  await page.route(api + "/eligible-entries", (route) => route.abort(), { times: 1 });
  await create(page).click();
  await expect(page.getByText(/Could not check the entries/)).toBeFocused();
  let attempts = 0;
  await page.route(api, async (route) => {
    if (++attempts === 1) return route.fulfill({ status: 429, json: {} });
    const result = await route.fetch();
    expect(result.status()).toBe(201);
    await route.abort();
  });
  await create(page).click();
  await expect(page.getByText(/Request limit/)).toBeFocused();
  await expect(main(page)).toContainText("3 selected");
  await create(page).click();
  await expect(page).toHaveURL(list + "&status=draft#check-drafts");
  await expect(page.getByText(/result is unknown/)).toBeVisible();
  await expect(page.getByRole("table", { name: "Invoices" }).locator("tbody tr")).toHaveCount(2);
  expect(attempts).toBe(2);
});

test("unsent selection survives sign out, tabs, Back and reload, history checks the account", async ({
  page,
}) => {
  const { list } = await setup(page, E2E_USERS.prepareGuard);
  await page.goto(list);
  await page.getByRole("link", { name: "Prepare invoice" }).click();
  await boxes(page).first().check();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText(/lose your invoice selection/)).toBeVisible();
  await page.getByRole("button", { name: "Stay" }).click();
  for (const act of [
    () => page.getByRole("link", { name: "Budgets", exact: true }).click(),
    () => page.getByRole("link", { name: "Back to invoices" }).click(),
    () => page.evaluate(() => history.back()),
    () => page.evaluate(() => location.reload()),
  ]) {
    const dialog = page.waitForEvent("dialog");
    const task = act();
    await (await dialog).dismiss();
    await task;
    await expect(boxes(page).first()).toBeChecked();
  }
  await boxes(page).first().uncheck();
  const tab = await page.context().newPage();
  await page.goto(list);
  await goBackAndSignOut(page, {
    check: () => expect(boxes(page)).toHaveCount(3),
    signOut: async () => {
      expect((await tab.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
    },
  });
  await page.goForward();
  await expect(page).toHaveURL(/\/sign-in/);
  await signUp(tab, E2E_USERS.prepareNext);
  for (const act of [() => page.goBack(), () => page.goForward(), () => page.reload()]) {
    await act();
    await expect(page.locator("body")).not.toContainText("Harbour");
    await expect(page.locator("body")).not.toContainText("45.1234");
  }
});

test("Team Owner follows old bookmarks, invalid projects stay hidden", async ({ page }) => {
  const { path, old, list, project, api } = await setup(page, E2E_USERS.prepareLinks, true);
  const saved = (await (await page.request.get(api)).json()).data[0];
  for (const suffix of ["", "?after=" + saved.id]) {
    await page.goto(old + suffix);
    await expect(page).toHaveURL(list);
    await expect(page.getByRole("link", { name: "Prepare invoice" })).toHaveAttribute("href", path);
  }
  for (const value of [randomUUID(), "invalid"]) {
    for (const url of [old, path]) {
      const response = await page.request.get(url.replace(project, value), { maxRedirects: 0 });
      expect([404, 200]).toContain(response.status());
      const body = await response.text();
      expect(body).toMatch(/NEXT_HTTP_ERROR_FALLBACK;404|This page does not exist/);
      expect(body).not.toContain("Harbour");
    }
  }
  await page.goto(path);
  await boxes(page).first().check();
  await page.route(api + "/eligible-entries", (route) =>
    route.fulfill({ status: 403, json: { error: { code: "FORBIDDEN" } } }),
  );
  await create(page).click();
  await expect(main(page).getByRole("alert")).toContainText("no longer have permission");
  await expect(page.locator("body")).not.toContainText("Harbour");
});

test("project mark, rates, archive and empty reasons in both themes and widths", async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const { projectPath, project, client, path, api, archived, workspace, list } = await setup(
    page,
    E2E_USERS.prepareViews,
  );
  const archivePath = projectPath.replace(project, archived);
  await expectPageCsp(page, await page.goto(path));
  await expect(page.getByRole("link", { name: "Invoices", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("link", { name: "Finances", exact: true })).toHaveAttribute(
    "aria-current",
    "location",
  );
  await expect(page.getByRole("banner")).toContainText("Finances");
  await expect(main(page).locator("dd svg")).toHaveCount(1);
  await expect(main(page).locator("dd")).toHaveText(["Harbour", "Vale · " + client.slice(-8)]);
  await expect(main(page).getByText(/^Entry /)).toHaveCount(0);
  await expect(main(page)).toContainText("45.1234 EUR · 1 h");
  await expect(main(page)).toContainText("36.0000 EUR · 1 h");
  await select(page).press("Enter");
  await expect(main(page)).toContainText("3 selected · 6 h");
  await expect(main(page)).toContainText("243.37 EUR");
  async function capture(state: string) {
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of [360, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await expectNoHorizontalScroll(page);
        expect(await scanAccessibility(page)).toEqual([]);
        await page.screenshot({
          fullPage: true,
          path: info.outputPath(state + "-" + colorScheme + "-" + width + ".png"),
        });
      }
    }
  }
  await capture("selection");
  const entryIds = await boxes(page).evaluateAll((inputs) =>
    inputs.map((input) => (input as HTMLInputElement).value),
  );
  await page.getByRole("button", { name: "Clear selection EUR" }).click();
  expect(
    (await page.request.post(api, { headers, data: { clientId: client, entryIds } })).status(),
  ).toBe(201);
  await page.reload();
  await expect(main(page)).toContainText("without a complete rate · 2 h");
  await expect(main(page)).toContainText("several currencies in one entry · 2 h");
  await expect(page.getByRole("link", { name: "Check drafts" })).toHaveAttribute(
    "href",
    list + "&status=draft",
  );
  await expect(boxes(page)).toHaveCount(0);
  await capture("empty");
  await page.goto(archivePath + "/invoices/new");
  await expect(main(page).locator("dd").first()).toHaveText(
    "harbour · Archived · " + archived.slice(-8),
  );
  await expect(boxes(page)).toHaveCount(1);
  await withTestDatabase(async (db) => {
    await db.query('UPDATE "Project" SET "clientId"=null WHERE id IN ($1,$2)', [project, archived]);
  });
  await page.reload();
  await expect(
    page.getByRole("link", { name: "Restore the project and assign a client first" }),
  ).toHaveAttribute("href", archivePath + "/settings#client");
  await page.goto(path);
  await expect(
    page.getByRole("link", { name: "Assign a client in project Settings" }),
  ).toHaveAttribute("href", projectPath + "/settings#client");
  await expect(create(page)).toHaveCount(0);
  await capture("no-client");
  const [id] = await entries(project, 1);
  await withTestDatabase(async (db) => {
    await db.query('UPDATE "Project" SET "clientId"=$2, name=repeat(\'P\',200) WHERE id=$1', [
      project,
      client,
    ]);
    await db.query("UPDATE \"Client\" SET name=repeat('C',200) WHERE id=$1", [client]);
    await db.query(
      `WITH task AS (INSERT INTO "Task" (id,"workspaceId","projectId","creationKey",title,type,"updatedAt")
      VALUES(gen_random_uuid(),$1,$2,gen_random_uuid(),repeat('T',200),'FEATURE',now()) RETURNING id)
      UPDATE "TimeEntry" SET "taskId"=task.id FROM task WHERE "TimeEntry".id=$3`,
      [workspace, project, id],
    );
  });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.reload();
  await expect(boxes(page)).toHaveAccessibleName(new RegExp("T".repeat(200)));
  await expect(main(page)).toContainText("P".repeat(200));
  await expect(main(page).locator("dd").last()).toHaveText("C".repeat(200));
  await expectNoHorizontalScroll(page);
});
