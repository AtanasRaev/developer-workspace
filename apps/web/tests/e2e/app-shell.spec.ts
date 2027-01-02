import { menuItem } from "./support/frame";
import { randomUUID } from "node:crypto";
import type { Locator, Page, Request } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import {
  capturedMail,
  expect,
  expectNoHorizontalScroll,
  expectPageCsp,
  signIn,
  signUp,
  test,
} from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import {
  setE2ePlatformRole,
  removePersonalWorkspace,
  withDelayedPage,
  seedInvoiceProject,
  seedWorkspacePageTeams,
  withFailedShellRead,
} from "./support/test-db";

const navigation = (page: Page) => page.getByRole("navigation", { name: "Workspace navigation" });
const workspaceSwitch = (page: Page) => page.locator("summary[aria-label^='Switch workspace']");

test("keyboard navigation, long names and a second page of Teams", async ({ page }) => {
  await signUp(page, E2E_USERS.shellPages);
  const prefix = "X".repeat(190);
  await seedWorkspacePageTeams("shellPages", prefix);
  const session = page.waitForResponse("/api/v1/me");
  await expectPageCsp(page, await page.goto("/app"));
  expect((await session).ok()).toBe(true);
  await expect(navigation(page).getByRole("link")).toHaveText([
    "Overview",
    "Tasks",
    "Projects",
    "Time tracking",
    "AI agents",
    "Finances",
    "Team",
  ]);
  const collapse = page.getByRole("button", { name: "Collapse sidebar" });
  await expect(collapse).toBeEnabled();
  await collapse.press("Enter");
  const expand = page.getByRole("button", { name: "Expand sidebar" });
  await expect(expand).toBeFocused();
  await expect(navigation(page)).toBeVisible();
  await expect(page.locator("aside")).toHaveCSS("width", "68px");
  const current = navigation(page).getByRole("link", { name: "Overview", exact: true });
  await expect(current).toHaveAttribute("aria-current", "page");
  await current.hover();
  await expect(current.locator(".sidebar-label")).toHaveCSS("position", "fixed");
  const signOut = page.locator(".sidebar-profile summary");
  const hint = signOut.locator(".sidebar-label");
  await signOut.hover();
  await expect(hint).toHaveText(E2E_USERS.shellPages.name);
  await expect(hint).toHaveCSS("position", "fixed");
  await expect(hint).toBeInViewport();
  await page.mouse.move(350, 100);
  await page.locator("#menu-get-started").focus();
  await page.keyboard.press("Tab");
  await expect(signOut).toBeFocused();
  await expect(hint).toHaveCSS("position", "fixed");
  await expect(hint).toBeInViewport();
  expect((await hint.boundingBox())!.width).toBeGreaterThan(40);
  await workspaceSwitch(page).click();
  await expect(
    page.locator("details[open]").getByRole("link", { name: "Personal" }),
  ).toBeInViewport();
  await page.keyboard.press("Escape");
  await navigation(page).getByRole("link", { name: "Projects" }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.locator("aside")).toHaveCSS("width", "68px");
  const cookie = (await page.context().cookies()).find(({ name }) => name === "devaxis-sidebar");
  expect(cookie).toMatchObject({ value: "collapsed", sameSite: "Lax", secure: false, path: "/" });
  const response = await page.goto("/app");
  expect(await response!.text()).toContain('data-collapsed="true"');
  await expect(expand).toBeVisible();
  await expand.focus();
  await page.keyboard.press("Enter");
  await expect(collapse).toBeFocused();
  await page.keyboard.press("Tab");
  const picker = workspaceSwitch(page);
  await expect(picker).toBeFocused();
  await page.keyboard.press("Enter");
  const choices = page.locator("details[open]");
  await expect(choices.getByRole("link").first()).toHaveText("Personal");
  await expect(choices.getByRole("link", { name: /Team · Owner/ })).toHaveCount(20);
  await expect(choices.getByRole("link", { name: "Team invitations" })).toHaveAttribute(
    "href",
    "/app/teams/invitations",
  );
  await expect(choices.getByRole("link", { name: "Create Team" })).toHaveAttribute(
    "href",
    "/app/teams?help=team-workspaces",
  );
  await choices.getByRole("button", { name: "More Teams" }).press("Enter");
  const last = choices.getByRole("link", { name: prefix + " 21 Team · Owner" });
  await expect(last).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(navigation(page).getByRole("link")).toHaveText([
    "Overview",
    "Tasks",
    "Projects",
    "Time tracking",
    "Finances",
    "Team",
  ]);
  await expect(page.locator(".page-head")).toContainText(prefix + " 21");
  await expect(
    page.locator(".page-head").getByRole("heading", { level: 1, name: "Projects" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 640 });
  await expectNoHorizontalScroll(page);
  const open = page.getByRole("button", { name: "Open menu" });
  await open.press("Enter");
  const panel = page.getByRole("dialog", { name: "Navigation" });
  await expect(panel.getByRole("link", { name: "DevAxis" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(panel.locator(".sidebar-profile summary")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(panel.getByRole("link", { name: "DevAxis" })).toBeFocused();
  await picker.press("Enter");
  await expect(choices.getByRole("link", { name: /Team · Owner/ })).toHaveCount(20);
  await expectNoHorizontalScroll(page);
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(choices).toHaveCount(0);
  await expect(picker).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
});

const headers = { origin: BASE_URL };
async function createProject(page: Page, workspace: string, name: string) {
  const response = await page.request.post(workspace.replace("/app/", "/api/v1/") + "/projects", {
    headers,
    data: { name, creationKey: randomUUID() },
  });
  expect(response.status()).toBe(201);
  return workspace + "/projects/" + (await response.json()).data.id;
}

test("the frame follows current membership and preserves the page policy", async ({
  browser,
  page,
}) => {
  test.setTimeout(120000);
  const owner = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(owner, E2E_USERS.shellOwner);
    await signUp(page, E2E_USERS.shellMember);
    const email = E2E_USERS.shellMember.email;
    const verify = "/api/v1/account/email-verification";
    expect((await page.request.post(verify, { headers, data: { action: "request" } })).ok()).toBe(
      true,
    );
    const code = await capturedMail("invitation", email);
    expect(
      (await page.request.post(verify, { headers, data: { action: "confirm", code } })).ok(),
    ).toBe(true);
    const team = await owner.request.post("/api/v1/workspaces", {
      headers,
      data: { name: "Atlas Studio", creationKey: randomUUID() },
    });
    expect(team.status()).toBe(201);
    const teamId = (await team.json()).data.id;
    const teamPath = "/app/workspaces/" + teamId;
    const expectUnavailable = async (id: string) => {
      const response = await page.goto("/app/workspaces/" + id + "/projects");
      expect(response?.status()).toBe(200);
      await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
      await expect(page).toHaveTitle("Page not found · DevAxis");
      await expect(page.getByRole("link", { name: "Go to the start page" })).toBeVisible();
      await expect(page.locator("aside")).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText("Atlas Studio");
    };
    for (const id of ["invalid", randomUUID(), teamId]) await expectUnavailable(id);
    await page.goto("/app");
    const invitation = await owner.request.post("/api/v1/workspaces/" + teamId + "/invitations", {
      headers,
      data: { email },
    });
    expect(invitation.status()).toBe(201);
    const invitationId = (await invitation.json()).data.id;
    expect(
      (
        await page.request.post("/api/v1/team-invitations", { headers, data: { invitationId } })
      ).ok(),
    ).toBe(true);
    for (const viewer of [owner, page]) {
      for (const suffix of [
        "",
        "/alerts",
        "/names",
        "/history",
        "/agents/" + randomUUID() + "/" + randomUUID(),
      ]) {
        await viewer.goto(teamPath + "/herdr-monitoring" + suffix);
        await expect(viewer.getByRole("heading", { name: "Page not found" })).toBeVisible();
        await expect(viewer).toHaveTitle("Page not found · DevAxis");
        await expect(viewer.locator(".page-head").getByText("Page not found")).toBeVisible();
        await expect(viewer.getByRole("link", { name: "AI agents" })).toHaveCount(0);
      }
      await viewer.goto(teamPath + "/herdr-devices");
      await expect(viewer.getByRole("heading", { name: "Page not found" })).toBeVisible();
      await expect(viewer.getByRole("link", { name: "AI agents" })).toHaveCount(0);
      await viewer.goto("/app");
    }
    await createProject(owner, teamPath, "Atlas website");
    await workspaceSwitch(page).press("Enter");
    await page.getByRole("link", { name: "Atlas Studio Team · Member" }).press("Enter");
    await expect(page).toHaveURL(teamPath + "/projects");
    await expect(navigation(page).getByRole("link")).toHaveText([
      "Overview",
      "Tasks",
      "Projects",
      "Time tracking",
      "Team",
    ]);
    await expect(
      navigation(page).getByRole("link", { name: /finance|cost|clients|members|settings/i }),
    ).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Atlas website" })).toBeVisible();
    await page.goto(teamPath + "/clients");
    await expect(page).toHaveTitle("Page not found · DevAxis");
    await expect(page.locator(".page-head").getByText("Finances", { exact: true })).toBeHidden();
    await expect(page.locator(".page-head").getByText("Page not found")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(navigation(page).getByRole("link")).toHaveText([
      "Overview",
      "Tasks",
      "Projects",
      "Time tracking",
      "Team",
    ]);
    const personal = await page.request.get("/api/v1/workspaces");
    const home =
      "/app/workspaces/" +
      (await personal.json()).data.find((item: { type: string }) => item.type === "PERSONAL").id;
    const project = await createProject(page, home, "Orchard");
    await createProject(page, home, "Design library");
    await createProject(page, home, "Field notes");
    const routes = [
      ["overview", "/app"],
      ["projects", home + "/projects"],
      ["project", project],
      ["settings", "/app/settings"],
      ["team-member", teamPath + "/projects"],
    ] as const;
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      for (const [label, path] of routes) {
        await page.setViewportSize({ width: 1440, height: 960 });
        await expectPageCsp(page, await page.goto(path));
        await expect(page.getByRole("main")).toHaveCSS("width", "1193px");
        await expect(page.getByRole("main")).toBeVisible();
        await expect(page).toHaveTitle(/ · DevAxis$/);
        await expect(page.locator("body")).toHaveCSS(
          "background-color",
          colorScheme === "dark" ? "rgb(14, 14, 20)" : "rgb(248, 248, 252)",
        );
        expect(
          await page
            .locator(".sidebar-profile button")
            .evaluate((button) => Number.parseFloat(getComputedStyle(button).transitionDuration)),
        ).toBeLessThan(0.001);
        if (label === "team-member") expect(await scanAccessibility(page)).toEqual([]);
        await expectNoHorizontalScroll(page);
        await page.setViewportSize({ width: 320, height: 640 });
        await expectNoHorizontalScroll(page);
      }
    }
    // A 1280 by 960 window at 200% zoom has a 640 by 480 CSS viewport.
    const zoom = await browser.newPage({
      baseURL: BASE_URL,
      storageState: await page.context().storageState(),
      viewport: { width: 640, height: 480 },
      deviceScaleFactor: 2,
    });
    try {
      for (const [, path] of routes) {
        await zoom.goto(path);
        await expect(zoom.getByRole("main")).toBeVisible();
        await expectNoHorizontalScroll(zoom);
      }
    } finally {
      await zoom.close();
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(teamPath + "/team/management");
    await page.getByRole("button", { name: "Leave Team" }).press("Enter");
    await expect(page.getByRole("button", { name: "Confirm leave" })).toBeEnabled();
    await page.getByRole("button", { name: "Confirm leave" }).press("Enter");
    await expect(page).toHaveURL("/app/teams");
    await expect(page.getByRole("main")).not.toContainText("Atlas Studio");
    await expectUnavailable(teamId);
    const session = page.waitForResponse("/api/v1/me");
    await page.goto("/app");
    expect((await session).ok()).toBe(true);
    await expect(workspaceSwitch(page)).toBeVisible();
    const loaded = page.waitForResponse((response) =>
      response.url().includes("/api/v1/workspaces?"),
    );
    await workspaceSwitch(page).press("Enter");
    await expect(page.locator("details[open]")).toBeVisible();
    expect((await loaded).ok()).toBe(true);
    await expect(page.getByRole("button", { name: "Loading…" })).toHaveCount(0);
    await expect(page.locator("details[open]")).not.toContainText("Atlas Studio");
  } finally {
    await owner.close();
  }
});

test("page failures keep navigation and frame failures keep recovery controls", async ({
  browser,
  page,
}) => {
  test.setTimeout(120_000);
  await signUp(page, E2E_USERS.shellFailures);
  const projects = navigation(page).getByRole("link", { name: "Projects" });
  const path = (await projects.getAttribute("href"))!;
  await page.goto(path + "/" + randomUUID());
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(projects).toBeVisible();
  await scanFrame(page, "not-found");
  const failure = page.getByRole("heading", { name: "Something went wrong" });
  await withFailedShellRead("Project", async () => {
    await page.goto(path);
    await expect(failure).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await scanFrame(page, "error");
    await expect(workspaceSwitch(page)).toBeVisible();
    await (await menuItem(page, "Send feedback")).click();
    await expect(page.getByRole("dialog", { name: "Send feedback" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await page.goto("/app");
    await expect(failure).toBeVisible();
    await expect(projects).toBeVisible();
    await page.goto("/app?help=get-started");
    await expect(failure).toBeVisible();
    // An error ends the focus request, even if a matching element appears later.
    await failure.evaluate((el) => {
      el.tabIndex = -1;
      el.id = "get-started";
      el.append(" ");
    });
    await expect(failure).not.toBeFocused();
    await (await menuItem(page, "Sign out")).click();
    await expect(page).toHaveURL("/sign-in");
  });
  await signIn(page, E2E_USERS.shellFailures.email);
  await expect(page).toHaveURL("/app");
  await setE2ePlatformRole("ADMIN", E2E_USERS.shellFailures.email);
  const off = await browser.newPage({
    baseURL: BASE_URL,
    storageState: await page.context().storageState(),
    javaScriptEnabled: false,
  });
  try {
    const address = "/admin?search=studio";
    const collapse = off.getByRole("button", { name: "Collapse sidebar" });
    await off.goto(address);
    await expect(collapse).toBeVisible();
    await expect(collapse).toBeDisabled();
    let loads = 0;
    off.on("request", (request) => {
      if (request.isNavigationRequest() && request.url() === BASE_URL + address) loads++;
    });
    await withFailedShellRead("Workspace", async () => {
      for (const url of [path, "/app/settings", "/admin", address]) {
        expect((await off.goto(url))!.status()).toBe(200);
        await expect(off.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
        await expect(off.getByRole("link", { name: "Overview" })).toHaveAttribute("href", "/app");
        await expect(off.getByRole("button", { name: "Sign out" })).toBeDisabled();
      }
    });
    expect(loads).toBe(1);
    await off.getByRole("link", { name: "Try again" }).click();
    await expect(off).toHaveURL(address);
    await expect(collapse).toBeDisabled();
    expect(loads).toBe(2);
  } finally {
    await off.close();
  }
  const retry = page.getByRole("link", { name: "Try again" });
  const signOut = page.getByRole("button", { name: "Sign out" });
  for (const width of [390, 1280]) {
    const address = "/app/settings?search=studio&n=" + (width === 390 ? 1 : 2) + "#main-content";
    await page.setViewportSize({ width, height: 820 });
    await withFailedShellRead("Workspace", async () => {
      const release = await delayScripts(page, address);
      try {
        await expect(failure).toBeVisible();
        await expect(signOut).toBeDisabled();
        await expect(retry).toHaveAttribute("href", "");
        await page.keyboard.press("Tab");
        await expect(retry).toBeFocused();
        const link = await retry.elementHandle();
        release();
        await expect(signOut).toBeEnabled();
        await expect(retry).toBeVisible();
        await expect(retry).toBeFocused();
        expect(await link.evaluate((el) => el === document.activeElement)).toBe(true);
        // Observe the browser action after React handles the click. Keep this tab for Enter.
        const intercepted = await retry.evaluate((el) => {
          const results: boolean[] = [];
          for (const key of ["altKey", "ctrlKey", "metaKey", "shiftKey", "button"]) {
            document.addEventListener(
              "click",
              (event) => {
                results.push(event.defaultPrevented);
                event.preventDefault();
              },
              { once: true },
            );
            el.dispatchEvent(
              new MouseEvent("click", { bubbles: true, cancelable: true, [key]: 1 }),
            );
          }
          return results;
        });
        expect(intercepted).toEqual([false, false, false, false, false]);
      } finally {
        release();
        await page.unrouteAll({ behavior: "wait" });
      }
    });
    const reload = page.waitForEvent("request", (request) => request.isNavigationRequest());
    if (width === 390) await page.keyboard.press("Enter");
    else await retry.click();
    expect((await reload).url()).toBe(BASE_URL + address.split("#")[0]);
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(page).toHaveURL(address);
  }
  await withFailedShellRead("Workspace", async () => {
    await page.route("**/*.js*", (route) => route.abort());
    await page.goto("/app/settings");
    await expect(failure).toBeVisible();
    await expect(signOut).toBeDisabled();
    await expect(page.getByRole("link", { name: "Try again" })).toHaveAttribute("href", "");
    await scanFrame(page, "frame error before scripts");
    await page.unrouteAll();
    await page.goto(path);
    await expect(failure).toBeVisible();
    await expect(signOut).toBeEnabled();
    await expect(retry).toBeVisible();
    await scanFrame(page, "frame-error");
    await expect(page.getByRole("main").getByRole("link", { name: "Overview" })).toHaveAttribute(
      "href",
      "/app",
    );
    await (await menuItem(page, "Sign out")).click();
    await expect(page).toHaveURL("/sign-in");
  });
});

for (const hasTouch of [false, true]) {
  for (const width of [1280, 390] as const) {
    const device = hasTouch ? "touch" : "mouse";
    const user = `shell${device}${width}` as const;
    test.describe(`${device} at ${width}px`, () => {
      test.use({ hasTouch, viewport: { width, height: 900 } });
      test("the first press closes the switch and the next selects each destination", async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await signUp(page, E2E_USERS[user]);
        const narrow = width < 1024;
        const press = async (target: Locator, position?: { x: number; y: number }) =>
          hasTouch ? target.tap({ position }) : target.click({ position });
        const open = async () => {
          if (narrow) await press(page.getByRole("button", { name: "Open menu" }));
        };
        const choices = page.locator("details[open]");
        const links = navigation(page)
          .getByRole("link")
          .or(page.locator("aside,dialog").getByRole("link", { name: "Settings", exact: true }));
        for (const count of [0, 20]) {
          if (count) await seedWorkspacePageTeams(user, "Studio", count);
          await page.goto("/app");
          await open();
          if (count) {
            await press(workspaceSwitch(page));
            await press(choices.getByRole("link", { name: "Studio 1 Team · Owner", exact: true }));
            await expect(page).toHaveURL(/\/projects$/);
            await open();
          }
          const start = page.url();
          const destinations = await links.evaluateAll((items) =>
            items.map((item) => item.getAttribute("href")!),
          );
          expect(destinations).toHaveLength(count ? 7 : 8);
          expect(destinations.includes("/app/teams")).toBe(count === 0);
          for (const href of destinations) {
            if (page.url() !== start) {
              await page.goto(start);
              await open();
            }
            const target = links.and(page.locator(`[href="${href}"]`));
            const before = await target.boundingBox();
            const loaded = page.waitForResponse(/\/api\/v1\/workspaces\?/);
            await press(workspaceSwitch(page));
            expect((await loaded).ok()).toBe(true);
            await expect(choices.getByRole("link", { name: /Team · Owner/ })).toHaveCount(count);
            expect(await target.boundingBox()).toEqual(before);
            // Use coordinates. A locator would wait for the cover to disappear.
            const x = before!.x + (narrow ? 20 : before!.width / 2);
            const y = before!.y + 20;
            const documents: string[] = [];
            const record = (request: Request) => {
              if (request.isNavigationRequest()) documents.push(request.url());
            };
            page.on("request", record);
            if (hasTouch) await page.touchscreen.tap(x, y);
            else await page.mouse.click(x, y);
            await expect(choices).toHaveCount(0);
            await expect(workspaceSwitch(page)).toBeFocused();
            await expect(page).toHaveURL(start);
            expect(documents).toEqual([]);
            page.off("request", record);
            const navigationDone = page.waitForEvent(
              "framenavigated",
              (frame) => frame === page.mainFrame(),
            );
            await press(target, narrow ? { x: 20, y: 20 } : undefined);
            await navigationDone;
            await expect(page).toHaveURL(href);
            await expect(page.getByRole("main")).toBeVisible();
            if (page.url() === start) await open();
          }
        }
      });
    });
  }
}

test("Create Team finds the streamed form and an expired switch goes to sign-in", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.shellCreate);
  await seedWorkspacePageTeams("shellCreate", "Studio", 20);
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 256 : 800 });
    await page.goto("/app/settings");
    for (let visit = 0; visit < 2; visit++) {
      if (width === 320) await page.getByRole("button", { name: "Open menu" }).click();
      await workspaceSwitch(page).click();
      const choices = page.locator("details[open]");
      await expect(choices.getByRole("link", { name: /Team · Owner/ })).toHaveCount(20);
      await choices.getByRole("link", { name: "Create Team" }).click();
      await expect(page).toHaveURL("/app/teams?help=team-workspaces");
      await expect(choices).toHaveCount(0);
      await expect(page.locator("#team-workspaces")).toBeFocused();
      await expect(page.getByLabel("Team workspace name")).toBeInViewport();
      if (width === 1280 && visit === 0) await scanFrame(page, "create-team");
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  }
  await page.context().clearCookies();
  await page.getByRole("button", { name: "Open menu" }).click();
  await workspaceSwitch(page).click();
  await expect(page).toHaveURL("/sign-in");
});

test("long names wrap and invoice figures stay intact on narrow cards", async ({ page }) => {
  await signUp(page, E2E_USERS.shellInvoice);
  const headers = { origin: BASE_URL };
  async function create(path: string, data: object) {
    const response = await page.request.post("/api/v1" + path, { headers, data });
    expect(response.status(), path).toBe(201);
    return (await response.json()).data.id as string;
  }
  const team =
    "/workspaces/" +
    (await create("/workspaces", { name: "T".repeat(200), creationKey: randomUUID() }));
  const clientId = await create(team + "/clients", { name: "C".repeat(200) });
  const id = await create(team + "/projects", { name: "P".repeat(200), creationKey: randomUUID() });
  const project = team + "/projects/" + id;
  expect(
    (
      await page.request.patch("/api/v1" + project, { headers, data: { revision: 0, clientId } })
    ).status(),
  ).toBe(200);
  await seedInvoiceProject(id, "2026-01-02", "shellInvoice");
  const entry = await create(project + "/time-entries", {
    creationKey: randomUUID(),
    billable: true,
    startsAt: "2026-01-02T01:00:00Z",
    endsAt: "2026-01-02T13:30:00Z",
  });
  const invoice = await create(project + "/invoices", { clientId, entryIds: [entry] });
  await page.goto("/app" + team + "/development-cost-report");
  const header = page.locator(".page-head");
  const title = header.getByText("Finances", { exact: true });
  const name = header.getByText("T".repeat(200), { exact: true });
  await scanFrame(page, "cost report");
  for (const width of [390, 640, 1024, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalScroll(page);
    await expect(name).toHaveCSS("text-overflow", "ellipsis");
    expect(await name.evaluate((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth)).toBe(
      true,
    );
    const lines = await title.evaluate((el) => {
      const text = el.firstChild!;
      const range = document.createRange();
      return Array.from(el.textContent!.matchAll(/\S+/g), (word) => {
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        return range.getClientRects().length;
      });
    });
    expect(lines).toEqual([1]);
    if (width >= 640)
      expect(
        await title.evaluate(
          (el) => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1,
        ),
      ).toBe(true);
  }
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  for (const width of [320, 360, 390, 640, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoHorizontalScroll(page);
    const teamBox = (await name.boundingBox())!;
    expect(teamBox.width).toBeGreaterThanOrEqual(64);
    const titleBox = (await title.boundingBox())!;
    const beta = (await header.locator("summary").first().boundingBox())!;
    const send = (await header.locator("summary").last().boundingBox())!;
    expect(Math.abs(beta.y + beta.height / 2 - send.y - send.height / 2)).toBeLessThan(1);
    for (const action of [header.locator("summary").first(), header.locator("summary").last()]) {
      const box = (await action.boundingBox())!;
      for (const text of [titleBox, teamBox]) {
        expect(box.x >= text.x + text.width - 1 || box.y >= text.y + text.height - 1).toBe(true);
      }
    }
    expect(
      await title.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el.firstChild!);
        return range.getClientRects().length;
      }),
    ).toBe(1);
  }
  await scanFrame(page, "cost report at 200% text");
  await title.evaluate((el) => {
    el.textContent = "X".repeat(200);
  });
  await expectNoHorizontalScroll(page);
  for (const path of [
    team + "/projects",
    team + "/clients",
    project,
    project + "/invoices/" + invoice,
  ]) {
    await page.goto("/app" + path);
    await expect(page.getByRole("main")).toBeVisible();
    if (path.endsWith(invoice)) await scanFrame(page, "invoice");
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoHorizontalScroll(page);
      if (!path.endsWith(invoice)) continue;
      const table = page.getByRole("table", { name: "Invoice lines" });
      await expect(table.locator("tfoot td")).toHaveText("12500.00 EUR");
      await expect(table.locator("tbody td").last()).toHaveText("12500.00");
      const lines = await table
        .locator("tbody td:not(:first-child), tfoot td")
        .evaluateAll((cells) =>
          cells.map((cell) => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            return new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size;
          }),
        );
      expect(lines).toEqual([1, 1, 1, 1]);
      await expect(table.locator("tbody tr")).toHaveCSS("display", "grid");
      expect(await table.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
  }
});

test.describe("narrow navigation", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 640 } });
  test("the server menu works before hydration and the panel blocks the page", async ({
    browser,
    page,
  }) => {
    await signUp(page, E2E_USERS.shellMobile);
    await page.goto("/app");
    await expect(page.locator("#get-started")).toBeVisible();
    const storageState = await page.context().storageState();
    const open = page.getByRole("button", { name: "Open menu" });
    const panel = page.getByRole("dialog", { name: "Navigation" });
    const feedback = page.getByRole("button", { name: "Send feedback" });
    const session = await page.context().newCDPSession(page);
    async function checkTree(modal: boolean) {
      const { nodes } = await session.send("Accessibility.getFullAXTree");
      const exposed = nodes.filter((node) => !node.ignored);
      expect(
        exposed.some(
          (node) =>
            node.role?.value === "dialog" &&
            node.properties?.some((prop) => prop.name === "modal" && prop.value.value),
        ),
      ).toBe(modal);
      expect(exposed.some((node) => node.role?.value === "main")).toBe(!modal);
      expect(exposed.some((node) => node.name?.value === "Beta")).toBe(
        await page.locator("aside").isVisible(),
      );
      if (modal) expect(exposed.some((node) => node.role?.value === "alert")).toBe(false);
      for (const name of ["Open menu", "Skip to main content"])
        expect(
          exposed.some((node) => node.name?.value === name),
          name,
        ).toBe(!modal);
    }
    const position = await open.boundingBox();
    await open.tap();
    await expect(panel).toBeVisible();
    await checkTree(true);
    await page.mouse.move(380, 200);
    await page.mouse.wheel(0, 500);
    await expect(page.locator("html")).toHaveCSS("overflow", "hidden");
    await page.touchscreen.tap(355, 34);
    await expect(panel).toBeHidden();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await open.tap();
    await panel.locator("#menu-get-started").press("Enter");
    await panel.getByRole("link", { name: "Get started", exact: true }).press("Enter");
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL("/app?help=get-started");
    await expect(page.locator("#get-started")).toBeFocused();
    const release = await holdScripts(page);
    try {
      await expect(open).toBeVisible();
      await expect(feedback).toBeHidden();
      await open.tap();
      await expect(navigation(page)).toBeVisible();
      await expect(open).toBeFocused();
      await page.locator(".sidebar-profile summary").press("Enter");
      const signOut = page.getByRole("button", { name: "Sign out" });
      await expect(signOut).toBeVisible();
      await expect(signOut).toBeDisabled();
      await expect(signOut).toHaveJSProperty("form", null);
      await page.locator(".sidebar-profile summary").press("Enter");
      await open.focus();
      await expect(open).toBeFocused();
      // The server can send the menu before the overview content.
      await expect(page.getByRole("main")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
      await checkTree(false);
    } finally {
      release();
    }
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("link", { name: "DevAxis" })).toBeFocused();
    await expect(panel.locator(".sidebar-profile button")).toBeEnabled();
    await expect(page.locator("next-route-announcer")).toHaveJSProperty("inert", true);
    await checkTree(true);
    await page.locator(".page-head a").first().focus();
    await expect(panel.getByRole("link", { name: "DevAxis" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(panel.locator(".sidebar-profile summary")).toBeFocused();
    await panel.getByRole("button", { name: "Close menu" }).tap();
    await expect(page.locator("#feedback-trigger")).toBeEnabled();
    await expect(open).toBeFocused();
    await checkTree(false);
    await expect(page.locator("next-route-announcer")).toHaveJSProperty("inert", false);
    // Inspect the state in the same task as the native open and close.
    expect(
      await page.evaluate(() => {
        const menu = document.getElementById("server-menu")!;
        const trigger = document.getElementById("open-menu")!;
        const state = () => [
          menu.role,
          menu.ariaModal,
          trigger.inert,
          document.querySelector("main")!.closest("[inert]") !== null,
          menu.contains(document.activeElement),
        ];
        trigger.click();
        const opened = state();
        menu.hidePopover();
        return [opened, state()];
      }),
    ).toEqual([
      ["dialog", "true", true, true, true],
      [null, null, false, false, false],
    ]);
    expect(await open.boundingBox()).toEqual(position);
    const fallback = await browser.newPage({
      baseURL: BASE_URL,
      storageState,
      javaScriptEnabled: false,
      viewport: { width: 320, height: 256 },
    });
    try {
      await fallback.goto("/app");
      const show = fallback.getByRole("button", { name: "Open menu" });
      await show.click();
      await navigation(fallback).getByRole("link", { name: "Projects" }).click();
      await expect(fallback).toHaveURL(/\/projects$/);
      await show.click();
      await fallback.locator(".sidebar-profile summary").press("Enter");
      await expect(fallback.getByRole("button", { name: "Sign out" })).toBeDisabled();
      expect((await fallback.request.get("/api/v1/me")).status()).toBe(200);
      await open.tap();
      const request = page.waitForRequest("/api/auth/sign-out");
      await (await menuItem(page, "Sign out")).tap();
      expect((await request).method()).toBe("POST");
      expect((await request).postDataJSON()).toEqual({});
      await expect(page).toHaveURL("/sign-in");
      expect((await fallback.request.get("/api/v1/me")).status()).toBe(401);
    } finally {
      await fallback.close();
    }
  });
});

const signOutFailure = "Could not confirm the sign-out. Try again.";

async function checkSignOutAlert(alert: Locator, button: Locator) {
  await expect(alert).toBeVisible();
  await expect(alert).toBeInViewport({ ratio: 1 });
  const box = (await alert.boundingBox())!;
  const control = (await button.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(control.y + control.height);
  expect(await alert.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
}

test("a sign-out that the server cannot confirm stays on the page and can be repeated", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.shellSignOut);
  const button = page.getByRole("button", { name: "Sign out" });
  const alert = page.getByRole("alert").filter({ hasText: signOutFailure });
  const path = "**/api/auth/sign-out";
  await page.route(path, (route) => route.fulfill({ status: 500, json: { message: "Internal" } }));
  await withFailedShellRead("Workspace", async () => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/app/settings");
    await expect(page.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expect(button).toBeEnabled();
    await button.press("Enter");
    await checkSignOutAlert(alert, button);
    await expect(button).toBeFocused();
    await expectNoHorizontalScroll(page);
    expect(await scanAccessibility(page)).toEqual([]);
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app");
  await menuItem(page, "Sign out");
  await expect(button).toBeEnabled();
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(alert).toHaveText(signOutFailure);
  await expect(page).toHaveURL(/\/app$/);
  expect((await page.request.get("/api/v1/me")).status()).toBe(200);
  await expect(button).toBeEnabled();
  await expect(button).toBeFocused();

  const profile = page.locator(".sidebar-profile");
  const message = profile.getByRole("alert");
  await page.route(
    path,
    (route) => route.fulfill({ status: 429, headers: { "X-Retry-After": "17" }, json: {} }),
    { times: 1 },
  );
  await page.keyboard.press("Space");
  await expect(message).toHaveText("Too many attempts. Try again in 17 seconds.");
  await expect(button).toBeFocused();
  await page.route(path, (route) => route.abort(), { times: 1 });
  await page.keyboard.press("Enter");
  await expect(message).toHaveText(
    "Cannot connect to the server. Check your connection and try again.",
  );
  await expect(button).toBeFocused();

  const settings = profile.getByRole("link", { name: "Settings" });
  await page.route(
    path,
    async (route) => {
      await expect(page.getByRole("button", { name: "Signing out…" })).toBeDisabled();
      await settings.focus();
      await route.fallback();
    },
    { times: 1 },
  );
  await button.click();
  await expect(alert).toHaveText(signOutFailure);
  await expect(settings).toBeFocused();

  async function retrySignOut() {
    await menuItem(page, "Sign out");
    await button.evaluate((element) => element.scrollIntoView({ block: "end" }));
    await Promise.all([page.waitForResponse(path), button.press("Enter")]);
    await checkSignOutAlert(alert, button);
    await expect(button).toBeFocused();
  }

  for (const size of ["100%", "200%"]) {
    await page.evaluate((value) => {
      document.documentElement.style.fontSize = value;
    }, size);
    await scanFrame(page, `failed sign-out at ${size}`, async () => {
      await retrySignOut();
      const role = profile.getByRole("link", { name: "Settings" });
      await expect(role).toBeVisible();
      const owner = (await role.boundingBox())!;
      const box = (await alert.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(owner.y + owner.height);
      const control = (await button.boundingBox())!;
      expect(owner.x + owner.width <= control.x || owner.y + owner.height <= control.y).toBe(true);
      const contentWidth = await profile.locator(".menu-list").evaluate((element) => {
        const style = getComputedStyle(element);
        return element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      });
      expect(box.width).toBeCloseTo(contentWidth, 0);
    });
  }
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "";
  });
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await retrySignOut();
  expect((await alert.boundingBox())!.width).toBeGreaterThan(160);
  const hint = (await button.boundingBox())!;
  const control = (await profile.locator("summary").boundingBox())!;
  expect(hint.x).toBeGreaterThanOrEqual(control.x + control.width);
  expect(await scanAccessibility(page)).toEqual([]);

  const cookie = (await page.context().cookies()).find(({ name }) => name === "devaxis-sidebar");
  expect(cookie?.value).toBe("collapsed");
  await page.reload();
  await expect(page.locator("aside")).toHaveCSS("width", "68px");

  await page.unroute(path);
  await (await menuItem(page, "Sign out")).click();
  await expect(page).toHaveURL("/sign-in");
  expect((await page.request.get("/api/v1/me")).status()).toBe(401);
});

async function scanFrame(page: Page, state: string, beforeScan?: (width: number) => Promise<void>) {
  const original = page.viewportSize()!;
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate(async () => {
        const transitions = document
          .getAnimations()
          .filter((animation) => animation instanceof CSSTransition);
        await Promise.allSettled(transitions.map((animation) => animation.finished));
      });
      await beforeScan?.(width);
      await expectNoHorizontalScroll(page);
      expect(await scanAccessibility(page), `${state} at ${width} in ${colorScheme}`).toEqual([]);
    }
  }
  await page.setViewportSize(original);
  await page.emulateMedia({ colorScheme: "light" });
}

test("navigation and the open switch pass accessibility checks in both themes", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.shellAxe);
  await seedWorkspacePageTeams("shellAxe", "Studio", 20);
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const wide = width === 1280;
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.goto("/app");
      await expect(page.getByRole("main")).toBeVisible();
      if (wide) await page.getByRole("button", { name: "Collapse sidebar" }).click();
      else await page.getByRole("button", { name: "Open menu" }).click();
      await expect(navigation(page)).toBeVisible();
      await page.mouse.move(width - 2, 1);
      expect(await scanAccessibility(page)).toEqual([]);
      if (wide) {
        await page.locator(".sidebar-profile summary").hover();
        expect(await scanAccessibility(page)).toEqual([]);
        await page.getByRole("button", { name: "Expand sidebar" }).click();
      }
      await workspaceSwitch(page).click();
      await expect(
        page.locator("details[open]").getByRole("link", { name: /Team · Owner/ }),
      ).toHaveCount(20);
      await expectNoHorizontalScroll(page);
      expect(await scanAccessibility(page)).toEqual([]);
      const choices = page.getByRole("group", { name: "Workspace choices" });
      await choices.focus();
      await expect(choices).toBeFocused();
      expect(await scanAccessibility(page)).toEqual([]);
      await page.getByRole("button", { name: "More Teams" }).press("Enter");
      await expect(page.getByText("All Teams shown")).toBeFocused();
      expect(await scanAccessibility(page)).toEqual([]);
    }
  }
});

