import { cleanAccounts } from "./support/account-switch";
import { BASE_URL, E2E_USERS } from "./support/env";
import { seed } from "./support/finance";
import { expect, signUp, test } from "./support/fixtures";
import { team } from "./support/project-pages";
import { seedLegacySession, withTestDatabase } from "./support/test-db";

test.beforeEach(cleanAccounts);
test.afterAll(cleanAccounts);
const headers = { origin: BASE_URL };

for (const change of ["archive", "role", "removal", "expiry"]) {
  test(
    (change === "expiry" ? "Forward" : "Back") + " checks cached project pages after " + change,
    async ({ browser, context, page }) => {
      test.setTimeout(90000);
      await signUp(page, E2E_USERS.teamPageOwner);
      const t = await team(browser);
      try {
        const { project } = await seed(t.workspaceId);
        const root = t.root + "/projects/" + project;
        const session = await seedLegacySession(t.workspaceId, project);
        const { entry, invoice, task } = await withTestDatabase(async (db) => {
          async function first(sql: string, id: string) {
            return (await db.query<{ id: string }>(sql, [id])).rows[0]!.id;
          }
          return {
            entry: await first('SELECT id FROM "TimeEntry" WHERE "projectId"=$1', project),
            invoice: await first(
              'SELECT id FROM "Invoice" WHERE "projectId"=$1 AND number=1',
              project,
            ),
            task: await first(
              'SELECT id FROM "Task" WHERE "projectId"=$1 AND "archivedAt" IS NULL',
              t.id,
            ),
          };
        });
        const bill = root + "/invoices/" + invoice;
        const tabs = [];
        for (const path of [
          root + "/sessions/" + session,
          root + "/time-entries/" + entry,
          bill,
          bill + "/print",
          t.path + "/tasks/" + task,
        ]) {
          const tab = await context.newPage();
          const initial = tab.waitForResponse("/api/v1/me");
          if (change === "expiry") {
            await tab.goto("/app/settings");
            await expect(tab.getByLabel("Display name")).toBeVisible();
            await expect(tab.getByLabel("Display name")).toBeEnabled();
            await tab.evaluate((path) => Reflect.get(window, "next").router.push(path), path);
            await expect(tab).toHaveURL(path);
          } else await tab.goto(path);
          await initial;
          const main = tab.getByRole("main");
          await expect(main).toBeVisible();
          await expect(main).not.toContainText("Page not found");
          // Wait for this page to hydrate before storing it in the router cache.
          await expect(main.locator(".connection-status summary").first()).toBeVisible();
          const title = await main.locator("h1").innerText();
          const origin = await tab.evaluate(() => performance.timeOrigin);
          if (change === "expiry") await tab.goBack();
          else await tab.evaluate(() => Reflect.get(window, "next").router.push("/app/settings"));
          await expect(tab.getByLabel("Display name")).toBeVisible();
          await expect(tab.getByLabel("Display name")).toBeEnabled();
          tabs.push({ path, tab, title, origin });
        }
        if (change === "archive") {
          for (const id of [project, t.id])
            expect(
              (
                await page.request.patch(t.api + "/projects/" + id, {
                  headers,
                  data: { archive: true, revision: 0 },
                })
              ).ok(),
            ).toBe(true);
        } else if (change === "expiry") await context.clearCookies();
        else {
          expect(
            (await page.request.patch(t.api + "/members", { headers, data: t.target })).ok(),
          ).toBe(true);
          if (change === "removal") {
            const userId = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
            const membershipVersion = (await (await page.request.get(t.api + "/presence")).json())
              .data.membershipVersion;
            expect(
              (
                await t.guest.request.delete(t.api + "/members", {
                  headers,
                  data: { userId, membershipVersion },
                })
              ).ok(),
            ).toBe(true);
          }
        }
        for (const { path, tab, title, origin } of tabs)
          await test.step(path, async () => {
            const main = tab.getByRole("main");
            if (change === "archive") {
              await tab.route(t.api, (route) => route.abort(), { times: 1 });
              const failed = tab.waitForEvent("requestfailed", {
                predicate: (r) => r.url().endsWith(t.api),
                timeout: 5000,
              });
              await tab.goBack();
              await failed;
              await expect(main.locator("h1")).toHaveText(title);
              expect(await tab.evaluate(() => performance.timeOrigin)).toBe(origin);
              await tab.goForward();
              await expect(tab.getByLabel("Display name")).toBeVisible();
              await expect(tab.getByLabel("Display name")).toBeEnabled();
            }
            const checked = tab.waitForResponse("/api/v1/me", { timeout: 5000 });
            if (change === "expiry") await tab.goForward();
            else await tab.goBack();
            await checked;
            if (change === "expiry") await expect(tab).toHaveURL(/\/sign-in/);
            else if (change === "archive") {
              if (path.startsWith(bill)) await expect(main.locator("h1")).toHaveText(title);
              else await expect(main).toContainText("This project is archived.");
            } else if (change === "role" && path.includes("/tasks/")) {
              await expect(tab.locator("aside")).toContainText("Member");
              await expect(main.locator("h1")).toHaveText(title);
            } else await expect(main.locator("h1")).toHaveText("Page not found");
          });
      } finally {
        await t.guest.close();
      }
    },
  );
}
