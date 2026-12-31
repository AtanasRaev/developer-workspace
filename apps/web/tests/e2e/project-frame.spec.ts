import { randomUUID } from "node:crypto";
import type { Browser, Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import {
  deleteE2eUsers,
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
test.beforeEach(() => deleteE2eUsers([owner.email, member.email, other.email]));

function paths(workspaceId: string, id: string) {
  const root = "/app/workspaces/" + workspaceId;
  const path = root + "/projects/" + id;
  const api = root.replace("/app/", "/api/v1/");
  return {
    id,
    workspaceId,
    root,
    path,
    api,
    project: api + "/projects/" + id,
    settings: path + "/settings",
  };
}
async function personal(page: Page, name = "Coastal survey") {
  await signUp(page, owner);
  const workspace = (await (await page.request.get("/api/v1/workspaces")).json()).data.find(
    (row: { type: string }) => row.type === "PERSONAL",
  );
  const created = await page.request.post("/api/v1/workspaces/" + workspace.id + "/projects", {
    headers,
    data: { name, creationKey: randomUUID() },
  });
  expect(created.status()).toBe(201);
  return paths(workspace.id, (await created.json()).data.id);
}
async function team(browser: Browser) {
  const guest = await browser.newPage({ baseURL: BASE_URL });
  await signUp(guest, member);
  const { workspaceId, id } = await seedTaskPages("teamPageMember");
  const result = paths(workspaceId, id);
  const userId = (await (await guest.request.get("/api/v1/me")).json()).data.user.id;
  const membershipVersion = (await (await guest.request.get(result.api + "/presence")).json()).data
    .membershipVersion;
  return { ...result, guest, target: { membershipVersion, userId } };
}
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
          await expect(main(page).locator("header").first()).toContainText("Harbour survey office");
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
    await button(page, "Sign out").click();
    await expect(page.getByText("Unsaved project settings will be lost.")).toBeVisible();
    await button(page, "Stay").click();
    for (const action of [
      () => projectTab(page, "Overview").click(),
      () => page.getByRole("link", { name: "Back to projects" }).click(),
      () => page.evaluate(() => history.back()),
      () => page.evaluate(() => location.reload()),
    ]) {
      const event = page.waitForEvent("dialog", { timeout: 5000 });
      const running = action().catch(() => undefined);
      const prompt = await event;
      expect(prompt.type()).toBe("beforeunload");
      await prompt.dismiss();
      await running;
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
    await expect(page.getByRole("dialog")).toContainText("discard your unsaved changes");
    await page.keyboard.press("Escape");
    await expect(budget(page)).toHaveValue("12435");
    await button(second, "Sign out").click();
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
      if (r.headers().rsc === "1" && new URL(r.url()).pathname === p.settings) refresh++;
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
      await expect(alert(page), label).toBeFocused();
      if (lost || mode === 503) await expect(alert(page)).toContainText("did not confirm");
      await expect.poll(() => refresh).toBeGreaterThan(before);
      expect(writes.slice(count)).toEqual([method]);
    }
    await load();
    await editProject(page);
    await page.getByLabel("Project name").fill("New project name");
    await write("Save changes", "PATCH");
    await expect(page.getByLabel("Project name")).toHaveValue("New project name");
    if (lost) await expect(page.getByRole("dialog")).toContainText("New project name");
    await load();
    await page.getByLabel("Client", { exact: true }).selectOption(clientId);
    await write("Save client", "PATCH");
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

test("Every Settings control checks the project revision before sending a change", async ({
  page,
}) => {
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
    let revision = 1;
    async function conflict(label: string) {
      const name = "Other tab " + revision;
      const response = await second.request.patch(p.project, { headers, data: { revision, name } });
      expect(response.status()).toBe(200);
      revision++;
      await button(page, label).press("Enter");
      await expect(alert(page)).toBeFocused();
      await expect(alert(page)).toContainText("The project changed.");
      await expect(main(page).getByRole("heading", { level: 1 })).toHaveText(name);
      await expect(button(page, "Save rate")).toBeEnabled();
      expect(writes).toEqual([]);
    }
    await page.getByLabel("Client", { exact: true }).selectOption(clientId);
    await conflict("Save client");
    await page.getByLabel("Hourly rate", { exact: true }).fill("75");
    await conflict("Save rate");
    await conflict("Clear budget");
    await budget(page).fill("212");
    await conflict("Save budget");
    await conflict("Create terminal token");
    await conflict("Create timer control token");
    await conflict("Create task read token");
    await conflict("Revoke terminal token");
    await button(page, "Remove link").click();
    await conflict("Confirm remove");
    await button(page, "Cancel").click();
    await button(page, "Edit link").click();
    await conflict("Save link");
    await button(page, "Cancel").click();
    await page.getByLabel("GitHub URL").fill(url + "-docs");
    await conflict("Add link");
    await expect(page.getByLabel("GitHub URL")).toHaveValue(url + "-docs");
    await expect(budget(page)).toHaveValue("212");
    await expect(page.getByLabel("Hourly rate", { exact: true })).toHaveValue("75");
    await expect(page.getByLabel("Client", { exact: true })).toHaveValue(clientId);
  } finally {
    await second.close();
  }
});