async function delayScripts(page: Page, address: string) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/*.js*", async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto(address, { waitUntil: "commit" });
  return release;
}

async function holdScripts(page: Page) {
  const release = await delayScripts(page, "/app");
  await expect(page.locator("#open-menu")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send feedback" })).toBeHidden();
  return release;
}

async function dismissOverAction(page: Page) {
  // Log time is the live header link before hydration. Place it over the backdrop.
  await page.setViewportSize({ width: 900, height: 700 });
  const action = page.locator(".page-head").getByRole("link", { name: "Log time" });
  await expect(action).toBeVisible();
  const box = (await action.boundingBox())!;
  const x = box.x + box.width - 4;
  const y = box.y + box.height / 2;
  expect(
    await action.evaluate((link, point) => link.contains(document.elementFromPoint(...point)), [
      x,
      y,
    ] as const),
  ).toBe(true);
  await page.locator("#open-menu").tap();
  await expect(navigation(page)).toBeVisible();
  const panel = (await page.locator("#server-menu aside").boundingBox())!;
  expect(x).toBeGreaterThan(panel.x + panel.width);
  await workspaceSwitch(page).tap();
  await expect(page.locator("details[open]")).toBeVisible();
  await page.touchscreen.tap(x, y);
  await expect(page.locator("details[open]")).toHaveCount(0);
  await expect(navigation(page)).toBeVisible();
  await expect(page).toHaveURL("/app");
  await page.touchscreen.tap(x, y);
  await expect(navigation(page)).toBeHidden();
  await expect(page).toHaveURL("/app");
  await page.setViewportSize({ width: 390, height: 700 });
}

test.describe("navigation during hydration", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 700 } });
  test("mouse and touch releases select the original switch link", async ({ page }) => {
    await signUp(page, E2E_USERS.shellHandover);
    await seedWorkspacePageTeams("shellHandover", "Studio", 20);
    const session = await page.context().newCDPSession(page);
    for (const touch of [false, true]) {
      for (const [name, path] of [
        ["Team invitations", "/app/teams/invitations"],
        ["Create Team", "/app/teams?help=team-workspaces"],
      ] as const) {
        const release = await holdScripts(page);
        const choices = page.locator("details[open]");
        const link = choices.getByRole("link", { name });
        try {
          await page.locator("#open-menu").tap();
          await workspaceSwitch(page).tap();
          await link.focus();
          const before = await link.elementHandle();
          const box = (await link.boundingBox())!;
          const x = box.x + box.width / 2;
          const y = box.y + box.height / 2;
          if (touch)
            await session.send("Input.dispatchTouchEvent", {
              type: "touchStart",
              touchPoints: [{ x, y }],
            });
          else {
            await page.mouse.move(x, y);
            await page.mouse.down();
          }
          release();
          await expect(choices.getByRole("link", { name: /Team · Owner/ })).toHaveCount(20);
          await expect(page.locator("next-route-announcer")).toHaveJSProperty("inert", true);
          expect(await before.evaluate((node) => node === document.activeElement)).toBe(true);
          expect(await link.boundingBox()).toEqual(box);
          if (touch)
            await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          else await page.mouse.up();
          await expect(page).toHaveURL(path);
          await expect(navigation(page)).toBeHidden();
          await expect(page.locator("html")).not.toHaveCSS("overflow", "hidden");
        } finally {
          release();
          await page.unrouteAll({ behavior: "wait" });
        }
      }
    }
  });

  test("the backdrop consumes a tap over the page action with scripts pending, ready or off", async ({
    page,
    browser,
  }) => {
    await signUp(page, E2E_USERS.shellBackdrop);
    const release = await holdScripts(page);
    try {
      await dismissOverAction(page);
    } finally {
      release();
    }
    await expect(page.locator("#feedback-trigger")).toBeEnabled();
    await dismissOverAction(page);
    const off = await browser.newPage({
      baseURL: BASE_URL,
      storageState: await page.context().storageState(),
      hasTouch: true,
      javaScriptEnabled: false,
      viewport: { width: 390, height: 700 },
    });
    try {
      await off.goto("/app");
      await dismissOverAction(off);
    } finally {
      await off.close();
    }
    await page.unrouteAll({ behavior: "wait" });
    const hydrateWide = await holdScripts(page);
    try {
      await page.locator("#open-menu").tap();
      await workspaceSwitch(page).tap();
      await page.setViewportSize({ width: 1024, height: 700 });
      await expect(page.locator("html")).not.toHaveCSS("overflow", "hidden");
    } finally {
      hydrateWide();
    }
    await expect(page.locator("#feedback-trigger")).toBeEnabled();
    await expect(page.locator(":popover-open,details[open]")).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 700 });
    await page.addInitScript(() => {
      const match = window.matchMedia.bind(window);
      const media = match("(width < 64rem)");
      window.matchMedia = (query) => (query === media.media ? media : match(query));
    });
    await page.goto("/app/settings");
    for (const action of ["resize", "restore", "back", "previous page"]) {
      if (action === "back") await page.evaluate(() => history.pushState(null, "", "#menu"));
      await page.locator("#open-menu").tap();
      await workspaceSwitch(page).tap();
      await expect(page.locator("details[open]")).toBeVisible();
      if (action === "resize") {
        await page.setViewportSize({ width: 1024, height: 700 });
        await expect(navigation(page)).toBeVisible();
        await expect(page.locator("details[open]")).toHaveCount(0);
        await page.setViewportSize({ width: 390, height: 700 });
        await page.locator("#open-menu").press("Enter");
        // Deliver the narrow breakpoint notification after the key press.
        await page.evaluate(() => {
          const media = matchMedia("(width < 64rem)");
          media.dispatchEvent(new MediaQueryListEvent("change", { matches: true }));
        });
        await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
        await page.keyboard.press("Escape");
      } else if (action === "restore") {
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow")));
        await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
        await page.evaluate(() =>
          window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
        );
        await expect(page.locator("#open-menu")).toBeFocused();
      } else {
        await page.goBack();
        await expect(page).toHaveURL(action === "back" ? "/app/settings" : "/app");
      }
      await expect(navigation(page)).toBeHidden();
      await expect(page.locator("[inert], [aria-modal=true]")).toHaveCount(0);
      await expect(page.locator(":popover-open,details[open]")).toHaveCount(0);
      await expect(page.locator("html")).not.toHaveCSS("overflow", "hidden");
    }
  });

  test("navigation stays in the page without popover support", async ({ page }) => {
    await signUp(page, E2E_USERS.shellFallback);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.name));
    const noApi = await page.addInitScript(() => {
      for (const method of ["showPopover", "hidePopover", "togglePopover", "popover"])
        Reflect.deleteProperty(HTMLElement.prototype, method);
      Reflect.deleteProperty(Element.prototype, "checkVisibility");
    });
    await page.addInitScript(() => {
      const matches = Element.prototype.matches;
      Reflect.set(Element.prototype, "matches", function (this: Element, selector: string) {
        if (selector.includes(":popover-open"))
          throw new DOMException("Unsupported selector", "SyntaxError");
        return matches.call(this, selector);
      });
    });
    // Make Chromium reject the selector in @supports, as an older CSS parser does.
    await page.route("**/*.css*", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text()).replaceAll(":popover-open", ":unknown-popover-state"),
      });
    });
    await page.goto("/app");
    await expect(page.locator("#feedback-trigger")).toBeEnabled();
    await expect(page.locator("#open-menu")).toBeHidden();
    await expect(navigation(page)).toBeVisible();
    await scanFrame(page, "inline navigation");
    await expect(page.getByRole("button", { name: /^Choose month/ })).toHaveCount(0);
    for (const [region, unit, value, previous] of [
      ["Daily activity", "day", "2024-06-15", "2024-06-14"],
      ["Work activity", "month", "2024-06", "2024-05"],
    ] as const) {
      const card = page.getByRole("region", { name: region });
      const field = card.getByLabel("Activity " + unit);
      await field.fill(value);
      await card.getByRole("button", { name: "Previous " + unit }).click();
      await expect(field).toHaveValue(previous);
      await card.getByRole("button", { name: "Next " + unit }).click();
      await expect(field).toHaveValue(value);
    }
    await navigation(page).getByRole("link", { name: "Projects" }).click();
    await expect(page).toHaveURL(/\/projects$/);
    await expect(navigation(page)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Something went wrong" })).toHaveCount(0);
    // A browser can expose the methods but reject the selector.
    await noApi.dispose();
    await page.addInitScript(() => {
      const supports = CSS.supports;
      Reflect.set(
        CSS,
        "supports",
        (...args: string[]) =>
          args[0] !== "selector(:popover-open)" && Reflect.apply(supports, CSS, args),
      );
    });
    await page.goto("/app");
    await expect(page.getByLabel("Activity month")).toBeVisible();
    await expect(page.locator("#month-picker")).toHaveCSS("position", "static");
    expect(errors).toEqual([]);
  });
});

