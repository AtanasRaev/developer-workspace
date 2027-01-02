import { checkDraftSignOut, leaveWarning } from "./support/unsaved-sign-out";
import { menuItem } from "./support/frame";
import { paths, personal, team } from "./support/project-pages";
import { randomUUID } from "node:crypto";
import type { BrowserContext, Page, Route } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import {
  deleteE2eUsers,
  withDelayedPage,
  seedReceivedReports,
  seedTaskPages,
  withTestDatabase,
} from "./support/test-db";
import { scanAccessibility } from "./support/scan-accessibility";
import {
  changeProjectState,
  editProject,
  projectSettings,
  projectTab,
} from "./support/new-project";

const owner = E2E_USERS.teamPageOwner,
  member = E2E_USERS.teamPageMember,
  other = E2E_USERS.teamPageOther;
const headers = { origin: BASE_URL };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const main = (page: Page) => page.getByRole("main");
const alert = (page: Page) => main(page).getByRole("alert");
const budget = (page: Page) => page.getByLabel("Budget amount");
const secret = (page: Page) => page.getByLabel("New terminal token");
// Hydration of the sidebar can finish before the project guard installs both listeners.
async function observeGuard(context: BrowserContext) {
  await context.addInitScript(() => {
    const add = EventTarget.prototype.addEventListener;
    const listeners = new WeakMap<object, AbortSignal>();
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      add.call(this, type, listener, options);
      if (!listener || typeof options !== "object" || !options?.signal) return;
      if (this === window && type === "focus") listeners.set(listener, options.signal);
      if (
        this === document &&
        type === "visibilitychange" &&
        listeners.get(listener) === options.signal
      ) {
        const root = document.documentElement;
        root.dataset.guard = "active";
        options.signal.addEventListener("abort", () => delete root.dataset.guard);
      }
    };
  });
}
test.beforeEach(async ({ context }) => {
  await observeGuard(context);
  await deleteE2eUsers([owner.email, member.email, other.email]);
});

async function client(page: Page, api: string) {
  const reply = await page.request.post(api + "/clients", {
    headers,
    data: { name: "Harbour survey office" },
  });
  expect(reply.status()).toBe(201);
  return (await reply.json()).data.id as string;
}
test("The project header, both Settings pages and Reports fit both themes and widths", async ({
  page,
  browser,
}) => {
  test.setTimeout(180000);
  const p = await personal(page);
  const t = await team(browser);
  await t.guest.close();
  await seedReceivedReports(p.id, "teamPageOwner");
  const clientId = await client(page, p.api);
  expect(
    (await page.request.patch(p.project, { headers, data: { revision: 0, clientId } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(p.project + "/rates", {
        headers,
        data: { revision: 1, amount: "95", currency: "EUR" },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.patch(p.project, {
        headers,
        data: { revision: 2, budget: { amount: "8600", currency: "EUR" } },
      })
    ).ok(),
  ).toBe(true);
  for (const colorScheme of ["dark", "light"] as const)
    for (const width of [1440, 360]) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 960 });
      for (const [name, project, tab] of [
        ["overview", p, "Overview"],
        ["personal-settings", p, "Settings"],
        ["team-settings", t, "Settings"],
        ["reports", p, "Reports"],
      ] as const) {
        const response = await page.goto(
          project.path + (tab === "Overview" ? "" : "/" + tab.toLowerCase()),
        );
        await expectPageCsp(page, response);
        if (tab === "Settings") await projectSettings(page);
        await expect(projectTab(page, tab)).toHaveAttribute("aria-current", "page");
        const nav = page.getByRole("navigation", { name: "Project sections" });
        await expect(nav.getByRole("link")).toHaveText([
          "Overview",
          "Tasks",
          "GitHub",
          "Time",
          ...(project === p ? ["AI agents"] : []),
          "Finances",
          "Reports",
          "Settings",
        ]);
        for (const [label, suffix] of [
          ["Time", "/time"],
          ["Finances", "/finances"],
          ...(project === p ? [["AI agents", "/herdr-monitoring/history"]] : []),
        ] as [string, string][]) {
          await expect(projectTab(page, label)).toHaveAttribute(
            "href",
            project.root + suffix + "?projectId=" + project.id,
          );
        }
        if (project === p)
          await expect(main(page).locator("header:not(.page-head)").first()).toContainText(
            "Harbour survey office",
          );
        await expectNoHorizontalScroll(page);
        expect(await scanAccessibility(page)).toEqual([]);
        await page.screenshot({
          path: test.info().outputPath(["frame", name, colorScheme, width].join("-") + ".png"),
          fullPage: true,
          animations: "disabled",
        });
      }
    }
});

test("Settings warns once on each exit and clears secrets and drafts across accounts", async ({
  page,
}) => {
  const p = await personal(page, "W".repeat(200));
  await page.setViewportSize({ width: 360, height: 800 });
  const second = await page.context().newPage();
  try {
    await second.goto("/app");
    await page.goto(p.path);
    await projectSettings(page);
    await expectNoHorizontalScroll(page);
    await page.setViewportSize({ width: 1440, height: 960 });
    await button(page, "Create terminal token").click();
    await expect(secret(page)).toBeFocused();
    await projectTab(page, "Reports").press("Enter");
    await expect(projectTab(page, "Reports")).toHaveAttribute("aria-current", "page");
    await page.goBack();
    await projectSettings(page);
    await expect(secret(page)).toHaveCount(0);
    await button(page, "Create task read token").click();
    await expect(secret(page)).toBeFocused();
    await page.reload();
    await projectSettings(page);
    await expect(secret(page)).toHaveCount(0);
    await budget(page).fill("12435");
    await checkDraftSignOut(page);
    for (const action of [
      () => projectTab(page, "Overview").click(),
      () => page.getByRole("link", { name: "Back to projects" }).click(),
      () => page.evaluate(() => history.back()),
      () =>
        page.evaluate(() => {
          window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
        }),
      () => page.evaluate(() => location.reload()),
    ]) {
      const event = page.waitForEvent("dialog", { timeout: 5000 });
      const running = action().catch(() => undefined);
      const prompt = await event;
      expect(prompt.type()).toBe("beforeunload");
      await prompt.dismiss();
      await running;
      await expect(budget(page)).toBeVisible();
      await expect(budget(page)).toHaveValue("12435");
    }
    await editProject(page);
    await page.getByLabel("Project name").fill("Unsaved project");
    page.once("dialog", (prompt) => prompt.dismiss());
    await button(page, "Cancel").click();
    await expect(page.getByLabel("Project name")).toHaveValue("Unsaved project");
    page.once("dialog", (prompt) => prompt.accept());
    await page.keyboard.press("Escape");
    await button(page, "Archive project").click();
    await expect(page.getByRole("dialog")).toContainText(leaveWarning);
    await page.keyboard.press("Escape");
    await expect(budget(page)).toHaveValue("12435");
    await (await menuItem(second, "Sign out")).click();
    await expect(second).toHaveURL("/sign-in");
    await expect(page).toHaveURL("/sign-in", { timeout: 12000 });
    for (const signedIn of [false, true]) {
      if (signedIn) await signUp(second, other);
      for (const go of [() => page.goBack(), () => page.goForward(), () => page.reload()]) {
        await go();
        await expect(budget(page)).toHaveCount(0);
        expect(await page.content()).not.toContain("W".repeat(200));
      }
    }
  } finally {
    await second.close();
  }
});

test("Members and Admins see only their tabs and public project fields on the current and old addresses", async ({
  page,
  browser,
}) => {
  test.setTimeout(120000);
  const p = await personal(page);
  const t = await team(browser);
  const { guest } = t;
  try {
    const clientId = await client(page, t.api);
    expect(
      (await page.request.patch(t.project, { headers, data: { revision: 0, clientId } })).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.post(t.project + "/rates", {
          headers,
          data: { revision: 1, amount: "127.8231", currency: "EUR" },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await page.request.patch(t.project, {
          headers,
          data: { revision: 2, budget: { amount: "82761.53", currency: "EUR" } },
        })
      ).ok(),
    ).toBe(true);
    const privateValues = [
      clientId,
      "Harbour survey office",
      "127.8231",
      "82761.53",
      "Terminal tokens",
      "terminalTokens",
      "clientId",
    ];
    const saved = await (await page.request.get(t.settings)).text();
    for (const value of privateValues.slice(0, 4)) expect(saved).toContain(value);
    async function missing(actor: Page, path: string) {
      await actor.goto(path);
      await expect(actor.getByRole("heading", { name: "Page not found" })).toBeVisible();
      await expect(main(actor)).not.toContainText("Atlas mobile");
    }
    const old = ["/tasks", "/time-entries", "/settings"];
    for (const suffix of old)
      for (const id of [p.id, randomUUID(), "invalid"])
        await missing(page, t.root + "/projects/" + id + suffix);
    const setRole = (role: "MEMBER" | "ADMIN") =>
      withTestDatabase((db) =>
        db.query('UPDATE "WorkspaceMember" SET role=$1 WHERE "workspaceId"=$2 AND "userId"=$3', [
          role,
          t.workspaceId,
          t.target.userId,
        ]),
      );
    for (const role of ["MEMBER", "ADMIN"] as const) {
      if (role === "ADMIN") await setRole(role);
      for (const suffix of ["", "/github", "/reports"]) {
        await guest.goto(t.path + suffix);
        await expect(
          guest.getByRole("navigation", { name: "Project sections" }).getByRole("link"),
        ).toHaveText(["Overview", "Tasks", "GitHub", "Time", "Reports"]);
        const html = await guest.content();
        for (const value of privateValues) expect(html).not.toContain(value);
      }
      for (const suffix of ["", "/rates", "/terminal-tokens"]) {
        const reply = await guest.request.get(t.project + suffix);
        if (suffix) expect([403, 404]).toContain(reply.status());
        else {
          expect(reply.ok()).toBe(true);
          expect(Object.keys((await reply.json()).data)).not.toEqual(
            expect.arrayContaining(["clientId", "budget"]),
          );
        }
        const answer = await reply.text();
        for (const value of [...privateValues, '"budget"']) expect(answer).not.toContain(value);
      }
      await guest.goto(t.path + "/tasks");
      await expect(guest).toHaveURL(
        "/app/tasks?tab=team&team=" + t.workspaceId + "&project=" + t.id,
      );
      await expect(guest.getByRole("link", { name: "Design a route planner" })).toBeVisible();
      await missing(guest, t.settings);
      await missing(guest, t.path + "/time-entries");
    }
    await page.goto(t.settings);
    await changeProjectState(page);
    await expect(button(page, "Restore project")).toBeEnabled();
    await guest.goto(t.path + "/tasks");
    await expect(guest).toHaveURL(
      "/app/tasks?tab=archived&team=" + t.workspaceId + "&project=" + t.id,
    );
    await expect(guest.getByRole("link", { name: "Design a route planner" })).toBeVisible();
    await setRole("MEMBER");
    expect((await page.request.delete(t.api + "/members", { headers, data: t.target })).ok()).toBe(
      true,
    );
    for (const suffix of old) await missing(guest, t.path + suffix);
  } finally {
    await guest.close();
  }
});

test("An access change or archive cancels an unsent change and an old read cannot open another dialog", async ({
  page,
  browser,
}) => {
  await personal(page);
  const t = await team(browser);
  const second = await page.context().newPage();
  try {
    await second.goto("/app");
    await page.goto(t.settings);
    await projectSettings(page);
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "PATCH" && r.url().endsWith(t.project)) sent.push(r.method());
    });
    await page.route(
      "**" + t.project,
      async (route) => {
        await wait;
        await route.continue();
      },
      { times: 1 },
    );
    const read = page.waitForRequest("**" + t.project);
    await button(page, "Edit project").click();
    await read;
    await expect(button(page, "Save changes")).toBeDisabled();
    await page.keyboard.press("Escape");
    await button(page, "Archive project").click();
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Archive project" });
    await expect(confirm).toBeEnabled();
    release();
    expect(
      (
        await second.request.patch(t.project, { headers, data: { revision: 0, archive: true } })
      ).ok(),
    ).toBe(true);
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    await expect(alert(page)).toHaveText("The project was archived.");
    await expect(button(page, "Restore project")).toBeEnabled();
    expect(sent).toEqual([]);
    await changeProjectState(page, true);
    await expect(button(page, "Edit project")).toBeEnabled();
    await editProject(page);
    await page.getByLabel("Project name").fill("Private draft");
    expect((await second.request.patch(t.api + "/members", { headers, data: t.target })).ok()).toBe(
      true,
    );
    await expect(alert(page)).toContainText("no longer have access", { timeout: 12000 });
    await expect(dialog).toHaveCount(0);
    expect(await page.content()).not.toContain("Atlas mobile");
    expect(sent).toEqual(["PATCH"]);
  } finally {
    await second.close();
    await t.guest.close();
  }
});

