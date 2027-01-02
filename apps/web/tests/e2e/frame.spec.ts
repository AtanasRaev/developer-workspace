import { randomUUID } from "node:crypto";
import { BASE_URL, E2E_USERS } from "./support/env";
import { test, expect, expectNoHorizontalScroll, signUp } from "./support/fixtures";
import { seedGitHubRepository, withTestDatabase } from "./support/test-db";
import { menuItem } from "./support/frame";
import { scanAccessibility } from "./support/scan-accessibility";

test("the frame has one heading and the correct destination for Owners and Members", async ({
  page,
  browser,
}) => {
  test.setTimeout(150000);
  await signUp(page, E2E_USERS.frameOwner);
  const memberContext = await browser.newContext({ baseURL: BASE_URL });
  const member = await memberContext.newPage();
  try {
    await signUp(member, E2E_USERS.frameMember);
    const headers = { origin: BASE_URL };
    const create = await page.request.post("/api/v1/workspaces", {
      headers,
      data: { name: "Lake ".repeat(38).trim(), creationKey: randomUUID() },
    });
    expect(create.status()).toBe(201);
    const team = (await create.json()).data.id;
    const personal = (await (await page.request.get("/api/v1/workspaces")).json()).data.find(
      (item: { type: string }) => item.type === "PERSONAL",
    ).id;
    await withTestDatabase(async (db) => {
      const result = await db.query(
        'INSERT INTO "WorkspaceMember" ("workspaceId","userId",role,"updatedAt") SELECT $1,id,\'MEMBER\',now() FROM "User" WHERE email=$2',
        [team, E2E_USERS.frameMember.email],
      );
      expect(result.rowCount).toBe(1);
    });
    async function addProject(id: string) {
      const root = "/api/v1/workspaces/" + id + "/projects";
      const result = await page.request.post(root, {
        headers,
        data: { name: "P".repeat(200), creationKey: randomUUID() },
      });
      expect(result.status()).toBe(201);
      const projectId = (await result.json()).data.id;
      const task = await page.request.post(root + "/" + projectId + "/tasks", {
        headers,
        data: { title: "T".repeat(200), type: "BUG", creationKey: randomUUID() },
      });
      expect(task.status()).toBe(201);
      return { projectId, taskId: (await task.json()).data.id };
    }
    const projects = { [personal]: await addProject(personal), [team]: await addProject(team) };
    for (const [tab, id] of [
      [page, personal],
      [page, team],
      [member, team],
    ] as const) {
      const base = "/app/workspaces/" + id + "/";
      const routes: Record<string, string> = {
        [base + "projects"]: "Projects",
        [base + "time"]: "Time tracking",
      };
      const { projectId, taskId } = projects[id]!;
      const project = base + "projects/" + projectId;
      for (const path of [
        "",
        "/github",
        "/reports",
        "/tasks/" + taskId,
        ...(tab === page ? ["/settings", "/time-entries"] : []),
      ])
        routes[project + path] = "Projects";
      if (id === personal) {
        Object.assign(routes, {
          "/app": "Overview",
          "/app/tasks": "Tasks",
          "/app/settings": "Settings",
          "/app/settings/feedback": "Settings",
          "/app/teams": "Team",
          "/app/teams/invitations": "Team",
        });
        for (const path of [
          "herdr-monitoring",
          "herdr-monitoring/alerts",
          "herdr-monitoring/history",
          "herdr-monitoring/names",
          "herdr-devices",
        ])
          routes[base + path] = "AI agents";
      } else {
        for (const path of [
          "team",
          "team/sharing",
          "team/management",
          ...(tab === page ? ["team/invitations"] : []),
        ])
          routes[base + path] = "Team";
      }
      if (tab === page) {
        for (const path of [
          "clients",
          "budgets",
          "development-cost-report",
          "finances",
          "invoices",
        ])
          routes[base + path] = "Finances";
        routes[base + "settings"] = "";
        routes[base + "time/new"] = "Time tracking";
      }
      for (const [path, current] of Object.entries(routes)) {
        await tab.goto(path);
        await expect(tab).toHaveURL(path);
        await expect(tab.locator(".page-head")).toBeVisible();
        const h1 = tab.locator("h1");
        await expect(h1).toHaveCount(1);
        await expect(h1).toBeVisible();
        await expect(
          tab.locator("main").getByRole("heading", { name: await h1.innerText(), exact: true }),
        ).toHaveCount(1);
        const active = tab.locator('aside :is([aria-current="location"], [aria-current="page"])');
        const services = tab.locator(".connection-status summary");
        await expect(services).toHaveCount(id === team ? 1 : 2);
        await expect(services.first()).toContainText("GitHub");
        if (id === team) await expect(tab.locator(".connection-status")).not.toContainText("Herdr");
        else await expect(services.last()).toContainText("Herdr");
        if (path === base + "time/new") {
          await expect(tab.locator(".page-context")).toHaveText(/Time tracking\s*\/\s*Add time/);
        }
        if (path === project + "/github") {
          const mark = await tab.locator(".connection-status path").first().getAttribute("d");
          await expect(tab.locator('.page-tabs a[href$="/github"] path')).toHaveAttribute(
            "d",
            mark!,
          );
          await expect(
            tab
              .getByText(/^GitHub · /)
              .locator("..")
              .locator("path"),
          ).toHaveAttribute("d", mark!);
        }
        await expect(active).toHaveCount(1);
        if (current) await expect(active).toHaveText(current);
        else {
          await expect(tab.locator("aside nav [aria-current]")).toHaveCount(0);
          await expect(active).toHaveText("Workspace settings");
        }
        for (const width of [1440, 768, 320]) {
          await tab.setViewportSize({ width, height: 900 });
          await expectNoHorizontalScroll(tab);
          if (width === 1440) {
            await expect(tab.locator(".page-head")).toHaveCSS("height", "68px");
            const tabs = tab.locator(".page-tabs").first();
            if (await tabs.isVisible()) {
              await expect(tabs).toHaveCSS("height", "58px");
              if (!path.startsWith(project))
                expect((await tabs.boundingBox())!.y).toBeCloseTo(68, 0);
              await expect(tabs.locator("a:not(:has(svg))")).toHaveCount(0);
            }
          }
        }
      }
    }
    const base = "/app/workspaces/" + personal + "/";
    const project = base + "projects/" + projects[personal]!.projectId;
    const plain = await browser.newPage({
      javaScriptEnabled: false,
      baseURL: BASE_URL,
      storageState: await page.context().storageState(),
    });
    try {
      for (const suffix of ["", "/settings", "/reports", "/time-entries", "/github"]) {
        await plain.goto(project + suffix);
        await expect(plain.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(plain.locator(".page-context")).toContainText("P".repeat(200));
      }
    } finally {
      await plain.close();
    }
    await page.goto(base + "development-cost-report");
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("heading", { name: "Finances", exact: true })).toBeVisible();
    await expect(page.locator(".page-actions")).toBeHidden();
    await expect(page.locator(".connection-status")).toBeHidden();
    await page.emulateMedia({ media: "screen" });
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto(base + "time/new");
    await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
    await expectNoHorizontalScroll(page);
    const connection = page.locator(".connection-status summary").first();
    await connection.press("Enter");
    await expect(page.getByRole("group", { name: "GitHub connections" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(connection).toBeFocused();

    // Remove the Member after both tabs get the count. Only one has opened the list.
    const projectId = projects[team]!.projectId;
    await seedGitHubRepository(projectId, true, "frameOwner");
    const another = await memberContext.newPage();
    const tabs = [member, another];
    for (const tab of tabs) {
      await tab.goto("/app/settings");
      await expect(tab.locator(".connection-status summary").first()).toContainText("1 problem");
    }
    const git = member.locator(".connection-status summary").first();
    await git.press("Enter");
    await expect(
      member.getByRole("group", { name: "GitHub connections" }).getByRole("link"),
    ).toHaveAttribute("href", "/app/workspaces/" + team + "/projects/" + projectId + "/github");
    await member.keyboard.press("Escape");
    await withTestDatabase(async (db) => {
      const result = await db.query(
        `DELETE FROM "WorkspaceMember" WHERE "workspaceId"=$1 AND role='MEMBER'`,
        [team],
      );
      expect(result.rowCount).toBe(1);
    });
    for (const tab of tabs) {
      const summary = tab.locator(".connection-status summary").first();
      const list = tab.getByRole("group", { name: "GitHub connections" });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await tab.route("**/api/v1/connection-status", async (route) => {
        await gate;
        await route.continue();
      });
      await summary.press("Enter");
      await expect(list).toHaveText("GitHub · Checking");
      await expect(summary).toContainText("Checking");
      release();
      await expect(list).toHaveText("GitHub · Not connected");
      await expect(summary).toContainText("Not connected");
    }
    await another.close();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/app/workspaces/" + team + "/projects");
    await page.locator('summary[aria-label^="Switch workspace"]').click();
    const currentTeam = page.locator('.workspace-list a[aria-current="true"]');
    await expect(currentTeam).toHaveAttribute("href", "/app/workspaces/" + team + "/projects");
    await expect(currentTeam.locator("svg")).toHaveCount(2);
    await page.goto("/app/tasks");
    const main = page.getByRole("main");
    await main.focus();
    await expect(main).toHaveCSS("outline-style", "none");
    for (const [width, sidebar, gutter, tabGap] of [
      [1440, 211, 18, 19],
      [1500, 211, 18, 19],
      [1501, 242, 29, 28],
      [1920, 242, 29, 28],
    ] as const) {
      await page.setViewportSize({ width, height: 1000 });
      await expect(page.locator("aside")).toHaveCSS("width", sidebar + "px");
      await expect(page.locator(".page-head")).toHaveCSS("padding-left", gutter + "px");
      await expect(page.locator(".page-tabs")).toHaveCSS("column-gap", tabGap + "px");
      expect((await page.locator("h1").boundingBox())!.x).toBe(sidebar + gutter);
      await expect(page.locator(".connection-status svg").first()).toHaveAttribute(
        "fill",
        "currentColor",
      );
      await expectNoHorizontalScroll(page);
    }
    await page.locator(".page-head").getByRole("button", { name: "New task" }).press("Enter");
    await expect(page.getByRole("dialog").getByLabel("Title")).toBeVisible();
    await page.keyboard.press("Escape");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 800 });
      if (width === 390) await page.locator("#open-menu").click();
      const opener = page.locator(".sidebar-profile summary");
      if (width === 390) await opener.press("Enter");
      else await opener.click();
      const profile = page.getByRole("group", { name: "Profile options" });
      if (width === 390) await expect(profile).toBeFocused();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(opener).toBeFocused();
      if (width === 390) {
        await expect(profile).toBeHidden();
        await opener.press("Enter");
      } else await expect(profile).toBeVisible();
      const signOut = profile.getByRole("button", { name: "Sign out" });
      await expect(signOut).toBeEnabled();
      await expect(signOut).toHaveCSS("display", "flex");
      await expect(signOut).toHaveCSS("border-width", "0px");
      await expect(profile.getByRole("link", { name: "Settings" })).toHaveAttribute(
        "href",
        "/app/settings",
      );
      await page.keyboard.press("Escape");
      const feedback = await menuItem(page, "Send feedback");
      if (width === 390) {
        const help = page.getByRole("group", { name: "Help options" });
        await expect(help).toBeFocused();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await expect(help).toBeHidden();
        await expect(page.locator("#menu-get-started")).toBeFocused();
        await page.keyboard.press("Enter");
      }
      await expect(page.getByRole("group", { name: "Help options" }).getByRole("link")).toHaveText([
        "Get started",
        "My feedback",
        "About the beta",
      ]);
      expect(await scanAccessibility(page)).toEqual([]);
      await feedback.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Send feedback" });
      await dialog.getByLabel("Message").fill("Draft from Help");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(page.locator(width === 390 ? "#open-menu" : "#menu-get-started")).toBeFocused();
      await (await menuItem(page, "Send feedback")).click();
      await expect(dialog.getByLabel("Message")).toHaveValue("Draft from Help");
      await dialog.getByLabel("Message").clear();
      await dialog.getByRole("button", { name: "Cancel" }).click();
    }
  } finally {
    await memberContext.close();
  }
});