async function hideArrivalHeading(page: Page) {
  await page.addInitScript(() => {
    const id = new URLSearchParams(location.search).get("help");
    if (!id) return;
    const observer = new MutationObserver(() => {
      const target = document.getElementById(id);
      if (target) {
        target.parentElement!.hidden = true;
        observer.disconnect();
      }
    });
    observer.observe(document, { subtree: true, childList: true });
  });
}

test("streamed headings wait for visibility and respect later input", async ({ page }) => {
  await signUp(page, E2E_USERS.shellFocus);
  await hideArrivalHeading(page);
  const trigger = page.locator("#open-menu");
  const menu = page.getByRole("dialog", { name: "Navigation" });
  for (const width of [1280, 390]) {
    const narrow = width === 390;
    await page.setViewportSize({ width, height: 820 });
    for (const id of ["team-workspaces", "get-started"]) {
      const target = page.locator("#" + id);
      for (const cancel of [false, true]) {
        await page.goto("/app");
        await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
        if (narrow) await trigger.click();
        if (id === "team-workspaces") await workspaceSwitch(page).click();
        else await page.locator("#menu-get-started").click();
        const link = page.locator("aside").getByRole("link", {
          name: id === "team-workspaces" ? "Create Team" : "Get started",
          exact: true,
        });
        await link.click();
        await expect(page).toHaveURL(
          (id === "team-workspaces" ? "/app/teams" : "/app") + "?help=" + id,
        );
        await expect(target).toBeAttached();
        await expect(target).toBeHidden();
        await expect(page.locator("#feedback-trigger")).toBeEnabled();
        await expect(menu).toBeHidden();
        if (cancel) {
          if (narrow) await trigger.click();
          await workspaceSwitch(page).focus();
        }
        await target.evaluate((heading) => (heading.parentElement!.hidden = false));
        await expect(target).toBeVisible();
        if (cancel) {
          await expect(workspaceSwitch(page)).toBeFocused();
          if (narrow) await expect(menu).toBeVisible();
        } else {
          await expect(target).toBeFocused();
          await expect(target).toBeInViewport();
          await expect(menu).toBeHidden();
        }
      }
    }
  }
});