test("Two drafts survive a revision conflict and a double press saves just one change", async ({
  page,
}) => {
  const p = await personal(page);
  const second = await page.context().newPage();
  try {
    await page.goto(p.settings);
    await projectSettings(page);
    const rate = page.getByLabel("Hourly rate", { exact: true });
    await budget(page).fill("305");
    await rate.fill("43");
    await second.goto(p.settings);
    await projectSettings(second);
    await budget(second).fill("201");
    await button(second, "Save budget").click();
    await expect(budget(second)).toHaveValue("201.00");
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes(p.project) && r.method() !== "GET") writes.push(r.method());
    });
    await button(page, "Save budget").click();
    await expect(alert(page)).toBeFocused();
    await expect(main(page)).toContainText("201.00 EUR");
    await expect(budget(page)).toHaveValue("305");
    expect(writes).toEqual([]);
    await button(page, "Save rate").dblclick();
    await expect(page.getByText("Hourly rate saved.", { exact: true })).toBeFocused();
    await expect(rate).toHaveValue("43.0000");
    await expect(budget(page)).toHaveValue("305");
    await button(page, "Save budget").click();
    await expect(budget(page)).toHaveValue("305.00");
    await expect(page.getByText("Project budget saved.", { exact: true })).toBeFocused();
    expect(writes).toEqual(["POST", "PATCH"]);
    const warnings: string[] = [];
    page.on("dialog", async (d) => {
      warnings.push(d.type());
      await d.accept();
    });
    await projectTab(page, "Overview").press("Enter");
    await expect(page).toHaveURL(p.path);
    expect(warnings).toEqual([]);
  } finally {
    await second.close();
  }
});

for (const mode of [403, 409, 429, 503, "lost"] as const) {
  test("Each Settings write checks the saved state after " + mode, async ({ page }) => {
    test.setTimeout(150000);
    const p = await personal(page);
    const clientId = await client(page, p.api);
    const lost = mode === "lost";
    const writes: string[] = [];
    let refresh = 0;
    page.on("dialog", (d) => d.accept());
    page.on("request", (r) => {
      if (r.method() === "GET" && r.url().endsWith(p.project + "/rates")) refresh++;
    });
    await page.route("**" + p.project + "**", async (route) => {
      const method = route.request().method();
      if (method === "GET") return route.continue();
      writes.push(method);
      if (lost) {
        const answer = await route.fetch();
        expect(answer.ok(), route.request().url()).toBe(true);
        await route.abort("failed");
      } else await route.fulfill({ status: mode, json: { error: { code: "CHANGE_REFUSED" } } });
    });
    async function load() {
      await page.goto(p.settings);
      await projectSettings(page);
    }
    async function write(label: string, method: string, submit = button(page, label)) {
      const count = writes.length;
      const before = refresh;
      await expect(submit).toBeEnabled();
      await submit.click();
      if (lost && (label === "Archive project" || label === "Restore project")) {
        await expect(
          alert(page).filter({
            hasText:
              label === "Archive project"
                ? "The project was archived."
                : "The project was restored.",
          }),
        ).toBeFocused();
        expect(writes.slice(count)).toEqual([method]);
        return;
      }
      await expect(alert(page).filter({ hasNotText: "Saved now:" }), label).toBeFocused();
      if (lost || mode === 503)
        await expect(alert(page).filter({ hasNotText: "Saved now:" })).toContainText(
          "did not confirm",
        );
      await expect.poll(() => refresh).toBeGreaterThan(before);
      expect(writes.slice(count)).toEqual([method]);
    }
    await load();
    await editProject(page);
    await page.getByLabel("Project name").fill("New project name");
    await write("Save changes", "PATCH");
    await expect(page.getByLabel("Project name")).toHaveValue("New project name");
    if (mode === 503) {
      const question = page.waitForEvent("dialog");
      await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
      expect((await question).message()).toContain(leaveWarning);
    }
    if (lost) await expect(page.getByRole("heading", { level: 1 })).toHaveText("New project name");
    await load();
    await page.getByLabel("Client", { exact: true }).selectOption(clientId);
    await write("Save client", "PATCH");
    if (mode === 503) await checkDraftSignOut(page);
    await load();
    await expect(page.getByLabel("Client", { exact: true })).toHaveValue(lost ? clientId : "");
    await page.getByLabel("Hourly rate", { exact: true }).fill("45");
    await write("Save rate", "POST");
    await load();
    await expect(page.getByLabel("Hourly rate", { exact: true })).toHaveValue(
      lost ? "45.0000" : "",
    );
    await budget(page).fill("945");
    await write("Save budget", "PATCH");
    if (lost) {
      await expect(button(page, "Clear budget")).toBeEnabled();
      await expect(budget(page)).toHaveValue("945");
      expect(
        await page.evaluate(() =>
          window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
        ),
      ).toBe(true);
      await budget(page).fill("935");
      await checkDraftSignOut(page);
      await expect(budget(page)).toHaveValue("935");
    }
    await load();
    await expect(budget(page)).toHaveValue(lost ? "945.00" : "");
    if (!lost) {
      expect(
        (
          await page.request.patch(p.project, {
            headers,
            data: { revision: 0, budget: { amount: "945", currency: "EUR" } },
          })
        ).ok(),
      ).toBe(true);
      await load();
    }
    await write("Clear budget", "PATCH");
    await load();
    await expect(budget(page)).toHaveValue(lost ? "" : "945.00");
    const url = "https://github.com/synthetic/survey";
    await page.getByLabel("GitHub URL").fill(url);
    await write("Add link", "POST");
    if (!lost)
      expect(
        (
          await page.request.post(p.project + "/repository-links", {
            headers,
            data: { url, label: "Survey", creationKey: randomUUID() },
          })
        ).ok(),
      ).toBe(true);
    await load();
    await button(page, "Edit link").click();
    await page.getByLabel("Label (optional)").fill("Updated link");
    await write("Save link", "PATCH");
    await load();
    await expect(page.getByRole("link", { name: /Updated link/ })).toHaveCount(lost ? 1 : 0);
    await button(page, "Remove link").click();
    await expect(button(page, "Archive project")).toBeDisabled();
    await write("Confirm remove", "DELETE");
    await expect(alert(page)).toContainText(url);
    await load();
    await expect(button(page, "Remove link")).toHaveCount(lost ? 0 : 1);
    await write("Create terminal token", "POST");
    await expect(secret(page)).toHaveCount(0);
    if (!lost)
      expect(
        (
          await page.request.post(p.project + "/terminal-tokens", {
            headers,
            data: { control: false },
          })
        ).ok(),
      ).toBe(true);
    await load();
    await write("Revoke terminal token", "DELETE");
    await load();
    await expect(button(page, "Revoke terminal token")).toHaveCount(lost ? 0 : 1);
    for (const label of ["Create timer control token", "Create task read token"]) {
      await write(label, "POST");
      await expect(secret(page)).toHaveCount(0);
      await load();
    }
    await expect(button(page, "Revoke terminal token")).toHaveCount(lost ? 2 : 1);
    for (const action of ["Archive project", "Restore project"]) {
      await button(page, action).click();
      await write(action, "PATCH", page.getByRole("dialog").getByRole("button", { name: action }));
      if (action === "Archive project" && !lost) {
        const current = (await (await page.request.get(p.project)).json()).data;
        expect(
          (
            await page.request.patch(p.project, {
              headers,
              data: { revision: current.revision, archive: true },
            })
          ).ok(),
        ).toBe(true);
      }
      await load();
    }
    await expect(button(page, lost ? "Archive project" : "Restore project")).toBeEnabled();
  });
}

