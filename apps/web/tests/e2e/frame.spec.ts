import { randomUUID } from "node:crypto";
import { BASE_URL, E2E_USERS } from "./support/env";
import { test, expect, expectNoHorizontalScroll, signUp } from "./support/fixtures";
import { withTestDatabase } from "./support/test-db";
import { menuItem } from "./support/frame";
import { scanAccessibility } from "./support/scan-accessibility";

test("the frame has one heading and the correct destination for Owners and Members", async ({
  page,
  browser,
}) => {
  test.setTimeout(150000);
  await signUp(page, E2E_USERS.frameOwner);
  const member = await browser.newPage({ baseURL: BASE_URL });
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
        const active = tab.locator("aside [aria-current]");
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
    await page.goto("/app/tasks");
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
      await page.locator(".sidebar-profile summary").click();
      const profile = page.getByRole("group", { name: "Profile options" });
      await expect(profile.getByRole("button", { name: "Sign out" })).toBeEnabled();
      await expect(profile.getByRole("link", { name: "Settings" })).toHaveAttribute(
        "href",
        "/app/settings",
      );
      await page.keyboard.press("Escape");
      const feedback = await menuItem(page, "Send feedback");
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
    await member.close();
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
  let posts = 0,
    reads = 0,
    done = false;
  await page.route("**/api/v1/connection-status*", (route) => {
    reads++;
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("workspaceId")).toBe(id);
    const row = {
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
            unknown: done ? 2 : 3,
            checkableUnknown: done ? 1 : 2,
            problems: 0,
            connections: [row, { ...row, projectId: other, canCheck: false, state: "unknown" }],
          },
          herdr: { online: 0, total: 0, devices: [] },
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
  await expect(git).toContainText("Unknown");
  await git.press("Enter");
  const list = page.getByRole("group", { name: "GitHub connections" });
  const check = list.getByRole("button", { name: "Check now" });
  await expect(list.getByText("1 more: check them on their project page.")).toBeVisible();
  await expect(list.getByRole("link").first()).toHaveAttribute(
    "href",
    "/app/workspaces/" + id + "/projects/" + projectId + "/github",
  );
  expect(posts).toBe(0);
  expect(reads).toBe(1);
  await expect(list.getByRole("link").last()).toContainText(other.slice(-8));
  await check.dblclick();
  await expect(check).toBeDisabled();
  await expect(list.getByRole("link").first()).toContainText("Checking");
  await expect(list.getByRole("link").last()).toContainText("Unknown");
  await expect.poll(() => posts).toBe(1);
  release();
  await expect(list.getByText("Check failed. Try again.")).toBeVisible();
  await expect(git).toContainText("Unknown");
  await check.press("Enter");
  await expect(list.getByRole("link").first()).toContainText("Connected");
  await expect(check).toHaveCount(0);
  expect(posts).toBe(2);
  await page.route("**/api/v1/connection-status*", (route) => route.abort(), { times: 1 });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(list.getByRole("link")).toHaveCount(0);
  await expect(git).toContainText("Unknown");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(list.getByRole("link")).toHaveCount(2);
  const visibleReads = reads;
  await page.clock.fastForward(60001);
  await expect.poll(() => reads).toBe(visibleReads + 1);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(120001);
  expect(reads).toBe(visibleReads + 1);
  expect(posts).toBe(2);
});