test("a later action cancels focus on arrival from Projects", async ({ page }) => {
  await signUp(page, E2E_USERS.shellArrival);
  const projects = (await navigation(page)
    .getByRole("link", { name: "Projects" })
    .getAttribute("href"))!;
  await hideArrivalHeading(page);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await page.goto(projects);
    const open = page.locator("#open-menu");
    if (width === 390) await open.click();
    await workspaceSwitch(page).click();
    await page.getByRole("link", { name: "Create Team" }).click();
    await expect(page).toHaveURL("/app/teams?help=team-workspaces");
    const target = page.locator("#team-workspaces");
    await expect(target).toBeAttached();
    await expect(target).toBeHidden();
    // The test hides the card until after the next keyboard action.
    await expect(
      page.locator('main button[type="submit"]').filter({ hasText: "Create team workspace" }),
    ).toBeEnabled();
    if (width === 390) await open.press("Enter");
    await workspaceSwitch(page).press("Enter");
    await expect(page.locator("details[open]")).toBeVisible();
    await target.evaluate((heading) => (heading.parentElement!.hidden = false));
    await expect(target).toBeVisible();
    await expect(workspaceSwitch(page)).toBeFocused();
    await expect(page.locator("details[open]")).toBeVisible();
  }
});

test.describe("paging the workspace switch", () => {
  test.use({ hasTouch: true });
  test("a press keeps its Team across the next response", async ({ page }) => {
    await signUp(page, E2E_USERS.shellPaging);
    await seedWorkspacePageTeams("shellPaging", "Collection", 45);
    let requests = 0;
    page.on("request", (request) => {
      if (request.url().includes("/api/v1/workspaces?")) requests++;
    });
    const session = await page.context().newCDPSession(page);
    const list = page.locator("details[open] > div");
    const more = list.getByRole("button", { name: "More Teams" });
    const touchAt = (type: "touchStart" | "touchMove" | "touchEnd", x?: number, y?: number) =>
      session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: x === undefined ? [] : [{ x, y: y! }],
      });
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 820 });
      for (const mode of ["touch", "mouse", "keyboard"]) {
        for (const scenario of ["edge", "scroll", "last", "loading"]) {
          const scroll = scenario === "scroll";
          const last = scenario === "last";
          await page.goto("/app/settings");
          if (width === 390) await page.locator("#open-menu").click();
          await workspaceSwitch(page).click();
          // The last response replaces the button with text.
          if (last) {
            await more.scrollIntoViewIfNeeded();
            const top = await list.evaluate((el) => el.scrollTop);
            if (mode === "touch") await more.tap();
            else await more.click();
            await expect(list.locator("a[id]")).toHaveCount(40);
            expect(await list.evaluate((el) => el.scrollTop)).toBe(top);
            await expect(list.locator("a[id]").nth(20)).not.toBeFocused();
          }
          let release!: () => void;
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          await page.route(
            /\/api\/v1\/workspaces\?.*cursor=/,
            async (route) => {
              const response = await route.fetch();
              await gate;
              await route.fulfill({ response });
            },
            { times: 1 },
          );
          try {
            await more.scrollIntoViewIfNeeded();
            if (mode === "touch") await more.tap();
            else if (mode === "mouse") await more.click();
            else await more.press("Enter");
            await expect(list.getByRole("button", { name: "Loading…" })).toBeVisible();
            const bottom = await list.evaluate((el) => el.scrollTop);
            if (scenario === "loading") {
              const loading = list.getByRole("button", { name: "Loading…" });
              const box = (await loading.boundingBox())!;
              const x = box.x + 35,
                y = box.y + 10;
              if (mode === "mouse") {
                await page.mouse.move(x, y);
                await page.mouse.down();
              } else await touchAt("touchStart", x, y);
              await expect(loading).toBeVisible();
              expect(await loading.boundingBox()).toEqual(box);
              const count = requests;
              release();
              await expect(list.locator("a[id]")).toHaveCount(40);
              expect(await list.evaluate((el) => el.scrollTop)).toBe(bottom);
              if (mode === "mouse") await page.mouse.up();
              else await touchAt("touchEnd");
              await expect(list.locator("a[id]")).toHaveCount(40);
              await expect(page).toHaveURL("/app/settings");
              expect(requests).toBe(count);
              continue;
            }
            if (scroll) {
              const box = (await list.boundingBox())!;
              const x = box.x + 60,
                y = box.y + 55;
              if (mode === "touch") {
                await touchAt("touchStart", x, y);
                for (const dy of [20, 40, 60, 80, 100]) await touchAt("touchMove", x, y + dy);
                await page.waitForTimeout(150);
                await touchAt("touchEnd");
              } else {
                await page.mouse.move(x, y);
                await page.mouse.wheel(0, -90);
              }
              await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeLessThan(bottom);
            }
            if (mode === "keyboard" && scenario === "edge") {
              // Use the wheel so that the switch can distinguish input from a layout change.
              await list.hover();
              await page.mouse.wheel(0, -10);
              await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(bottom - 10);
            }
            const link = list.getByRole("link", {
              name: "Collection " + (scroll ? 16 : last ? 39 : 19) + " Team · Owner",
              exact: true,
            });
            const href = (await link.getAttribute("href"))!;
            const box = (await link.boundingBox())!;
            const x = box.x + 45,
              y = box.y + box.height - 3;
            const top = await list.evaluate((el) => el.scrollTop);
            const hit = () =>
              page.evaluate(
                ([x, y]) => document.elementFromPoint(x!, y!)?.closest("a")?.getAttribute("href"),
                [x, y],
              );
            expect(await hit()).toBe(href);
            if (mode === "touch") await touchAt("touchStart", x, y);
            else {
              await page.mouse.move(x, y);
              if (mode === "keyboard") {
                if (last) await page.keyboard.press("ArrowLeft");
              } else await page.mouse.down();
            }
            release();
            await expect(list.locator("a[id]")).toHaveCount(last ? 45 : 40);
            expect(await list.evaluate((el) => el.scrollTop)).toBe(top);
            expect(await link.boundingBox()).toEqual(box);
            expect(await hit()).toBe(href);
            if (mode === "touch") await touchAt("touchEnd");
            else if (mode === "keyboard") continue;
            else await page.mouse.up();
            await expect(page).toHaveURL(href);
          } finally {
            release();
          }
        }
      }
    }
  });
});