test("Two similar repository links have separate questions and one double press removes only the named link", async ({
  page,
}) => {
  const p = await personal(page);
  for (const name of ["atlas", "atIas-docs"]) {
    expect(
      (
        await page.request.post(p.project + "/repository-links", {
          headers,
          data: {
            url: "https://github.com/synthetic/" + name,
            label: "Atlas",
            creationKey: randomUUID(),
          },
        })
      ).ok(),
    ).toBe(true);
  }
  await page.goto(p.settings);
  await projectSettings(page);
  const links = page.getByRole("region", { name: "Repository links" });
  const row = links.getByRole("listitem").filter({ hasText: "-docs" });
  await row.getByRole("button", { name: "Remove link" }).dblclick();
  await expect(links.getByText(/Remove this link/)).toContainText("-docs");
  await button(page, "Confirm remove").dblclick();
  await expect(links.getByRole("status")).toBeFocused();
  await expect(links.getByRole("status")).toContainText("-docs");
  await expect(row).toHaveCount(0);
  await expect(links.getByRole("listitem")).toHaveCount(1);
  await expect(links.getByRole("listitem")).toContainText("/atlas");
});

test("The project tabs open existing filters and keep Projects selected on the project pages", async ({
  page,
}) => {
  const p = await personal(page);
  for (const tab of ["Tasks", "Time", "AI agents", "Finances"]) {
    await page.goto(p.path);
    await expect(
      page.locator('a[aria-current="location"][href="' + p.root + '/projects"]').first(),
    ).toBeVisible();
    await projectTab(page, tab).press("Enter");
    if (tab === "Tasks") {
      await expect(page).toHaveURL("/app/tasks?tab=personal&project=" + p.id);
      await expect(button(page, "New task")).toBeEnabled();
    } else if (tab === "Time") {
      await expect(page.getByRole("link", { name: "Sessions", exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(main(page).locator('select[aria-label="Project"]')).toHaveValue(p.id);
    } else await expect(main(page).locator('select[name="projectId"]')).toHaveValue(p.id);
  }
  await page.goto(p.settings);
  await changeProjectState(page);
  await expect(button(page, "Restore project")).toBeEnabled();
  await page.goto(p.path + "/tasks");
  await expect(page).toHaveURL("/app/tasks?tab=archived&project=" + p.id);
  await page.goto(p.path + "/time-entries");
  await expect(projectTab(page, "Time")).toHaveAttribute("aria-current", "page");
  await expect(main(page)).toContainText("Time entries are read-only");
});

test("Every Settings control uses the new revision after an unrelated change", async ({ page }) => {
  const p = await personal(page);
  const second = await page.context().newPage();
  try {
    const clientId = await client(page, p.api);
    const url = "https://github.com/synthetic/atlas";
    expect(
      (
        await second.request.post(p.project + "/repository-links", {
          headers,
          data: { url, creationKey: randomUUID() },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await second.request.post(p.project + "/terminal-tokens", {
          headers,
          data: { control: false },
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await second.request.patch(p.project, {
          headers,
          data: { revision: 0, budget: { amount: "100", currency: "EUR" } },
        })
      ).ok(),
    ).toBe(true);
    await page.goto(p.settings);
    await projectSettings(page);
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes(p.project) && r.method() !== "GET") writes.push(r.method());
    });
    async function change(label: string, method: string) {
      const current = (await (await second.request.get(p.project)).json()).data;
      const name = "Other tab " + current.revision;
      const response = await second.request.patch(p.project, {
        headers,
        data: { revision: current.revision, name },
      });
      expect(response.status()).toBe(200);
      const count = writes.length;
      await button(page, label).first().press("Enter");
      await expect(main(page).getByRole("heading", { level: 1 })).toHaveText(name);
      await expect(button(page, "Save rate")).toBeEnabled();
      await expect(alert(page)).toHaveCount(0);
      expect(writes.slice(count)).toEqual([method]);
    }
    await page.getByLabel("Client", { exact: true }).selectOption(clientId);
    await change("Save client", "PATCH");
    await page.getByLabel("Hourly rate", { exact: true }).fill("75");
    await change("Save rate", "POST");
    await change("Clear budget", "PATCH");
    await budget(page).fill("212");
    await change("Save budget", "PATCH");
    await change("Create terminal token", "POST");
    await change("Create timer control token", "POST");
    await change("Create task read token", "POST");
    await change("Revoke terminal token", "DELETE");
    await expect(button(page, "Revoke terminal token")).toHaveCount(3);
    await button(page, "Edit link").click();
    await page.getByLabel("Label (optional)").fill("New label");
    await change("Save link", "PATCH");
    await button(page, "Remove link").click();
    await change("Confirm remove", "DELETE");
    await page.getByLabel("GitHub URL").fill(url + "-docs");
    await change("Add link", "POST");
    await expect(page.getByRole("link", { name: url + "-docs" })).toBeVisible();
    await expect(budget(page)).toHaveValue("212.00");
    await expect(page.getByLabel("Hourly rate", { exact: true })).toHaveValue("75.0000");
    await expect(page.getByLabel("Client", { exact: true })).toHaveValue(clientId);
  } finally {
    await second.close();
  }
});

// A role change reloads the document. The next check can run after
// the project guard has confirmed access in the new document.
async function expectAccessConfirmed(tab: Page) {
  await expect(tab.locator("html")).toHaveAttribute("data-guard", "active");
  await expect.poll(() => tab.evaluate(() => !!history.state?.workspaceAccessReloaded)).toBe(false);
}

async function resume(page: Page, visibility = false) {
  await expect(page.locator("html")).toHaveAttribute("data-guard", "active");
  await page.evaluate((visible) => {
    if (visible) document.dispatchEvent(new Event("visibilitychange"));
    else window.dispatchEvent(new Event("focus"));
  }, visibility);
}

test("Project pages recheck the account and role on return and every visible minute during a Team timer", async ({
  page,
  browser,
}) => {
  await personal(page);
  const t = await team(browser);
  const github = await page.context().newPage();
  const reports = await page.context().newPage();
  const tabs = [page, github, reports];
  try {
    const clientId = await client(page, t.api);
    expect(
      (await page.request.patch(t.project, { headers, data: { revision: 0, clientId } })).ok(),
    ).toBe(true);
    await reports.clock.install();
    for (const [index, tab] of tabs.entries()) {
      await tab.goto(t.path + ["", "/github", "/reports"][index]);
      await expect(tab.locator("aside .sidebar-profile button")).toBeEnabled();
      await expect(main(tab)).toContainText("Harbour survey office");
      await expect(projectTab(tab, "Settings")).toBeVisible();
    }
    await button(page, "Start timer").click();
    const billable = page.getByRole("checkbox", { name: "Billable" });
    await billable.check();
    await expect(button(page, "Pause timer")).toBeEnabled();
    await billable.focus();
    const scroll = await page.evaluate(() => scrollY);
    const check = Promise.all([
      page.waitForResponse("**/api/v1/me"),
      page.waitForResponse("**" + t.api),
    ]);
    await resume(page);
    await check;
    await expect(billable).toBeFocused();
    await expect(billable).toBeChecked();
    expect(await page.evaluate(() => scrollY)).toBe(scroll);
    const userId = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
    expect((await github.request.patch(t.api + "/members", { headers, data: t.target })).ok()).toBe(
      true,
    );
    await resume(page);
    await resume(github, true);
    for (const tab of tabs) {
      // The clock is shared. Let both return checks finish before advancing it.
      if (tab === reports) await reports.clock.fastForward(60000);
      await expect(projectTab(tab, "Settings")).toHaveCount(0);
      await expect(projectTab(tab, "Overview")).toBeVisible();
      await expect(tab.locator("aside .sidebar-profile button")).toBeEnabled();
      await expectAccessConfirmed(tab);
      await expect(main(tab)).not.toContainText("Harbour survey office");
      await expect(projectTab(tab, "Finances")).toHaveCount(0);
      for (const name of ["Invoices", "All entries"])
        await expect(main(tab).getByRole("link", { name, exact: true })).toHaveCount(0);
    }
    await expect(button(page, "Pause timer")).toBeEnabled();
    await expect(billable).toHaveCount(0);
    const membershipVersion = (await (await page.request.get(t.api + "/presence")).json()).data
      .membershipVersion;
    expect(
      (
        await t.guest.request.delete(t.api + "/members", {
          headers,
          data: { userId, membershipVersion },
        })
      ).ok(),
    ).toBe(true);
    for (const tab of tabs) {
      await resume(tab);
      await expect(tab.getByRole("heading", { name: "Page not found" })).toBeVisible();
      await expect(main(tab)).not.toContainText("Atlas mobile");
    }
  } finally {
    await github.close();
    await reports.close();
    await t.guest.close();
  }
});

test("An ownership transfer during a budget save returns FORBIDDEN and focuses the Settings refusal", async ({
  page,
  browser,
}) => {
  await personal(page);
  const t = await team(browser);
  try {
    await page.goto(t.settings);
    await projectSettings(page);
    await budget(page).fill("245");
    await page.route("**" + t.project, async (route) => {
      if (route.request().method() === "PATCH") {
        expect(
          (await page.request.patch(t.api + "/members", { headers, data: t.target })).ok(),
        ).toBe(true);
      }
      await route.continue();
    });
    const answer = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().endsWith(t.project),
    );
    await button(page, "Save budget").click();
    const response = await answer;
    expect(response.status()).toBe(403);
    expect((await response.json()).error.code).toBe("FORBIDDEN");
    await expect(alert(page)).toHaveText("You no longer have access to project settings.");
    await expect(alert(page)).toBeFocused();
    await expect(main(page)).not.toContainText("Atlas mobile");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Back to overview" })).toBeFocused();
    expect((await (await t.guest.request.get(t.project)).json()).data.budget).toBeNull();
  } finally {
    await t.guest.close();
  }
});

test("An old rate cursor and project bookmarks take only the Owner to Settings", async ({
  page,
  browser,
}) => {
  const p = await personal(page);
  for (let n = 0; n < 22; n++) {
    const response = await page.request.post(p.project + "/rates", {
      headers,
      data: { revision: n, amount: String(n + 1), currency: "EUR" },
    });
    expect(response.ok()).toBe(true);
  }
  await page.goto(p.settings);
  const url = await page.getByRole("link", { name: "Earlier rates" }).getAttribute("href");
  const search = new URL(url!, BASE_URL).search;
  await page.goto(p.path + search);
  await expect(page).toHaveURL(p.settings + search);
  const history = page.getByRole("list", { name: "Rate history" });
  await expect(history.getByRole("listitem")).toHaveCount(2);
  await expect(history).toContainText("1.0000 EUR");
  const t = await team(browser);
  let overviewReads = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/tasks/search")) overviewReads++;
  });
  try {
    for (const id of [
      "current-hourly-rate",
      "client",
      "project-budget",
      "repository-links",
      "terminal-tokens",
    ]) {
      await page.goto(p.path + "#" + id);
      await expect(page).toHaveURL(p.settings + "#" + id);
      await expect(page.locator("#" + id)).toBeInViewport();
      expect(overviewReads).toBe(0);
      const address = t.path + search + "#" + id;
      await t.guest.goto(address);
      await expect(t.guest).toHaveURL(address);
      await expect(projectTab(t.guest, "Overview")).toHaveAttribute("aria-current", "page");
    }
  } finally {
    await t.guest.close();
  }
});

test("Only edited fields are sent after a late project read and a competing change", async ({
  page,
}) => {
  const p = await personal(page);
  const second = await page.context().newPage();
  try {
    await page.goto(p.settings);
    await projectSettings(page);
    const mark = { color: "blue", icon: "bug" };
    expect(
      (
        await second.request.patch(p.project, {
          headers,
          data: { revision: 0, name: "Ocean", ...mark },
        })
      ).ok(),
    ).toBe(true);
    await editProject(page);
    const dialog = page.getByRole("dialog");
    const name = dialog.getByLabel("Project name");
    await expect(alert(page)).toHaveCount(0);
    await expect(name).toHaveValue("Ocean");
    for (const label of ["Blue", "Bug"])
      await expect(dialog.getByRole("radio", { name: label })).toBeChecked();
    await expect(dialog).not.toContainText("Current project");
    await expect(dialog).not.toContainText(/Saved (name|icon|color)/);
    await name.fill("Ocean survey");
    await expect(dialog).not.toContainText("Saved now:");
    await expect(dialog).not.toContainText(/Saved (icon|color)/);
    const writes: unknown[] = [];
    page.on("request", (r) => {
      if (r.method() === "PATCH" && r.url().endsWith(p.project)) writes.push(r.postDataJSON());
    });
    await button(page, "Save changes").click();
    await expect(dialog).toHaveCount(0);
    expect(writes).toEqual([{ revision: 1, name: "Ocean survey" }]);
    expect((await (await page.request.get(p.project)).json()).data).toMatchObject(mark);
    await editProject(page);
    await dialog.getByRole("radio", { name: "Mint" }).check();
    await dialog.getByRole("radio", { name: "Layers" }).check();
    expect(
      (
        await second.request.patch(p.project, { headers, data: { revision: 2, name: "Atlantic" } })
      ).ok(),
    ).toBe(true);
    await button(page, "Save changes").click();
    await expect(dialog).toHaveCount(0);
    expect(writes[1]).toEqual({ revision: 3, color: "mint", icon: "layers" });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Atlantic");
    await editProject(page);
    await name.fill("Local draft");
    expect(
      (
        await second.request.patch(p.project, {
          headers,
          data: { revision: 4, name: "Atlantic coast", icon: "logo" },
        })
      ).ok(),
    ).toBe(true);
    await resume(page);
    await expect(dialog.getByRole("radio", { name: "Logo" })).toBeChecked();
    await expect(name).toHaveValue("Local draft");
    await expect(dialog).toContainText("Saved now: Atlantic coast");
    await expect(dialog).not.toContainText(/Saved (icon|color)/);
    await name.fill("Atlantic coast");
    await expect(dialog).not.toContainText("Saved now:");
    await button(page, "Cancel").click();
    await expect(button(page, "Archive project")).toBeEnabled();
    await button(page, "Archive project").click();
    await expect(dialog).toBeVisible();
    await expect(dialog).not.toContainText("Current project");
  } finally {
    await second.close();
  }
});

test("Settings checks once a minute when idle and every five seconds with edits or a question", async ({
  page,
}) => {
  const p = await personal(page);
  await page.clock.install();
  await page.goto(p.settings);
  await projectSettings(page);
  let reads = 0;
  page.on("request", (r) => {
    if (r.url().endsWith(p.project)) reads++;
  });
  async function check(action: () => Promise<unknown>) {
    const read = page.waitForResponse("**" + p.project);
    await action();
    await (await read).finished();
    await expect(button(page, "Save budget")).toBeEnabled();
  }
  await page.clock.fastForward(15000);
  await check(() => page.clock.fastForward(46000));
  expect(reads).toBe(1);
  await check(() => resume(page));
  await budget(page).fill("90");
  await check(() => page.clock.fastForward(5100));
  expect(reads).toBe(3);
  const fresh = page.waitForResponse("**" + p.project + "/rates");
  await button(page, "Save budget").click();
  await fresh;
  await expect(main(page)).toContainText("Project budget saved.");
  await expect(button(page, "Edit project")).toBeEnabled();
  const saved = reads;
  await page.clock.fastForward(15000);
  await editProject(page);
  expect(reads).toBe(saved + 1);
  const read = page.waitForResponse("**" + p.project);
  await page.clock.fastForward(5100);
  await read;
  await expect(button(page, "Save changes")).toBeEnabled();
  expect(reads).toBe(saved + 2);
});

test("One Settings change locks the other actions and a removal question blocks the page", async ({
  page,
}) => {
  const p = await personal(page);
  await page.request.post(p.project + "/terminal-tokens", { headers, data: { control: false } });
  await page.request.patch(p.project, {
    headers,
    data: { revision: 0, budget: { amount: "80", currency: "EUR" } },
  });
  await page.goto(p.settings);
  await projectSettings(page);
  const url = page.getByLabel("GitHub URL");
  const rate = page.getByLabel("Hourly rate", { exact: true });
  await url.fill("https://github.com/synthetic/atlas");
  const locked = async () => {
    for (const label of [
      "Save rate",
      "Save budget",
      "Clear budget",
      "Edit project",
      "Archive project",
      "Save client",
      "Create terminal token",
      "Create task read token",
      "Create timer control token",
      "Revoke terminal token",
    ])
      await expect(button(page, label)).toBeDisabled();
  };
  async function hold(label: string, path: string, method: string, work: () => Promise<void>) {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**" + path, async (route) => {
      if (route.request().method() === method) await wait;
      await route.continue();
    });
    const read = page.waitForRequest((r) => r.method() === method && r.url().endsWith(path));
    await button(page, label).click();
    await read;
    try {
      await locked();
      await work();
    } finally {
      release();
    }
    await expect(button(page, "Save rate")).toBeEnabled();
    await page.unroute("**" + path);
  }
  await hold("Add link", p.project + "/repository-links", "POST", async () => {
    await budget(page).fill("92");
  });
  await expect(budget(page)).toHaveValue("92");
  await expect(button(page, "Remove link")).toBeEnabled();
  await hold("Save budget", p.project, "PATCH", async () => {
    for (const label of ["Add link", "Edit link", "Remove link"])
      await expect(button(page, label)).toBeDisabled();
    await rate.fill("19");
    await url.fill("https://github.com/synthetic/draft");
  });
  await expect(rate).toHaveValue("19");
  await expect(url).toHaveValue("https://github.com/synthetic/draft");
  await hold("Create task read token", p.project + "/terminal-tokens", "POST", async () => {
    await expect(button(page, "Add link")).toBeDisabled();
    await budget(page).fill("93");
  });
  await expect(budget(page)).toHaveValue("93");
  await expect(secret(page)).toBeVisible();
  await url.fill("");
  page.once("dialog", (prompt) => prompt.accept());
  await button(page, "Remove link").click();
  const modal = page.getByRole("dialog");
  await expect(modal).toContainText("Remove this link?");
  await expect(button(page, "Clear budget")).toBeDisabled();
  await expect(button(page, "Save rate")).toBeDisabled();
  await expect(button(page, "Cancel")).toBeFocused();
  const profile = page.locator(".sidebar-profile details");
  await profile.locator("summary").focus();
  await expect(button(page, "Cancel")).toBeFocused();
  // The dialog blocks the opener. Expose the original focus target as well.
  await profile.evaluate((element) => element.setAttribute("open", ""));
  await expect(profile.locator('button[title="Sign out"]')).toBeVisible();
  await profile.locator('button[title="Sign out"]').focus();
  await expect(button(page, "Cancel")).toBeFocused();
  await projectTab(page, "Overview").focus();
  await expect(button(page, "Cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(button(page, "Clear budget")).toBeEnabled();
  await expect(rate).toHaveValue("19");
});

test("New task requires both choices for an Admin, a missing project or an archived project", async ({
  page,
  browser,
}) => {
  const p = await personal(page);
  const t = await team(browser);
  const { guest } = t;
  async function check(tab: Page, reason: string, workspaceId: string, id: string) {
    const opener = button(tab, "New task");
    await expect(opener).toBeEnabled();
    await opener.press("Enter");
    const dialog = tab.getByRole("dialog");
    await expect(dialog).toContainText(reason + " Choose another project.");
    const workspace = dialog.getByRole("combobox", { name: "Workspace" });
    const project = dialog.getByRole("combobox", { name: "Project", exact: true });
    await expect(workspace).toHaveValue("");
    await expect(project).toHaveValue("");
    await dialog.getByLabel("Title").fill("Destination check");
    await dialog.getByLabel("Type", { exact: true }).selectOption("FEATURE");
    await expect(button(tab, "Create task")).toBeDisabled();
    await workspace.selectOption(workspaceId);
    await expect(project).toBeEnabled();
    await expect(project).toHaveValue("");
    await expect(button(tab, "Create task")).toBeDisabled();
    await project.selectOption(id);
    await expect(button(tab, "Create task")).toBeEnabled();
    tab.once("dialog", (dialog) => dialog.accept());
    await button(tab, "Cancel").click();
    await expect(opener).toBeFocused();
  }
  try {
    await withTestDatabase((db) =>
      db.query(
        'UPDATE "WorkspaceMember" SET role=\'ADMIN\' WHERE "workspaceId"=$1 AND "userId"=$2',
        [t.workspaceId, t.target.userId],
      ),
    );
    const mine = (await (await guest.request.get("/api/v1/workspaces")).json()).data.find(
      (row: { type: string }) => row.type === "PERSONAL",
    );
    const other = await guest.request.post("/api/v1/workspaces/" + mine.id + "/projects", {
      headers,
      data: { name: "Personal events", creationKey: randomUUID() },
    });
    await guest.goto(t.path);
    await projectTab(guest, "Tasks").click();
    await check(
      guest,
      "You cannot create tasks in Atlas mobile.",
      mine.id,
      (await other.json()).data.id,
    );
    await page.goto("/app/tasks?tab=personal&project=" + randomUUID());
    await check(page, "You cannot create tasks in this project.", p.workspaceId, p.id);
    const another = await page.request.post(p.api + "/projects", {
      headers,
      data: { name: "Island", creationKey: randomUUID() },
    });
    expect(
      (await page.request.patch(p.project, { headers, data: { revision: 0, archive: true } })).ok(),
    ).toBe(true);
    await page.goto(p.path + "/tasks");
    await check(page, "Coastal survey is archived.", p.workspaceId, (await another.json()).data.id);
  } finally {
    await guest.close();
  }
});

test("The first New task load keeps keyboard focus and returns it after Escape and Cancel", async ({
  page,
  browser,
}) => {
  const p = await personal(page);
  const t = await team(browser);
  try {
    for (const [tab, project] of [
      [page, p],
      [t.guest, t],
    ] as const) {
      await tab.goto(project.path);
      await projectTab(tab, "Tasks").click();
      const opener = button(tab, "New task");
      await expect(opener).toBeEnabled();
      let release!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      await tab.route("**/_next/static/chunks/*.js*", async (route) => {
        await wait;
        await route.continue();
      });
      await opener.press("Enter");
      try {
        const loading = button(tab, "Loading…");
        await expect(loading).toBeFocused();
        await expect(loading).toHaveAttribute("aria-disabled", "true");
        await tab.keyboard.press("Enter");
      } finally {
        release();
      }
      const dialog = tab.getByRole("dialog");
      await expect(dialog.getByRole("combobox", { name: "Project", exact: true })).toHaveValue(
        project.id,
      );
      if (tab === page) await tab.keyboard.press("Escape");
      else await button(tab, "Cancel").press("Enter");
      await expect(opener).toBeFocused();
    }
  } finally {
    await t.guest.close();
  }
});

function delayedAnswer() {
  let release!: () => void;
  let received!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    received = resolve;
  });
  async function handle(route: Route) {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    received();
    await waiting;
    await route.fulfill({ response });
  }
  return { ready, release, handle };
}