test("only a press checks visible Unknown connections and refreshes the counts", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.frameChecks);
  const id = (await (await page.request.get("/api/v1/workspaces")).json()).data[0].id;
  const projectId = randomUUID();
  const other = randomUUID();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const problemId = randomUUID();
  let posts = 0,
    reads = 0,
    done = false;
  await page.route("**/api/v1/connection-status*", (route) => {
    reads++;
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("workspaceId")).toBe(id);
    const row = {
      workspaceId: id,
      projectId,
      name: "Lake",
      canCheck: true,
      verifiedAt: "2026-01-01T10:00:00Z",
      state: done ? "works" : "unknown",
    };
    return route.fulfill({
      json: {
        data: {
          github: {
            total: 53,
            unknown: done ? 21 : 22,
            checkableUnknown: done ? 20 : 21,
            problems: 1,
            connections: [
              row,
              { ...row, projectId: problemId, state: "problem", reason: "access_lost" },
              { ...row, projectId: other, canCheck: false, state: "unknown" },
            ],
          },
          herdr: {
            online: 1,
            total: 1,
            devices: [{ id: other, name: "Desk", online: true, lastHeartbeatAt: row.verifiedAt }],
          },
        },
      },
    });
  });
  await page.route("**/github-repository", async (route) => {
    expect(route.request().url()).toContain("/projects/" + projectId + "/");
    if (route.request().method() === "GET")
      return route.fulfill({ json: { data: { revision: 7, canVerify: true } } });
    expect(route.request().postDataJSON()).toEqual({ action: "check", revision: 7 });
    posts++;
    if (posts === 1) {
      await gate;
      return route.fulfill({ status: 503, json: { error: { code: "UNAVAILABLE" } } });
    }
    done = true;
    return route.abort();
  });
  await page.clock.install();
  await page.goto("/app/workspaces/" + id + "/projects");
  const git = page.locator(".connection-status summary").first();
  await expect(git).toContainText("1 problem");
  const herdr = page.locator(".connection-status summary").last();
  await herdr.press("Enter");
  const device = page.getByRole("group", { name: "Herdr connections" }).getByRole("link");
  await expect(device.locator(".bg-success")).toBeVisible();
  await expect(device).toHaveAccessibleName(/Connected\s*, Checked/);
  await git.press("Enter");
  const list = page.getByRole("group", { name: "GitHub connections" });
  const check = list.getByRole("button", { name: "Check now" });
  await expect(list.getByText("20 more: check them on their project page.")).toBeVisible();
  await expect(list.getByRole("status")).toHaveText("21 left to check");
  const problem = list.getByRole("link").nth(1);
  await expect(problem.locator(".bg-warning")).toBeVisible();
  await expect(problem.locator("time.text-muted-foreground")).toBeVisible();
  await expect(problem).toHaveAccessibleName(/Access lost\s*, Checked/);
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await check.hover();
    await expect(check).toHaveCSS(
      "background-color",
      colorScheme === "dark" ? "rgb(202, 177, 255)" : "rgb(100, 59, 185)",
    );
  }
  await expect(list.getByRole("link").first()).toHaveAttribute(
    "href",
    "/app/workspaces/" + id + "/projects/" + projectId + "/github",
  );
  expect(posts).toBe(0);
  expect(reads).toBe(3);
  await expect(list.getByRole("link").last()).toContainText(other.slice(-8));
  await check.dblclick();
  await expect(check).toBeDisabled();
  await expect(list).toBeFocused();
  await expect(list.getByRole("link").first()).toContainText("Checking");
  await expect(list.getByRole("link").last()).toContainText("Unknown");
  await expect.poll(() => posts).toBe(1);
  release();
  await expect(list.getByText("Check failed. Try again.")).toBeVisible();
  await expect(git).toContainText("1 problem");
  await check.press("Enter");
  await expect(list.getByRole("link").first()).toContainText("Connected");
  await expect(check).toHaveCount(0);
  await expect(list.getByText(/left to check/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(git).toBeFocused();
  await git.press("Enter");
  expect(posts).toBe(2);
  done = false;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await check.focus();
  done = true;
  await page.route("**/api/v1/connection-status*", (route) => route.abort(), { times: 1 });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(list.getByRole("link")).toHaveCount(0);
  await expect(list).toBeFocused();
  await expect(git).toContainText("Unknown");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(list.getByRole("link")).toHaveCount(3);
  const visibleReadsBefore = reads;
  const link = list.getByRole("link").first();
  await link.focus();
  await page.clock.fastForward(60001);
  await expect.poll(() => reads).toBe(visibleReadsBefore + 1);
  await expect(link).toBeFocused();
  await page.route("**/api/v1/connection-status*", (route) => route.abort(), { times: 1 });
  await page.clock.fastForward(60001);
  await expect(list).toHaveText("GitHub · Unknown");
  await expect(list).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(git).toBeFocused();
  await git.press("Enter");
  await expect(link).toBeVisible();
  let resolveAnswer!: () => void;
  const answer = new Promise<void>((resolve) => {
    resolveAnswer = resolve;
  });
  await page.route(
    "**/api/v1/connection-status*",
    async (route) => {
      await answer;
      await route.fallback();
    },
    { times: 1 },
  );
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(list).toHaveText("GitHub · Checking");
  resolveAnswer();
  await expect(link).toBeVisible();
  const visibleReads = reads;
  await page.clock.fastForward(60001);
  await expect.poll(() => reads).toBe(visibleReads + 1);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await herdr.press("Enter");
  await expect(page.getByRole("group", { name: "Herdr connections" })).toHaveText(
    "Herdr · Checking",
  );
  await page.clock.fastForward(120001);
  expect(reads).toBe(visibleReads + 1);
  expect(posts).toBe(2);
});

test("locator press waits for native and ARIA controls to be enabled", async ({ page }) => {
  for (const attribute of ["disabled", "aria-disabled"]) {
    await page.setContent("<button " + attribute + '="true">Waiting</button>');
    const button = page.getByRole("button");
    await button.evaluate((element: HTMLButtonElement, attr) => {
      element.addEventListener("keydown", (event) => {
        element.textContent = element.hasAttribute(attr) ? "Too early" : event.key;
      });
      setTimeout(() => element.removeAttribute(attr), 250);
    }, attribute);
    await button.press("End");
    await expect(button).toHaveText("End");
  }
});