test("the switch keeps focus through document completion", async ({ page }) => {
  await signUp(page, E2E_USERS.shellStream);
  const projects = (await navigation(page)
    .getByRole("link", { name: "Projects" })
    .getAttribute("href"))!;
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 820 });
    for (const id of ["team-workspaces", "get-started"]) {
      await page.goto(projects);
      await expect(page.locator("main")).toBeVisible();
      const open = page.locator("#open-menu");
      if (width === 390) await open.click();
      if (id === "team-workspaces") await workspaceSwitch(page).click();
      else await page.locator("#menu-get-started").click();
      const link = page.locator("aside").getByRole("link", {
        name: id === "team-workspaces" ? "Create Team" : "Get started",
        exact: true,
      });
      await withDelayedPage(
        async () => {
          await link.click({ noWaitAfter: true });
          await page.waitForURL(
            (id === "team-workspaces" ? "/app/teams" : "/app") + "?help=" + id,
            { waitUntil: "commit" },
          );
          await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
          if (width === 390) {
            await open.press("Enter");
            await page.keyboard.press("Tab");
            await page.keyboard.press("Tab");
            await page.keyboard.press("Tab");
          } else await workspaceSwitch(page).focus();
          await expect(workspaceSwitch(page)).toBeFocused();
          expect(await page.evaluate(() => document.readyState)).toBe("loading");
        },
        id === "team-workspaces" ? "UserPreferences" : "Project",
      );
      await page.waitForLoadState("load");
      await expect(page.locator("#" + id)).toBeVisible();
      await expect(workspaceSwitch(page)).toBeFocused();
      if (width === 390)
        await expect(page.getByRole("dialog", { name: "Navigation" })).toBeVisible();
    }
  }
});