async function holdAnswer(page: Page, path: string) {
  const answer = delayedAnswer();
  await page.route("**" + path, answer.handle, { times: 1 });
  return answer;
}

for (const [label, method, result] of [
  ["Revoke terminal token", "DELETE", "revoked."],
  ["Save rate", "POST", "Hourly rate saved."],
  ["Save changes", "PATCH", "Project details saved."],
  ["Confirm remove", "DELETE", "Link removed."],
] as const) {
  test("Automatic Settings checks preserve keyboard activation of " + label, async ({ page }) => {
    const p = await personal(page);
    if (label === "Revoke terminal token")
      expect(
        (
          await page.request.post(p.project + "/terminal-tokens", {
            headers,
            data: { control: false },
          })
        ).ok(),
      ).toBe(true);
    if (label === "Confirm remove")
      expect(
        (
          await page.request.post(p.project + "/repository-links", {
            headers,
            data: { url: "https://github.com/synthetic/atlas", creationKey: randomUUID() },
          })
        ).ok(),
      ).toBe(true);
    await page.clock.install();
    await page.goto(p.settings);
    await projectSettings(page);
    if (label === "Save changes") {
      await editProject(page);
      await page.getByLabel("Project name").fill("Harbour");
      await button(page, "Cancel").focus();
    } else if (label === "Confirm remove") {
      await button(page, "Remove link").click();
      await expect(button(page, "Cancel")).toBeFocused();
    } else if (label === "Save rate") {
      await page.getByLabel("Hourly rate", { exact: true }).fill("40");
      await page.getByLabel("Currency", { exact: true }).focus();
    } else {
      await budget(page).fill("90");
      await button(page, "Create task read token").focus();
    }
    await page.keyboard.press("Tab");
    const control = button(page, label);
    await expect(control).toBeFocused();
    const calls: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes(p.project)) calls.push(r.method());
    });
    const slow = delayedAnswer();
    const action = delayedAnswer();
    let reads = 0;
    await page.route("**" + p.project, (route) => {
      if (route.request().method() === "GET") {
        reads++;
        if (reads === 1) return route.fulfill({ status: 503 });
        if (reads === 2) return slow.handle(route);
        if (reads === 3) return action.handle(route);
      }
      return route.continue();
    });
    const failure = page.waitForResponse("**" + p.project);
    await page.clock.fastForward(5100);
    expect((await failure).status()).toBe(503);
    await page.clock.fastForward(5100);
    await slow.ready;
    try {
      await page.clock.fastForward(5100);
      await expect(control).toBeEnabled();
      await expect(control).toBeFocused();
      await expect(alert(page)).toHaveCount(0);
      expect(calls).toEqual(["GET", "GET"]);
      const canceled = page.waitForEvent("requestfailed", (r) => r.url().endsWith(p.project));
      await page.keyboard.press("Enter");
      await action.ready;
      slow.release();
      try {
        await canceled;
        await resume(page);
        await page.clock.fastForward(5100);
        expect(calls).toEqual(["GET", "GET", "GET"]);
      } finally {
        action.release();
      }
      await expect(main(page)).toContainText(result);
      expect(calls.slice(0, 4)).toEqual(["GET", "GET", "GET", method]);
      expect(calls.filter((m) => m !== "GET")).toEqual([method]);
    } finally {
      slow.release();
    }
  });
}