test("Help opens the checklist before saving and never redirects a later edit", async ({
  page,
}) => {
  const user = E2E_USERS.shellHelp;
  await signUp(page, user);
  await setE2ePlatformRole("ADMIN", user.email);
  const feedback = await page.request.post("/api/v1/feedback", {
    headers,
    data: { category: "BUG", message: "Check navigation" },
  });
  expect(feedback.status()).toBe(201);
  const detail = "/admin/feedback/" + (await feedback.json()).data.id;
  const preference = "/api/v1/account/onboarding";
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 820 });
    expect((await page.request.patch(preference, { headers, data: { hidden: true } })).ok()).toBe(
      true,
    );
    await page.goto(detail);
    if (width === 390) await page.locator("#open-menu").click();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "**" + preference,
      async (route) => {
        const response = await route.fetch();
        await pending;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    try {
      const request = page.waitForRequest(preference);
      await page.locator("#menu-get-started").click();
      await page.getByRole("link", { name: "Get started", exact: true }).click();
      await expect(page).toHaveURL("/app?help=get-started");
      await expect(page.locator("#get-started")).toBeFocused();
      const patch = await request;
      expect(patch.method()).toBe("PATCH");
      expect(patch.postDataJSON()).toEqual({ hidden: false });
      await expect(page.getByRole("button", { name: "Hide checklist" })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      if (width === 1280) await scanFrame(page, "Help");
      await page.goto(detail);
      await page.getByLabel("Admin note").fill("Unsaved text");
    } finally {
      release();
      await page.unrouteAll({ behavior: "wait" });
    }
    await expect(page).toHaveURL(detail);
    await expect(page.getByLabel("Admin note")).toHaveValue("Unsaved text");
  }
  expect((await page.request.patch(preference, { headers, data: { hidden: true } })).ok()).toBe(
    true,
  );
  for (const query of ["help=main-content", "help=team-workspaces&help=get-started"]) {
    await page.goto("/app?" + query);
    await expect(page.getByRole("heading", { level: 1, name: "Overview" })).toBeVisible();
    await expect(page.locator("#get-started")).toHaveCount(0);
    await expect(page.locator("body")).toBeFocused();
  }
  await page.route("**" + preference, (route) => route.abort());
  await page.goto("/app?help=get-started");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    "Could not confirm your checklist preference. Reload to try again.",
  );
  await expect(page.locator("#get-started")).toBeFocused();
  await expect(page.getByRole("button", { name: "Hide checklist" })).toBeEnabled();
});