test("An automatic edit conflict announces the saved values without interrupting typing or moving focus", async ({
  page,
}) => {
  const p = await personal(page);
  await page.goto(p.settings);
  await editProject(page);
  const name = page.getByLabel("Project name");
  await name.fill("Local");
  expect(
    (
      await page.request.patch(p.project, {
        headers,
        data: { revision: 0, name: "Atlantic", color: "blue" },
      })
    ).ok(),
  ).toBe(true);
  const check = await holdAnswer(page, p.project);
  const refresh = await holdAnswer(page, p.project + "/rates");
  let reads = 0;
  page.on("request", (r) => {
    if (r.url().endsWith(p.project)) reads++;
  });
  await resume(page);
  await check.ready;
  await page.keyboard.type(" survey");
  check.release();
  await refresh.ready;
  try {
    await expect(alert(page)).toHaveCount(0);
    await expect(name).toBeFocused();
    await page.keyboard.type(" work");
    await expect(name).toHaveValue("Local survey work");
    expect(reads).toBe(1);
  } finally {
    refresh.release();
  }
  await expect(
    page.getByRole("dialog").locator("[aria-live=polite]").filter({ hasText: "Saved now:" }),
  ).toHaveText("Saved now: Atlantic");
  await expect(page.getByRole("radio", { name: "Blue" })).toBeChecked();
  await expect(page.getByRole("heading", { name: "Atlantic" })).toBeVisible();
  await expect(name).toBeFocused();
  await button(page, "Save changes").focus();
  expect(
    (
      await page.request.patch(p.project, {
        headers,
        data: { revision: 1, name: "Pacific" },
      })
    ).ok(),
  ).toBe(true);
  await resume(page);
  await expect(page.getByRole("dialog")).toContainText("Saved now: Pacific");
  await expect(page.getByRole("heading", { name: "Pacific" })).toBeVisible();
  await expect(button(page, "Save changes")).toBeFocused();
  await expect(name).toHaveValue("Local survey work");
  await expect(alert(page)).toHaveCount(1);
});

for (const running of [false, true]) {
  test(
    "A second return supersedes an old access answer after transfer " +
      (running ? "during a timer" : "before a timer"),
    async ({ page, browser }) => {
      await personal(page);
      const t = await team(browser);
      const settings = await page.context().newPage();
      try {
        const clientId = await client(page, t.api);
        expect(
          (await page.request.patch(t.project, { headers, data: { revision: 0, clientId } })).ok(),
        ).toBe(true);
        await page.goto(t.path);
        await expect(page.locator("aside .sidebar-profile button")).toBeEnabled();
        await expect(main(page)).toContainText("Harbour survey office");
        if (running) await button(page, "Start timer").click();
        const timer = button(page, running ? "Pause timer" : "Start timer");
        await expect(timer).toBeEnabled();
        await settings.goto(t.settings);
        await projectSettings(settings);
        await budget(settings).fill("77");
        const overviewRead = await holdAnswer(page, t.api);
        const settingsRead = await holdAnswer(settings, t.project);
        await resume(page, running);
        await resume(settings, !running);
        await Promise.all([overviewRead.ready, settingsRead.ready]);
        try {
          expect(
            (await page.request.patch(t.api + "/members", { headers, data: t.target })).ok(),
          ).toBe(true);
          await expect(timer).toBeEnabled();
          await resume(page, !running);
          await resume(settings, running);
          await expect(alert(settings)).toContainText("no longer have access");
          await expect(projectTab(page, "Settings")).toHaveCount(0);
          await expect(page.locator("aside .sidebar-profile button")).toBeEnabled();
        } finally {
          overviewRead.release();
          settingsRead.release();
        }
        await expect(timer).toBeEnabled();
        if (!running) await timer.click();
        await expect(button(page, "Pause timer")).toBeEnabled();
        await expect(page.getByRole("checkbox", { name: "Billable" })).toHaveCount(0);
        await expect(main(page)).not.toContainText("Harbour survey office");
        await expect(projectTab(page, "Settings")).toHaveCount(0);
        await expect(budget(settings)).toHaveCount(0);
      } finally {
        await settings.close();
        await t.guest.close();
      }
    },
  );
}