test("the first switch has one Personal link while the workspace is repaired", async ({ page }) => {
  await signUp(page, E2E_USERS.shellRepair);
  await seedWorkspacePageTeams("shellRepair", "Studio", 1);
  await page.goto("/beta");
  await removePersonalWorkspace();
  await page.goto("/app/settings");
  await workspaceSwitch(page).click();
  const choices = page.locator("details[open]");
  await expect(choices.getByRole("link", { name: /Studio 1/ })).toBeVisible();
  const personal = choices.getByRole("link", { name: "Personal", exact: true });
  await expect(personal).toHaveCount(1);
  await expect(choices.getByRole("link").first()).toHaveText("Personal");
  await expect(personal).toHaveAttribute("href", "/app");
  await personal.click();
  await expect(page).toHaveURL("/app");
  await workspaceSwitch(page).click();
  await expect(choices.getByRole("link", { name: /Studio 1/ })).toBeVisible();
  await expect(personal).toHaveCount(1);
});

test("the open switch blocks pointer input on the skip link but keeps Enter before scripts start", async ({
  page,
  browser,
}) => {
  await signUp(page, E2E_USERS.shellSkip);
  // The admin page renders the focus target even without scripts.
  await setE2ePlatformRole("ADMIN", E2E_USERS.shellSkip.email);
  const address = "/admin";
  for (const javaScriptEnabled of [true, false]) {
    const tab = await browser.newPage({
      baseURL: BASE_URL,
      storageState: await page.context().storageState(),
      hasTouch: true,
      javaScriptEnabled,
      viewport: { width: 1280, height: 820 },
    });
    const release = javaScriptEnabled ? await delayScripts(tab, address) : undefined;
    try {
      if (!javaScriptEnabled) await tab.goto(address);
      const skip = tab.getByRole("link", { name: "Skip to main content" });
      const open = tab.locator(".workspace-menu[open]");
      for (const input of ["mouse", "touch", "keyboard"]) {
        await workspaceSwitch(tab).click();
        await expect(open).toBeVisible();
        await tab.keyboard.press("Shift+Tab");
        await tab.keyboard.press("Shift+Tab");
        await tab.keyboard.press("Shift+Tab");
        await expect(skip).toBeFocused();
        await expect(skip).toBeInViewport();
        if (input === "keyboard") {
          await tab.keyboard.press("Enter");
          await expect(tab).toHaveURL(address + "#main-content");
          await expect(tab.locator("#main-content")).toBeFocused();
        } else {
          const { x, y, width, height } = (await skip.boundingBox())!;
          if (input === "touch") await tab.touchscreen.tap(x + width / 2, y + height / 2);
          else await tab.mouse.click(x + width / 2, y + height / 2);
          await expect(open).toHaveCount(0);
          await expect(tab).toHaveURL(address);
        }
      }
      if (!javaScriptEnabled) {
        await tab.setViewportSize({ width: 390, height: 820 });
        await tab.goto(address);
        await tab.locator("#open-menu").click();
        await workspaceSwitch(tab).click();
        await expect(open).toBeVisible();
        await tab.keyboard.press("Escape");
        await expect(open).toBeHidden();
        await tab.keyboard.press("Shift+Tab");
        await expect(skip).toBeFocused();
        await expect(skip).toHaveCSS("pointer-events", "auto");
        await skip.click();
        await expect(tab).toHaveURL(address + "#main-content");
        await expect(tab.locator("#main-content")).toBeFocused();
      }
    } finally {
      release?.();
      await tab.close();
    }
  }
});

test("Settings keeps one skip target during loading and on the complete page", async ({ page }) => {
  await signUp(page, E2E_USERS.shellSettings);
  const scripts = await page.context().newCDPSession(page);
  const download = page.getByRole("link", { name: "Download personal export" });
  for (const disabled of [true, false]) {
    await scripts.send("Emulation.setScriptExecutionDisabled", { value: disabled });
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 820 });
      await page.goto("/app/settings?tab=data");
      if (disabled) await expect(download).toBeHidden();
      else await expect(download).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator("#main-content")).toHaveCount(1);
      await expect(page.getByRole("main")).toBeFocused();
      await expect(page.getByRole("main")).toBeInViewport();
    }
    // Axe needs timers. Enable them only after the browser has skipped the app scripts.
    await scripts.send("Emulation.setScriptExecutionDisabled", { value: false });
    await scanFrame(page, "Settings");
    if (disabled) await expect(download).toBeHidden();
  }
});