test("A verified Member account switch allows a later transfer on every guarded page", async ({
  page,
  browser,
}) => {
  await personal(page);
  const context = await browser.newContext({ baseURL: BASE_URL });
  await observeGuard(context);
  const tabs = [await context.newPage(), await context.newPage(), await context.newPage()];
  await signUp(tabs[0]!, member);
  const { workspaceId, id } = await seedTaskPages("teamPageMember");
  const t = paths(workspaceId, id);
  try {
    for (const [i, tab] of tabs.entries()) {
      await tab.addInitScript(() => {
        Reflect.deleteProperty(window, "BroadcastChannel");
      });
      await tab.goto(t.path + ["", "/github", "/reports"][i]);
      await expect(tab.locator("aside .sidebar-profile button")).toBeEnabled();
      await expect(projectTab(tab, "Settings")).toHaveCount(0);
    }
    const second = await context.newPage();
    await second.goto("/app");
    await (await menuItem(second, "Sign out")).click();
    await expect(second).toHaveURL("/sign-in");
    await signUp(second, other);
    const userId = (await (await second.request.get("/api/v1/me")).json()).data.user.id;
    await withTestDatabase((db) =>
      db.query(
        'INSERT INTO "WorkspaceMember" ("workspaceId","userId",role,"updatedAt") VALUES ($1,$2,\'MEMBER\',now())',
        [t.workspaceId, userId],
      ),
    );
    const membershipVersion = (await (await second.request.get(t.api + "/presence")).json()).data
      .membershipVersion;
    for (const tab of tabs) {
      let reads = 0;
      tab.on("request", (r) => {
        if (r.url().endsWith(t.api)) reads++;
      });
      await resume(tab);
      await expect(tab.locator("aside")).toContainText(other.name);
      await expect.poll(() => reads).toBe(2);
      await expectAccessConfirmed(tab);
    }
    expect(
      (
        await page.request.patch(t.api + "/members", {
          headers,
          data: { userId, membershipVersion },
        })
      ).ok(),
    ).toBe(true);
    for (const tab of tabs) {
      await resume(tab, true);
      await expect(projectTab(tab, "Settings")).toBeVisible();
      await expect(button(tab, "Retry")).toHaveCount(0);
    }
  } finally {
    await context.close();
  }
});

test("Repeated access denial stops at Retry after a single reload", async ({ page }) => {
  const p = await personal(page);
  await page.goto(p.path);
  await expect(page.locator("aside .sidebar-profile button")).toBeEnabled();
  // Install the denial only after the initial project read has completed.
  await expect(page.getByText("Current hourly rate", { exact: true })).toBeVisible();
  let loads = 0;
  let checks = 0;
  page.on("request", (r) => {
    if (r.isNavigationRequest()) loads++;
  });
  await page.route("**" + p.api, (route) => {
    checks++;
    return route.fulfill({ status: 403, json: { error: { code: "FORBIDDEN" } } });
  });
  await resume(page);
  await expect(button(page, "Retry")).toBeVisible();
  expect(loads).toBe(1);
  expect(checks).toBe(2);
  await expect(main(page)).not.toContainText("Coastal survey");
});

for (const fault of ["failed", "unreachable", "slow"] as const) {
  test(
    "Confirmed Settings writes survive " + fault + " reads without a page request",
    async ({ page }) => {
      const p = await personal(page);
      const id = await client(page, p.api);
      await page.goto(p.settings);
      await projectSettings(page);
      const pageRequests: string[] = [];
      const writes: string[] = [];
      page.on("request", (r) => {
        if (r.headers().rsc === "1" || r.isNavigationRequest())
          pageRequests.push(new URL(r.url()).pathname);
        if (r.url().includes(p.project) && r.method() !== "GET") writes.push(r.method());
      });
      const again = button(page, "Try again");
      const warning = page
        .getByText("Could not load the current values.", { exact: false })
        .filter({ has: again });
      const rate = page.getByLabel("Hourly rate", { exact: true });
      const heading = page.getByRole("heading", { level: 1 });
      const url = "https://github.com/synthetic/navigation";
      await budget(page).fill("245");
      let previous: ReturnType<typeof delayedAnswer> | undefined;
      let hold: ReturnType<typeof delayedAnswer> | undefined;
      await page.route("**" + p.project + "/terminal-tokens", async (route) => {
        if (route.request().method() !== "GET" || !hold) return route.continue();
        const current = hold;
        hold = undefined;
        if (fault === "slow") return current.handle(route);
        if (fault === "unreachable") return route.abort("internetdisconnected");
        return route.fulfill({ status: 503 });
      });
      async function change(
        label: string,
        result: ReturnType<typeof button>,
        check: () => Promise<void>,
      ) {
        const delayed = delayedAnswer();
        const count = writes.length;
        hold = delayed;
        try {
          await button(page, label).click();
          previous?.release();
          if (fault === "slow") await delayed.ready;
          else await expect(warning).toBeVisible();
          await expect(result, label).toBeFocused();
          await expect(button(page, "Save rate")).toBeEnabled();
          await expect(button(page, "Create terminal token")).toBeEnabled();
          await check();
          if (label !== "Create terminal token") await expect(secret(page)).toBeVisible();
          if (fault !== "slow") {
            await again.click();
            await expect(warning).toHaveCount(0);
            await check();
          }
          expect(writes.slice(count)).toHaveLength(1);
          expect(pageRequests).toEqual([]);
        } finally {
          previous = delayed;
        }
      }
      await change("Create terminal token", secret(page), async () => {
        await expect(button(page, "Revoke terminal token")).toHaveCount(1);
        await expect(budget(page)).toHaveValue("245");
      });
      const token = await secret(page).inputValue();
      await page.getByLabel("GitHub URL").fill(url);
      await change("Add link", page.getByText("Link added. " + url, { exact: true }), async () => {
        await expect(page.getByRole("link", { name: url })).toBeVisible();
        await expect(budget(page)).toHaveValue("245");
      });
      await editProject(page);
      await page.getByLabel("Project name").fill("Tide tables");
      await page.getByRole("radio", { name: "Mint" }).check();
      await change("Save changes", page.getByText("Project details saved."), async () => {
        await expect(heading).toHaveText("Tide tables");
        await expect(budget(page)).toHaveValue("245");
      });
      await page.getByLabel("Client", { exact: true }).selectOption(id);
      await change("Save client", page.getByText("Client saved."), async () => {
        await expect(main(page).locator("header:not(.page-head)")).toContainText(
          "Harbour survey office",
        );
        await expect(budget(page)).toHaveValue("245");
      });
      await rate.fill("52");
      await change("Save rate", page.getByText("Hourly rate saved."), async () => {
        await expect(rate).toHaveValue("52.0000");
        await expect(page.getByRole("list", { name: "Rate history" })).toContainText("52.0000 EUR");
        await expect(budget(page)).toHaveValue("245");
      });
      await rate.fill("73");
      for (const clear of [false, true]) {
        await change(
          clear ? "Clear budget" : "Save budget",
          page.getByText("Project budget saved."),
          async () => {
            await expect(budget(page)).toHaveValue(clear ? "" : "245.00");
            await expect(rate).toHaveValue("73");
          },
        );
      }
      await expect(secret(page)).toHaveValue(token);
      await editProject(page);
      previous?.release();
      await button(page, "Cancel").click();
      for (const visible of [false, true]) {
        const read = page.waitForResponse("**" + p.project);
        await resume(page, visible);
        await (await read).finished();
      }
      expect(pageRequests).toEqual([]);
      await expect(rate).toHaveValue("73");
      await expect(secret(page)).toHaveValue(token);
    },
  );
}

test("A budget change is visible behind Edit project after a separate name change", async ({
  page,
}) => {
  const p = await personal(page);
  const second = await page.context().newPage();
  try {
    await page.goto(p.settings);
    await projectSettings(page);
    await budget(page).fill("250");
    await editProject(page);
    await page.getByLabel("Project name").fill("East");
    await second.goto(p.settings);
    await editProject(second);
    await second.getByLabel("Project name").fill("North");
    await button(second, "Save changes").click();
    await expect(second.getByText("Project details saved.")).toBeFocused();
    await resume(page);
    await expect(page.getByRole("dialog")).toContainText("Saved now: North");
    await budget(second).fill("900");
    await button(second, "Save budget").click();
    await expect(budget(second)).toHaveValue("900.00");
    await resume(page, true);
    const line = page.locator("[aria-live=polite]").filter({ hasText: "Saved now: 900.00 EUR" });
    await expect(line).toHaveCount(1);
    page.once("dialog", (d) => d.accept());
    await button(page, "Cancel").click();
    await expect(line).toBeVisible();
    await expect(budget(page)).toHaveValue("250");
    await button(page, "Save budget").click();
    await expect(budget(page)).toHaveValue("250.00");
  } finally {
    await second.close();
  }
});

test("An archive or restore replaces drafts and dialogs once and announces the new state", async ({
  page,
}) => {
  const p = await personal(page);
  const prompts: string[] = [];
  page.on("dialog", async (d) => {
    prompts.push(d.type());
    await d.accept();
  });
  await page.goto(p.settings);
  for (const external of [false, true]) {
    for (const archive of [true, false]) {
      await projectSettings(page);
      if (archive) await budget(page).fill("93");
      if (external) {
        if (archive) {
          await editProject(page);
          await page.getByLabel("Project name").fill("Local");
        } else {
          await button(page, "Restore project").click();
          await expect(
            page.getByRole("dialog").getByRole("button", { name: "Restore project" }),
          ).toBeEnabled();
        }
        const { revision } = (await (await page.request.get(p.project)).json()).data;
        expect(
          (await page.request.patch(p.project, { headers, data: { archive, revision } })).ok(),
        ).toBe(true);
        await resume(page);
      } else await changeProjectState(page, !archive);
      const notice = page.getByText(
        (external ? "The project was " : "Project ") + (archive ? "archived." : "restored."),
        { exact: true },
      );
      await expect(notice).toBeFocused();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await page.reload();
      await projectSettings(page);
      await expect(notice).toHaveCount(0);
      if (!archive) await expect(budget(page)).toHaveValue("");
    }
  }
  expect(prompts).toEqual([]);
});

for (const field of ["name", "icon", "color", "rate", "budget", "client"] as const) {
  test("Only a visible saved value can be replaced by a " + field + " draft", async ({ page }) => {
    const p = await personal(page);
    const detail = field === "name" || field === "icon" || field === "color";
    const mark = field === "color" || field === "icon";
    const values = {
      name: ["North", "South", "East", "West"],
      color: ["blue", "mint", "orange", "pink"],
      icon: ["bug", "layers", "logo", "sun"],
      budget: ["100", "200", "300", "400"],
      rate: ["10", "20", "30", "40"],
      client: [] as string[],
    }[field];
    if (field === "client") {
      for (const name of ["North", "South", "East", "West"]) {
        const response = await page.request.post(p.api + "/clients", { headers, data: { name } });
        expect(response.ok()).toBe(true);
        values.push((await response.json()).data.id);
      }
    }
    const path = p.project + (field === "rate" ? "/rates" : "");
    const method = field === "rate" ? "POST" : "PATCH";
    async function other(index: number) {
      const { revision } = (await (await page.request.get(p.project)).json()).data;
      const value = values[index]!;
      const money = { amount: value, currency: "EUR" };
      const body =
        field === "rate"
          ? money
          : field === "budget"
            ? { budget: money }
            : field === "client"
              ? { clientId: value }
              : { [field]: value };
      const r = await page.request.fetch(path, { method, headers, data: { revision, ...body } });
      expect(r.status()).toBe(200);
    }
    const display = (i: number) =>
      field === "client"
        ? ["North", "South", "East", "West"][i]!
        : field === "rate"
          ? values[i] + ".0000 EUR"
          : field === "budget"
            ? values[i] + ".00 EUR"
            : mark
              ? values[i]![0]!.toUpperCase() + values[i]!.slice(1)
              : values[i]!;
    const input =
      field === "client"
        ? page.getByLabel("Client", { exact: true })
        : field === "budget"
          ? budget(page)
          : page.getByLabel(field === "name" ? "Project name" : "Hourly rate", { exact: true });
    const radio = (i: number) => page.getByRole("radio", { name: display(i), exact: true });
    const line = page.locator("[aria-live=polite] > p").filter({ hasText: "Saved now:" });
    const save = button(page, detail ? "Save changes" : "Save " + field);
    await page.goto(p.settings);
    if (detail) await editProject(page);
    else await projectSettings(page);
    await other(0);
    await resume(page);
    if (mark) await expect(radio(0)).toBeChecked();
    else
      await expect(input).toHaveValue(
        field === "rate" || field === "budget" ? display(0).split(" ")[0]! : values[0]!,
      );
    if (mark) await radio(3).check();
    else if (field === "client") await input.selectOption(values[3]!);
    else await input.fill(values[3]!);
    await expect(line).toHaveCount(0);
    for (const i of [1, 2, 0]) {
      await other(i);
      await resume(page);
      if (i) await expect(line).toContainText("Saved now: " + display(i));
      else await expect(line).toHaveCount(0);
      if (mark) await expect(radio(3)).toBeChecked();
      else await expect(input).toHaveValue(values[3]!);
    }
    const writes: number[] = [];
    await page.route("**" + path, async (route) => {
      if (route.request().method() === method) {
        writes.push(route.request().postDataJSON().revision);
        if (writes.length === 1) await other(2);
      }
      await route.continue();
    });
    await other(1);
    await save.click();
    await expect(line).toContainText("Saved now: " + display(1));
    await expect(line).toBeFocused();
    expect(writes).toEqual([]);
    await save.click();
    await expect(line).toContainText("Saved now: " + display(2));
    await expect(line).toBeFocused();
    expect(writes).toEqual([5]);
    if (mark) await expect(radio(3)).toBeChecked();
    else await expect(input).toHaveValue(values[3]!);
    const unrelated =
      field === "name" ? { budget: { amount: "550", currency: "EUR" } } : { name: "Dunes" };
    const changed = await page.request.patch(p.project, {
      headers,
      data: { revision: 6, ...unrelated },
    });
    expect(changed.ok()).toBe(true);
    await save.click();
    await expect(main(page).getByRole("status").filter({ hasText: "saved." })).toBeFocused();
    expect(writes).toEqual([5, 7]);
    await expect(line).toHaveCount(0);
    const data = (await (await page.request.get(path)).json()).data;
    const stored =
      field === "rate"
        ? data[0].amount
        : field === "budget"
          ? data.budget.amount
          : field === "client"
            ? data.clientId
            : data[field];
    expect(stored).toEqual(
      field === "rate" || field === "budget" ? display(3).split(" ")[0] : values[3],
    );
  });
}

test("Settings replaces all values together and recovers a failed read without a write", async ({
  page,
}) => {
  const p = await personal(page);
  await page.goto(p.settings);
  await projectSettings(page);
  const old = await (await page.request.get(p.project)).json();
  const heading = main(page).getByRole("heading", { level: 1 });
  const result = page.getByText("Project budget saved.");
  const retry = button(page, "Try again");
  const rates = "**" + p.project + "/rates";
  const project = "**" + p.project;
  let writes = 0;
  page.on("request", (r) => {
    if (r.method() === "PATCH") writes++;
  });
  await page.route(rates, (r) => r.fulfill({ status: 503 }), { times: 1 });
  await budget(page).fill("124");
  await button(page, "Save budget").click();
  await expect(retry).toBeVisible();
  await expect(result).toBeFocused();
  await page.route(project, (r) => r.fulfill({ json: old }), { times: 1 });
  await button(page, "Edit project").click();
  await expect(page.getByRole("dialog")).toContainText("Could not check the project.");
  await expect(budget(page)).toHaveValue("124.00");
  await button(page, "Cancel").click();
  await resume(page);
  await expect(retry).toHaveCount(0);
  await expect(budget(page)).toHaveValue("124.00");
  await budget(page).fill("525");
  const rename = await page.request.patch(p.project, {
    headers,
    data: { revision: 1, name: "West" },
  });
  expect(rename.ok()).toBe(true);
  const change = await page.request.patch(p.project, {
    headers,
    data: { revision: 2, budget: { amount: "235", currency: "EUR" } },
  });
  expect(change.ok()).toBe(true);
  await page.route(rates, (r) => r.abort(), { times: 1 });
  const aborted = page.waitForEvent("requestfailed", (r) => r.url().endsWith(p.project + "/rates"));
  await resume(page);
  await aborted;
  await expect(heading).toHaveText("Coastal survey");
  await expect(page.getByText("124.00 EUR", { exact: true })).toBeVisible();
  await expect(page.getByText(/Saved now:/)).toHaveCount(0);
  await resume(page, true);
  await expect(heading).toHaveText("West");
  await expect(page.getByText("Saved now: 235.00 EUR")).toBeVisible();
  await expect(budget(page)).toHaveValue("525");
  await expect(budget(page)).toBeFocused();
  expect(writes).toBe(1);
});

test("An unrelated change during the budget write uses the new revision without another press", async ({
  page,
}) => {
  const p = await personal(page);
  await page.goto(p.settings);
  await projectSettings(page);
  await budget(page).fill("880");
  const revisions: number[] = [];
  await page.route("**" + p.project, async (route) => {
    if (route.request().method() === "PATCH") {
      revisions.push(route.request().postDataJSON().revision);
      if (revisions.length === 1)
        expect(
          (
            await page.request.patch(p.project, { headers, data: { revision: 0, name: "Estuary" } })
          ).ok(),
        ).toBe(true);
    }
    await route.continue();
  });
  await button(page, "Save budget").click();
  await expect(page.getByText("Project budget saved.")).toBeFocused();
  await expect(main(page).getByRole("heading", { level: 1 })).toHaveText("Estuary");
  await expect(budget(page)).toHaveValue("880.00");
  expect(revisions).toEqual([0, 1]);
});

for (const switchAccount of [false, true]) {
  test(
    "A return during the token read clears the secret after " +
      (switchAccount ? "an account switch" : "sign-out"),
    async ({ page }) => {
      const p = await personal(page);
      const second = await page.context().newPage();
      await second.goto("/app");
      await page.goto(p.settings);
      await projectSettings(page);
      const rates = await holdAnswer(page, p.project + "/rates");
      try {
        await button(
          page,
          switchAccount ? "Create task read token" : "Create terminal token",
        ).click();
        await rates.ready;
        await expect(secret(page)).toBeFocused();
        expect((await second.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(
          true,
        );
        await second.goto("/sign-in");
        await expect(second).toHaveURL("/sign-in");
        await expect(secret(page)).toBeVisible();
        if (switchAccount) {
          await signUp(second, other);
          await expect(main(page)).toContainText("Page not found");
        } else {
          await resume(page);
          await expect(page).toHaveURL("/sign-in");
        }
      } finally {
        rates.release();
        await second.close();
      }
      await expect(secret(page)).toHaveCount(0);
      await expect(budget(page)).toHaveCount(0);
    },
  );
}

for (const remove of [false, true]) {
  test(
    "A return during the budget read clears Team data after " + (remove ? "removal" : "transfer"),
    async ({ page, browser }) => {
      await personal(page);
      const t = await team(browser);
      const userId = (await (await page.request.get("/api/v1/me")).json()).data.user.id;
      await page.goto(t.settings);
      await projectSettings(page);
      const rates = await holdAnswer(page, t.project + "/rates");
      try {
        await budget(page).fill("427");
        await button(page, "Save budget").click();
        await rates.ready;
        await expect(budget(page)).toHaveValue("427.00");
        expect(
          (await page.request.patch(t.api + "/members", { headers, data: t.target })).ok(),
        ).toBe(true);
        if (remove) {
          const { membershipVersion } = (await (await page.request.get(t.api + "/presence")).json())
            .data;
          expect(
            (
              await t.guest.request.delete(t.api + "/members", {
                headers,
                data: { userId, membershipVersion },
              })
            ).ok(),
          ).toBe(true);
        }
        await resume(page, remove);
        await expect(alert(page)).toBeFocused();
        await expect(alert(page)).toContainText("no longer have access");
      } finally {
        rates.release();
        await t.guest.close();
      }
      await expect(budget(page)).toHaveCount(0);
      await expect(main(page)).not.toContainText("427.00 EUR");
    },
  );
}

test("A return restarts an incomplete read and a timer leaves it alone", async ({ page }) => {
  const p = await personal(page);
  await page.clock.install();
  await page.goto(p.settings);
  await projectSettings(page);
  const rates = await holdAnswer(page, p.project + "/rates");
  try {
    await page.getByLabel("Hourly rate", { exact: true }).fill("45");
    await budget(page).fill("427");
    await button(page, "Save budget").click();
    await rates.ready;
    const calls: string[] = [];
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (["/api/v1/me", p.project, p.project + "/rates"].includes(path)) calls.push(path);
    });
    await page.clock.fastForward(5100);
    await expect(button(page, "Save budget")).toBeEnabled();
    expect(calls).toEqual([]);
    await resume(page, true);
    await expect.poll(() => calls).toEqual(["/api/v1/me", p.project, p.project + "/rates"]);
  } finally {
    rates.release();
  }
  await expect(page.getByText("Project budget saved.")).toBeFocused();
});

test("Returns during an action check the account and defer the project read until completion or cancellation", async ({
  page,
}) => {
  const p = await personal(page);
  await page.goto(p.settings);
  await projectSettings(page);
  for (const action of ["cancel", "open", "write"]) {
    const reading = action !== "write";
    const delay = delayedAnswer();
    await page.route(
      "**" + p.project,
      async (route) => {
        if (route.request().method() === (reading ? "GET" : "PATCH")) return delay.handle(route);
        await route.fallback();
      },
      { times: reading ? 1 : 2 },
    );
    if (reading) await button(page, "Edit project").click();
    else {
      await budget(page).fill("320");
      await button(page, "Save budget").click();
    }
    await delay.ready;
    const checks: string[] = [];
    const count = (r: { url(): string }) => {
      if (r.url().endsWith("/api/v1/me")) checks.push("account");
      if (r.url().endsWith(p.project)) checks.push("project");
    };
    page.on("request", count);
    try {
      await page.evaluate(() => {
        window.dispatchEvent(new Event("focus"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      if (reading) await expect(button(page, "Save changes")).toBeDisabled();
      else await expect(button(page, "Save budget")).toBeDisabled();
      await expect.poll(() => checks).toEqual(["account"]);
      if (action === "cancel") await page.keyboard.press("Escape");
      else delay.release();
      await expect.poll(() => checks).toEqual(["account", "project"]);
      if (action === "open") {
        await expect(button(page, "Save changes")).toBeEnabled();
        await button(page, "Cancel").click();
      }
      if (!reading) await expect(page.getByText("Project budget saved.")).toBeFocused();
      await expect(button(page, "Edit project")).toBeEnabled();
      expect(checks).toEqual(["account", "project"]);
    } finally {
      delay.release();
      page.off("request", count);
    }
  }
});

test("A matching name leaves only the changed icon or a focused no-change result", async ({
  page,
}) => {
  const p = await personal(page);
  await page.goto(p.settings);
  const patches: unknown[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().endsWith(p.project)) patches.push(r.postDataJSON());
  });
  const dialog = page.getByRole("dialog");
  const name = dialog.getByLabel("Project name");
  const save = button(page, "Save changes");
  await editProject(page);
  await name.fill("Canyon");
  await dialog.getByRole("radio", { name: "Bug" }).check();
  expect(
    (await page.request.patch(p.project, { headers, data: { revision: 0, name: "Canyon" } })).ok(),
  ).toBe(true);
  await save.press("Enter");
  await expect(page.getByText("Project details saved.")).toBeFocused();
  await expect(dialog).toHaveCount(0);
  expect(patches).toEqual([{ revision: 1, icon: "bug" }]);

  await editProject(page);
  await name.fill("Ridge");
  expect(
    (await page.request.patch(p.project, { headers, data: { revision: 2, name: "Ridge" } })).ok(),
  ).toBe(true);
  await save.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Project details. No changes to save.")).toBeFocused();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Ridge");
  expect(patches).toHaveLength(1);
});

test("Setting one mark back sends only the other mark", async ({ page }) => {
  const p = await personal(page);
  await page.goto(p.settings);
  await editProject(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Bug" }).check();
  await dialog.getByRole("radio", { name: "Mint" }).check();
  await dialog.getByRole("group", { name: "Icon" }).getByRole("radio", { name: "Default" }).check();
  const patches: unknown[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url().endsWith(p.project)) patches.push(r.postDataJSON());
  });
  await button(page, "Save changes").click();
  await expect(page.getByText("Project details saved.")).toBeFocused();
  expect(patches).toEqual([{ revision: 0, color: "mint" }]);
});

test("Spaces around the saved name keep the typed text but do not replace a later name", async ({
  page,
}) => {
  const p = await personal(page, "Quartz");
  await page.goto(p.settings);
  await editProject(page);
  const name = page.getByLabel("Project name");
  await name.fill(" Quartz ");
  await expect(name).toHaveValue(" Quartz ");
  expect(
    (await page.request.patch(p.project, { headers, data: { revision: 0, name: "Granite" } })).ok(),
  ).toBe(true);
  await resume(page);
  await expect(name).toHaveValue("Granite");
  await expect(page.getByText(/Saved now:/)).toHaveCount(0);
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH") writes.push(r.url());
  });
  await button(page, "Save changes").click();
  await expect(page.getByText("Project details. No changes to save.")).toBeFocused();
  expect(writes).toEqual([]);
});

for (const part of ["budget", "rate"] as const) {
  test(
    "Equivalent " + part + " amounts keep typed text without conflicts, writes or leave warnings",
    async ({ page }) => {
      const p = await personal(page);
      const rate = part === "rate";
      const path = p.project + (rate ? "/rates" : "");
      const amount = { amount: "250.00", currency: "EUR" };
      const input = rate ? page.getByLabel("Hourly rate", { exact: true }) : budget(page);
      const writes: string[] = [];
      const warnings: string[] = [];
      page.on("dialog", async (d) => {
        warnings.push(d.type());
        await d.accept();
      });
      await page.goto(p.settings);
      await projectSettings(page);
      page.on("request", (r) => {
        if (r.method() !== "GET" && r.url().endsWith(path)) writes.push(r.method());
      });
      await input.fill("250");
      expect(
        (
          await page.request.fetch(path, {
            headers,
            method: rate ? "POST" : "PATCH",
            data: { revision: 0, ...(rate ? amount : { budget: amount }) },
          })
        ).ok(),
      ).toBe(true);
      if (rate) {
        await resume(page);
        await expect(page.getByRole("list", { name: "Rate history" })).toContainText(
          "250.0000 EUR",
        );
        await expect(page.getByText(/Saved now:/)).toHaveCount(0);
        await expect(input).toHaveValue("250");
      }
      await button(page, "Save " + part).press("Enter");
      await expect(
        page.getByText((rate ? "Hourly rate" : "Project budget") + ". No changes to save."),
      ).toBeFocused();
      expect(writes).toEqual([]);
      for (const text of ["250", "250.0000"]) {
        await input.fill(text);
        await expect(input).toHaveValue(text);
        await page.reload();
        await projectSettings(page);
        expect(warnings).toEqual([]);
        await expect(input).toHaveValue(rate ? "250.0000" : "250.00");
      }
    },
  );
}

test("A save still gives a focused result when the saved name returns to its starting value", async ({
  page,
}) => {
  const p = await personal(page, "Quartz");
  await page.goto(p.settings);
  await editProject(page);
  const name = page.getByLabel("Project name");
  await name.fill("Ridge");
  expect(
    (await page.request.patch(p.project, { headers, data: { revision: 0, name: "Canyon" } })).ok(),
  ).toBe(true);
  await resume(page);
  const line = page.getByText("Saved now: Canyon");
  await expect(line).toBeVisible();
  await name.fill("Quartz");
  await expect(name).toHaveValue("Quartz");
  await expect(line).toBeVisible();
  await name.fill("Ridge");
  expect(
    (await page.request.patch(p.project, { headers, data: { revision: 1, name: "Quartz" } })).ok(),
  ).toBe(true);
  await button(page, "Save changes").click();
  await expect(line).toHaveCount(0);
  await expect(page.getByText("The project changed.", { exact: false })).toBeFocused();
  await expect(name).toHaveValue("Ridge");
  await button(page, "Save changes").click();
  await expect(page.getByText("Project details saved.")).toBeFocused();
});

test("A return during archive or restore keeps the confirmed status until the document loads", async ({
  page,
}) => {
  const p = await personal(page);
  await page.goto(p.settings);
  for (const restore of [false, true]) {
    await projectSettings(page);
    const write = delayedAnswer();
    await page.route("**" + p.project, (route) =>
      route.request().method() === "PATCH" ? write.handle(route) : route.continue(),
    );
    const document = delayedAnswer();
    await page.route("**" + p.settings, document.handle);
    await changeProjectState(page, restore);
    await write.ready;
    await resume(page);
    const read = page.waitForResponse(
      (r) => r.url().endsWith(p.project) && r.request().method() === "GET",
    );
    write.release();
    await document.ready;
    await (await read).finished();
    // Keep the new document pending while the old page processes the response.
    await new Promise((resolve) => setTimeout(resolve, 300));
    document.release();
    const status = main(page)
      .getByRole("status")
      .filter({ hasText: restore ? "Project restored." : "Project archived." });
    await expect(status).toBeFocused();
    await page.unroute("**" + p.project);
    await page.unroute("**" + p.settings, document.handle);
  }
});

test("A late Settings stream follows a bookmark", async ({ page, context }) => {
  test.setTimeout(90000);
  const p = await personal(page);
  const cpu = await context.newCDPSession(page);

  await cpu.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await page.goto("about:blank");
  await page.route(
    p.settings,
    (route) =>
      withDelayedPage(async () => {
        await route.continue();
        await page.waitForURL(p.settings + "#project-budget", { waitUntil: "commit" });
        await page.waitForTimeout(1000);
      }),
    { times: 1 },
  );
  await page.goto(p.path + "#project-budget", { waitUntil: "commit" });
  await page.waitForURL(p.settings + "#project-budget", { waitUntil: "load" });

  await expect(budget(page)).toBeEnabled({ timeout: 15000 });
  const section = page.locator("#project-budget");
  await expect(section).toBeInViewport();
});

test("Settings leaves a bookmark to the browser on reload, Back and Forward", async ({ page }) => {
  const p = await personal(page);
  const mark = p.settings + "#project-budget";
  await page.addInitScript(() => {
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (...args) {
      if (this.id === "project-budget") document.documentElement.dataset.followed = "yes";
      scroll.apply(this, args);
    };
  });
  async function restored() {
    await expect(budget(page)).toBeEnabled();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(page.locator("html")).not.toHaveAttribute("data-followed", "yes");
  }
  await page.goto("/beta");
  await page.goto(mark);
  await expect(page.locator("#project-budget")).toBeInViewport();
  await page.evaluate(() => window.scrollTo(0, 0));
  // The target arrives after the browser has restored the top of the page.
  await page.route(p.settings, (route) =>
    withDelayedPage(async () => {
      await route.continue();
      await page.waitForTimeout(1000);
    }),
  );
  await page.reload();
  await restored();
  await page.goto("/beta");
  await page.goBack();
  await restored();
  await page.goBack();
  await page.goForward();
  await restored();
});
