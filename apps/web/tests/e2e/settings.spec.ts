import { menuItem } from "./support/frame";
import { openPersonal } from "./support/overview";
import { changeProjectState } from "./support/new-project";
import { controlDeadline } from "./support/deadline";
import { newProject, openCreatedProject } from "./support/new-project";
import type { Page, Route } from "@playwright/test";
import { BASE_URL, E2E_PASSWORD, E2E_USERS } from "./support/env";
import {
  capturedMail,
  deleteCapturedMail,
  expect,
  expectNoHorizontalScroll,
  expectPageCsp,
  signIn,
  signUp,
  test,
  SESSION_COOKIE,
} from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import {
  deleteE2eUsers,
  prepareSettingsMember,
  withTestDatabase,
  setSettingsTokenLimit,
  seedWorkspacePageTeams,
  setE2ePlatformRole,
} from "./support/test-db";

const root = "/app/settings";
const integrations = root + "?tab=integrations";
const security = root + "?tab=security";
const preferences = root + "?tab=preferences";
const me = "/api/v1/me";
const changeEndpoint = "/api/v1/account/password";
const sessions = "/api/v1/account/sessions/revoke-others";
const nextPassword = E2E_PASSWORD + "-replacement";
const button = (page: Page, name: string) =>
  page.getByRole("main").getByRole("button", { name, exact: true });
const confirm = (page: Page, name: string) =>
  page.getByRole("dialog").getByRole("button", { name, exact: true });

async function refuse(page: Page, path: string, status = 403) {
  await page.route(
    BASE_URL + path,
    (route) => route.fulfill({ status, json: { error: { message: "Private detail" } } }),
    { times: 1 },
  );
}

async function checkSwitchContrast(page: Page) {
  for (const checked of [true, false]) {
    const track = page.getByRole("switch", { checked }).first();
    await expect(track).toBeEnabled();
    const ratio = await track.evaluate((element) => {
      function luminance(node: Element) {
        const color = getComputedStyle(node).backgroundColor;
        const channels = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
        if (!channels) throw new Error("Expected an opaque switch color: " + color);
        const [r, g, b] = channels.slice(1).map((value) => {
          const c = Number(value) / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      }
      const thumb = luminance(element.querySelector("span")!);
      const track = luminance(element);
      return (Math.max(thumb, track) + 0.05) / (Math.min(thumb, track) + 0.05);
    });
    expect(ratio, "switch thumb contrast, checked=" + checked).toBeGreaterThanOrEqual(3);
  }
}

test("all tabs support reading without scripts, both themes, and a narrow screen", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(120000);
  await signUp(page, E2E_USERS.settingsTabs);
  const off = await browser.newPage({
    baseURL: BASE_URL,
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  });
  const tabs = [
    ["Account", "Member since"],
    ["Preferences", "Existing amounts keep their original currency."],
    ["Security", "Sign out other sessions"],
    ["Integrations", "No CLI tokens."],
    ["Billing", "Free plan"],
    ["Data and privacy", "Workspace export"],
  ] as const;
  try {
    await off.goto(root);
    for (const [name, text] of tabs) {
      await off
        .getByRole("navigation", { name: "Settings", exact: true })
        .getByRole("link", { name, exact: true })
        .click();
      await expect(off.getByRole("main").getByText(text, { exact: true })).toBeVisible();
      await expect(off.getByRole("main").locator("a[aria-current=page]")).toHaveText(name);
    }
  } finally {
    await off.close();
  }
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const [name] of tabs) {
      const url = name === "Account" ? root : root + "?tab=" + name.toLowerCase().split(" ")[0];
      await page.setViewportSize({ width: 1440, height: 940 });
      await expectPageCsp(page, await page.goto(url));
      await expect(page).toHaveTitle("Settings · DevAxis");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
      await expect(
        page.getByRole("navigation", { name: "Settings", exact: true }).getByRole("link"),
      ).toHaveText(tabs.map(([label]) => label));
      await expect(page.locator("main a[aria-current=page]")).toHaveText(name);
      await expect(await menuItem(page, "Send feedback")).toBeVisible();
      await page.keyboard.press("Escape");
      await page.evaluate(() => document.fonts.ready.then(() => true));
      if (name === "Preferences") await checkSwitchContrast(page);
      await page.screenshot({
        path: info.outputPath(name.toLowerCase() + "-" + colorScheme + ".png"),
        fullPage: true,
      });
      await page.setViewportSize({ width: 360, height: 800 });
      await expectNoHorizontalScroll(page);
      expect(await scanAccessibility(page)).toEqual([]);
    }
  }
  await seedWorkspacePageTeams("settingsTabs", "Export Team");
  await page.goto(root + "?tab=data");
  await page.getByRole("link", { name: "Next workspace page" }).click();
  await expect(page).toHaveURL(/tab=data&cursor=.+/);
  const cursor = new URL(page.url()).searchParams.get("cursor");
  await page.goto(root + "?cursor=" + cursor);
  await expect(page.locator("main a[aria-current=page]")).toHaveText("Data and privacy");
  await expect(page.getByRole("list", { name: "Workspaces for export" })).toContainText(
    "Export Team 1",
  );
  await expect(page.getByRole("link", { name: "First workspace page" })).toHaveAttribute(
    "href",
    root + "?tab=data",
  );
});

test("a Team Member without a workspace sees Settings and only authorized export links", async ({
  page,
  browser,
}) => {
  const owner = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(owner, E2E_USERS.settingsOwner);
    await seedWorkspacePageTeams("settingsOwner", "Studio", 1);
    await signUp(page, E2E_USERS.settingsMember);
    await page.goto("/beta");
    await prepareSettingsMember();
    await page.goto(integrations);
    await expect(
      page.getByText("You need a Personal workspace to use CLI tokens and Herdr devices."),
    ).toBeVisible();
    await expect(button(page, "Create token")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open devices" })).toHaveCount(0);
    await page.goto(preferences);
    await expect(page.getByRole("switch")).toHaveCount(4);
    await page.getByRole("link", { name: "Data and privacy", exact: true }).click();
    await expect(page.getByRole("link", { name: "Download personal export" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Workspaces for export" })).not.toContainText(
      "Studio",
    );
    await expect(
      page.getByRole("link", { name: "View your submissions and their status" }),
    ).toHaveAttribute("href", root + "/feedback");
    await expect(page.getByText("The Owner can export this workspace.")).toBeVisible();
    for (const [text, path] of [
      ["Team members", "team"],
      ["Team sharing", "team/sharing"],
    ] as const) {
      const link = page.getByRole("main").getByRole("link", { name: text });
      await expect(link).toHaveAttribute("href", new RegExp("/" + path + "$"));
      await link.click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Team");
      await expect(
        page.getByRole("navigation", { name: "Team views" }).locator("[aria-current]"),
      ).toHaveText(path === "team" ? "Members" : "Sharing");
      await page.goBack();
    }
    await page.getByRole("link", { name: "Billing", exact: true }).click();
    await expect(page.getByRole("link", { name: "Platform administration" })).toHaveCount(0);
    await setE2ePlatformRole("ADMIN", E2E_USERS.settingsMember.email);
    await page.reload();
    await expect(page.getByRole("link", { name: "Platform administration" })).toHaveAttribute(
      "href",
      "/admin",
    );
  } finally {
    await owner.close();
  }
});

test("display name uses the saved value and email verification follows the server", async ({
  page,
}) => {
  const user = E2E_USERS.settingsProfile;
  await signUp(page, user);
  const load = page.waitForResponse(me);
  await page.goto(root);
  await load;
  const main = page.getByRole("main");
  const name = main.getByLabel("Display name");
  const save = button(page, "Save changes");
  await expect(main.getByLabel("Email address")).toHaveValue(user.email);
  await expect(main.getByLabel("Email address")).toHaveAttribute("readonly", "");
  await expect(main.locator("time")).toHaveText(
    (await (await page.request.get(me)).json()).data.user.createdAt.slice(0, 10),
  );
  await name.fill(" ");
  await expect(save).toBeDisabled();
  page.once("dialog", (dialog) => dialog.accept());
  await button(page, "Cancel").click();
  await expect(name).toHaveValue(user.name);
  await name.fill("x".repeat(201));
  await save.click();
  await expect(main.getByText(/Use 1 to 200/)).toBeVisible();
  await name.fill("  Casey Lane  ");
  await name.press("Enter");
  await expect(name).toHaveValue("Casey Lane");
  await expect(main.getByText("Display name saved.")).toBeVisible();
  await expect(page.locator("aside .sidebar-profile")).toContainText("Casey Lane");
  await expect(main.getByText("Not verified", { exact: true })).toBeVisible();
  const send = button(page, "Send verification code");
  await refuse(page, "/api/v1/account/email-verification", 409);
  await send.click();
  await expect(main.getByText(/Wait one minute/)).toBeVisible();
  await deleteCapturedMail("invitation", user.email);
  await send.click();
  await expect(main.getByText(/Code sent/)).toBeVisible();
  const code = main.getByLabel("Verification code", { exact: true });
  await expect(code).toBeFocused();
  await code.fill("0".repeat(32));
  await button(page, "Verify email").click();
  await expect(main.getByText(/invalid or expired/)).toBeVisible();
  await code.fill(await capturedMail("invitation", user.email));
  await button(page, "Verify email").click();
  await expect(main.getByText("Verified", { exact: true })).toBeVisible();
  await expect(send).toHaveCount(0);
  await expect(main.getByRole("status").filter({ hasText: "Verified" })).toBeFocused();
  await page.reload();
  await expect(name).toHaveValue("Casey Lane");
  await expect(main.getByText("Verified", { exact: true })).toBeVisible();
});

test("keyboard changes the theme immediately and reload uses the saved HTML theme", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsPreferences);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(root);
  await page.getByRole("link", { name: "Preferences", exact: true }).press("Enter");
  const main = page.getByRole("main");
  const html = page.locator("html");
  await expect(button(page, "System")).toHaveAttribute("aria-pressed", "true");
  await expect(main.getByText("Notifications appear only inside DevAxis.")).toBeVisible();
  const route = me + "/preferences";
  await page.route(
    BASE_URL + route,
    async (request) => {
      await expect(button(page, "Dark")).toBeDisabled();
      await expect(main.getByRole("status")).toHaveText("Saving…");
      await request.fulfill({ status: 403, json: {} });
    },
    { times: 1 },
  );
  await button(page, "Dark").press("Enter");
  await expect(main.getByRole("alert")).toHaveText("You cannot make this change.");
  await expect(html).not.toHaveAttribute("data-theme");
  await expect(button(page, "Dark")).toBeFocused();
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) documents.push(request.url());
  });
  await page.keyboard.press("Space");
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(14, 14, 20)");
  expect(documents).toEqual([]);
  expect(await (await page.reload())!.text()).toMatch(/<html [^>]*data-theme="dark"/);
  await expect(button(page, "Light")).toBeEnabled();
  await button(page, "Light").press("Enter");
  await expect(html).toHaveAttribute("data-theme", "light");
  await button(page, "System").press("Enter");
  await expect(html).not.toHaveAttribute("data-theme");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(14, 14, 20)");
  for (const [label, value] of [
    ["Time zone", "Europe/Sofia"],
    ["Default currency", "USD"],
  ] as const) {
    const select = main.getByRole("combobox", { name: label });
    const old = await select.inputValue();
    await refuse(page, route, 400);
    await select.selectOption(value);
    await expect(main.getByRole("alert")).toHaveText("Choose a different value and try again.");
    await expect(select).toHaveValue(old);
    await select.selectOption(value);
    await expect(main.getByRole("status")).toHaveText(label + " saved.");
    await expect(select).toHaveValue(value);
  }
  const switches = [
    ["Show checklist", true],
    ["Needs attention", true],
    ["Verified errors", true],
    ["Finished turns", false],
  ] as const;
  for (const [label, initial] of switches) {
    const toggle = main.getByRole("switch", { name: label });
    await expect(toggle).toHaveAttribute("aria-checked", String(initial));
    await refuse(
      page,
      "/api/v1/account/" + (label === "Show checklist" ? "onboarding" : "herdr-alerts"),
    );
    await toggle.press("Space");
    await expect(main.getByRole("alert")).toHaveText("You cannot make this change.");
    await expect(toggle).toHaveAttribute("aria-checked", String(initial));
    await toggle.press("Space");
    await expect(toggle).toHaveAttribute("aria-checked", String(!initial));
    await expect(toggle).toBeFocused();
  }
  await page.reload();
  await expect(html).not.toHaveAttribute("data-theme");
  await expect(main.getByLabel("Time zone")).toHaveValue("Europe/Sofia");
  await expect(main.getByLabel("Default currency")).toHaveValue("USD");
  for (const [label, initial] of switches)
    await expect(main.getByRole("switch", { name: label })).toHaveAttribute(
      "aria-checked",
      String(!initial),
    );
});

async function openSecurity(page: Page) {
  const initial = page.waitForResponse(me);
  await page.goto(security);
  expect((await initial).status()).toBe(200);
}
async function secondSession(page: Page, email: string) {
  await page.goto("/sign-in");
  await signIn(page, email);
  await expect(page).toHaveURL("/app");
  expect((await page.request.get(me)).status()).toBe(200);
}
async function fillPassword(page: Page, current = E2E_PASSWORD) {
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Current password").fill(current);
  await dialog.getByLabel("New password", { exact: true }).fill(nextPassword);
  await dialog.getByLabel("Confirm new password").fill(nextPassword);
}
const change = "Change password";
const confirmedText = "Password changed. Use your new password the next time you sign in.";
const unknownText =
  "We could not confirm the change. When you sign in, try the new password first, then the previous one.";
const sessionText = "Your session ended. Sign in again to continue.";
const result = (page: Page, title = change) =>
  page
    .getByRole("heading", { name: title, exact: true, level: 3 })
    .locator("../../..")
    .getByRole("status");

test("keyboard password dialog clears entries, reports refusals and ends the second browser session", async ({
  page,
  browser,
}) => {
  const user = E2E_USERS.settingsPassword;
  await signUp(page, user);
  const other = await browser.newPage({ baseURL: BASE_URL });
  try {
    await secondSession(other, user.email);
    await openSecurity(page);
    await page.setViewportSize({ width: 360, height: 740 });
    const open = button(page, change);
    const dialog = page.getByRole("dialog", { name: change });
    await open.press("Enter");
    const current = dialog.getByLabel("Current password");
    await expect(current).toBeFocused();
    await expect(current).toHaveAttribute("autocomplete", "current-password");
    await expect(dialog.locator('input[autocomplete="new-password"]')).toHaveCount(2);
    await expect(dialog).toContainText("All other sessions end.");
    await expectNoHorizontalScroll(page);
    expect(await scanAccessibility(page)).toEqual([]);
    await fillPassword(page);
    const devices = dialog.getByRole("checkbox");
    await expect(devices).not.toBeChecked();
    await devices.press("Space");
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
    await expect(page.locator("input[type=password]")).toHaveCount(0);
    await open.press("Enter");
    await expect(devices).not.toBeChecked();
    await expect(current).toHaveValue("");
    const submit = confirm(page, change);
    const error = dialog.getByRole("alert");
    await fillPassword(page, "incorrect");
    await dialog.getByLabel("New password", { exact: true }).fill("short");
    await submit.press("Enter");
    await expect(error).toContainText("15 to 128");
    await dialog.getByLabel("New password", { exact: true }).fill(nextPassword + "x");
    await submit.press("Enter");
    await expect(error).toContainText("do not match");
    await fillPassword(page, "incorrect");
    await submit.press("Enter");
    await expect(error).toHaveText("The current password is incorrect.");
    await expect(error).toBeFocused();
    await fillPassword(page);
    await dialog.getByLabel("New password", { exact: true }).fill(E2E_PASSWORD);
    await dialog.getByLabel("Confirm new password").fill(E2E_PASSWORD);
    await submit.press("Enter");
    await expect(error).toHaveText("Choose a different new password.");
    await fillPassword(page);
    await page.keyboard.press("Tab");
    await expect(devices).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(submit).toBeFocused();
    const request = page.waitForRequest(changeEndpoint);
    const checked = page.waitForResponse(me);
    await page.keyboard.press("Enter");
    expect((await request).postDataJSON().revokeDevices).toBe(true);
    expect((await checked).status()).toBe(200);
    await expect(open).toBeFocused();
    await expect(page.getByText(confirmedText, { exact: true })).toBeVisible();
    await expect(page.locator("input[type=password]")).toHaveCount(0);
    await other.goto(root);
    await expect(other).toHaveURL("/sign-in");
    await signIn(other, user.email, nextPassword);
    await expect(other).toHaveURL("/app");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.context().clearCookies();
    const workspaceList = page.waitForResponse(/\/api\/v1\/workspaces\?/);
    await page.locator("summary[aria-label^='Switch workspace']").click();
    expect((await workspaceList).status()).toBe(401);
    await expect(page.getByRole("main").getByRole("alert")).toBeFocused();
    await expectSignIn(page);
    await expect(result(page)).toHaveText(confirmedText);
  } finally {
    await other.close();
  }
});

test("reset link and both sign-out choices can recover after a refusal", async ({
  page,
  browser,
}) => {
  const user = E2E_USERS.settingsSecurity;
  await signUp(page, user);
  await openSecurity(page);
  const other = await browser.newPage({ baseURL: BASE_URL });
  try {
    await secondSession(other, user.email);
    await deleteCapturedMail("reset", user.email);
    await expect(
      page.getByText(
        /Completing a reset signs you out everywhere and revokes CLI tokens and AI agent device enrollments/,
      ),
    ).toBeVisible();
    for (const [name, path] of [
      ["Send reset link", "/api/auth/request-password-reset"],
      ["Sign out other sessions", sessions],
      ["Sign out here", "/api/auth/sign-out"],
    ] as const) {
      const start = button(page, name);
      await start.click();
      await confirm(page, "Cancel").click();
      await expect(start).toBeFocused();
      await start.click();
      await refuse(page, path, 429);
      await confirm(page, name).click();
      await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Too many attempts.");
      await confirm(page, name).click();
      if (name === "Sign out here") {
        await expect(page).toHaveURL("/sign-in");
        expect((await other.request.get(me)).status()).toBe(200);
      } else {
        await expect(start).toBeFocused();
        expect((await page.request.get(me)).status()).toBe(200);
        if (name === "Send reset link") {
          await expect(page.getByText("Reset link requested. Check your inbox.")).toBeVisible();
          await capturedMail("reset", user.email);
          expect((await other.request.get(me)).status()).toBe(200);
        } else {
          await expect(page.getByText("Other sessions signed out.")).toBeVisible();
          expect((await other.request.get(me)).status()).toBe(401);
          await secondSession(other, user.email);
        }
      }
    }
  } finally {
    await other.close();
  }
});

for (const timing of ["before", "after"] as const) {
  test(`a late cookie clear ${timing} the session check keeps the password confirmation`, async ({
    page,
    context,
  }) => {
    const user = timing === "before" ? E2E_USERS.settingsLost : E2E_USERS.settingsLate;
    await signUp(page, user);
    await openSecurity(page);
    const tab = await context.newPage();
    await tab.goto("/beta");
    // Hold a second tab's stale response until the password route has replaced the cookie.
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await tab.route(BASE_URL + me, async (route) => {
      await hold;
      await route.fulfill({
        status: 401,
        headers: { "set-cookie": SESSION_COOKIE + "=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax" },
      });
    });
    const sent = tab.waitForRequest(me);
    const late = tab.evaluate(async (path) => (await fetch(path)).status, me);
    await sent;
    try {
      await button(page, change).click();
      await fillPassword(page);
      const changed = page.waitForResponse(changeEndpoint);
      const checked = page.waitForResponse(me);
      if (timing === "before") {
        await page.route(
          BASE_URL + me,
          async (route) => {
            release();
            await late;
            await route.continue();
          },
          { times: 1 },
        );
      }
      await confirm(page, change).click();
      const response = await changed;
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON().revokeDevices).toBe(false);
      expect((await checked).status()).toBe(timing === "before" ? 401 : 200);
      if (timing === "after") {
        await expect(page.getByText(confirmedText, { exact: true })).toBeVisible();
        release();
        expect(await late).toBe(401);
        const label = "Sign out other sessions";
        await button(page, label).click();
        const denied = page.waitForResponse(sessions);
        await confirm(page, label).click();
        expect((await denied).status()).toBe(401);
      }
      const notice = page.getByRole("main").getByRole("alert");
      await expect(notice).toHaveText(sessionText + " Sign in");
      await expect(page.locator("#server-menu, #open-menu")).toHaveCount(0);
      await expect(result(page)).toHaveText(confirmedText);
      await notice.getByRole("link", { name: "Sign in" }).click();
      await expect(page).toHaveURL("/sign-in");
      await signIn(page, user.email, nextPassword);
      await expect(page).toHaveURL("/app");
    } finally {
      release();
      await tab.close();
    }
  });
}

test("a late session response from the frame preserves a confirmed password change", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsFrame);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    BASE_URL + me,
    async (route) => {
      await hold;
      await route.fulfill({ status: 401, json: {} });
    },
    { times: 1 },
  );
  const started = page.waitForRequest(me);
  try {
    await page.goto(security);
    await started;
    await button(page, change).click();
    await fillPassword(page);
    const checked = page.waitForResponse(me);
    await confirm(page, change).click();
    expect((await checked).status()).toBe(200);
    await expect(page.getByText(confirmedText, { exact: true })).toBeVisible();
    release();
    await expectSignIn(page);
    await expect(result(page)).toHaveText(confirmedText);
  } finally {
    release();
  }
});

test("An expired frame check removes unsent feedback and focuses the Security notice", async ({
  page,
}) => {
  const user = E2E_USERS.settingsNarrow;
  await deleteE2eUsers([user.email]);
  try {
    await signUp(page, user);
    const expire = await changeBeforeExpiry(page);
    await (await menuItem(page, "Send feedback")).click();
    await page.getByLabel("Message", { exact: true }).fill("Private feedback");
    await page.context().clearCookies();
    expire();
    await expectSignIn(page);
    await expect(result(page)).toHaveText(confirmedText);
    await expect(page.locator("#server-menu, #open-menu, header a, dialog, textarea")).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "Send feedback" })).toHaveCount(0);
    expect(await page.content()).not.toContain("Private feedback");
  } finally {
    await deleteE2eUsers([user.email]);
  }
});

async function reopenRefusedFeedback(page: Page) {
  await deleteE2eUsers([E2E_USERS.settingsFeedback.email]);
  await signUp(page, E2E_USERS.settingsFeedback);
  await openSecurity(page);
  await button(page, change).click();
  await fillPassword(page);
  await confirm(page, change).click();
  await expect(page.getByText(confirmedText, { exact: true })).toBeVisible();
  await page.context().clearCookies();
  await (await menuItem(page, "Send feedback")).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Message").fill("Test feedback from Settings");
  const denial = page.waitForResponse("/api/v1/feedback");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  expect((await denial).status()).toBe(401);
  await expect(dialog.getByRole("alert")).toContainText("Your session ended.");
  await expect(page.locator("#server-menu, #open-menu, header a")).toHaveCount(0);
  await expect(dialog.getByLabel("Message")).toHaveValue("Test feedback from Settings");
  await page.keyboard.press("Escape");
  const notice = page.getByRole("main").getByRole("alert");
  await expect(notice).toHaveText(sessionText + " Sign in");
  await expect(result(page)).toHaveText(confirmedText);
  await expect(notice.getByRole("link")).toHaveAttribute("href", "/sign-in");

  const open = page.getByRole("button", { name: "Send feedback" });
  await open.click();
  const field = dialog.locator("#feedback-message");
  await expect(field).toHaveValue("Test feedback from Settings");
  await field.focus();
  await field.press("End");
  const same = await page.context().newPage();
  await same.goto("/sign-in");
  await signIn(same, E2E_USERS.settingsFeedback.email, nextPassword);
  await expect(same).toHaveURL("/app");
  await same.close();
  return { dialog, open, field, notice };
}

test("A successful feedback retry keeps focus on the confirmation until Close", async ({
  page,
}) => {
  const { dialog, open, field, notice } = await reopenRefusedFeedback(page);
  await expect(field).toHaveValue("Test feedback from Settings");
  const sent = page.waitForResponse("/api/v1/feedback");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  expect((await sent).status()).toBe(201);
  await expect(dialog.getByText("Feedback sent.", { exact: true })).toBeFocused();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("dialog[aria-labelledby=feedback-dialog-heading]")).toHaveCount(0);
  await expect(open).toHaveCount(0);
  await expect(notice).toBeFocused();
  await expect(result(page)).toHaveText(confirmedText);
});

test("a feedback refusal after a password change keeps the confirmation and the draft", async ({
  page,
}) => {
  const { dialog, open, field } = await reopenRefusedFeedback(page);
  const gate = await holdRequest(page, me, (route) => route.continue());
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await gate.started;
  await expect(field).toBeHidden();
  gate.release();
  await expect(field).toBeFocused();
  await page.keyboard.type("!");
  await expect(field).toHaveValue("Test feedback from Settings!");
  await page.unroute(me);
  const second = await holdRequest(page, me, (route) => route.continue());
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await second.started;
  await dialog.getByLabel("Category").focus();
  second.release();
  await expect(field).toBeVisible();
  await expect(dialog.getByLabel("Category")).toBeFocused();
  await page.unroute(me);
  await page.context().clearCookies();
  await page.route(me, (route) => route.fulfill({ status: 503 }));
  const other = await page.context().newPage();
  await signUp(other, E2E_USERS.settingsFeedbackOther);
  const failed = dialog.getByText("Could not check the account.");
  await expect(failed).toBeVisible();
  await expect(field).toBeHidden();
  await page.keyboard.press("Escape");
  const recheck = page.waitForResponse(me);
  await open.click();
  expect((await recheck).status()).toBe(503);
  await expect(failed).toBeVisible();
  await expect(field).toHaveValue("");
  await expect(dialog.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await page.unroute(me);
  const loaded = page.waitForEvent("load");
  await dialog.getByRole("button", { name: "Try again" }).click();
  await loaded;
  await (await menuItem(page, "Send feedback")).click();
  await expect(field).toHaveValue("");
  await other.close();
});

// Keep each response in its own handler until the test releases it.
async function holdRequest(page: Page, path: string, respond: (route: Route) => Promise<void>) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  // Keep interception active while the frame and the check are both in flight.
  await page.route(BASE_URL + path, async (route) => {
    start();
    await gate;
    await respond(route);
  });
  return { started, release };
}

async function holdFrame(page: Page) {
  await page.goto("/beta");
  let initial = true;
  const frame = await holdRequest(page, me, (route) => {
    const status = initial ? 401 : 200;
    initial = false;
    return route.fulfill({ status, json: {} });
  });
  await page.goto(security);
  await frame.started;
  return frame.release;
}

async function submitChange(page: Page, current = E2E_PASSWORD) {
  await button(page, change).click();
  await fillPassword(page, current);
  await confirm(page, change).click();
}

async function expectClosed(page: Page) {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("input[type=password]")).toHaveCount(0);
}

async function expectSignIn(page: Page) {
  await expectClosed(page);
  const notice = page.getByRole("main").getByRole("alert");
  await expect(notice).toHaveText(sessionText + " Sign in");
  await expect(notice.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  await expect(notice).toBeFocused();
}

for (const outcome of ["Refused", "Offline", "Unavailable", "Confirmed"] as const) {
  test("session ends while the password response is pending: " + outcome, async ({ page }) => {
    await signUp(page, E2E_USERS[`settings${outcome}`]);
    const expire = await holdFrame(page);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let ready!: (status: number) => void;
    const answered = new Promise<number>((resolve) => {
      ready = resolve;
    });
    await page.route(BASE_URL + changeEndpoint, async (route) => {
      const response = await route.fetch();
      ready(response.status());
      await gate;
      if (outcome === "Offline") await route.abort();
      else if (outcome === "Unavailable") await route.fulfill({ status: 503, json: {} });
      else await route.fulfill({ response });
    });
    await submitChange(page, outcome === "Refused" ? "incorrect" : E2E_PASSWORD);
    expect(await answered).toBe(outcome === "Refused" ? 400 : 200);
    const working = page.getByRole("dialog").getByRole("status").filter({ hasText: "Working…" });
    await expect(working).toBeFocused();
    for (const key of ["Escape", "Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      await expect(working).toBeFocused();
    }
    await page.context().clearCookies();
    expire();
    await expectSignIn(page);
    await expect(result(page)).toHaveText("Working…");
    await expect(button(page, change)).toBeDisabled();
    const checked = outcome === "Confirmed" ? page.waitForResponse(me) : null;
    release();
    if (outcome === "Refused") {
      await expect(page).toHaveURL("/sign-in");
      await expect(page.locator("#currentPassword, #newPassword, #repeat")).toHaveCount(0);
    } else if (checked) {
      expect((await checked).status()).toBe(200);
      await expect(result(page)).toHaveText(confirmedText);
      await expectSignIn(page);
    } else {
      await expect(result(page)).toHaveText(unknownText);
      await expectSignIn(page);
    }
  });
}

test("a slow check cannot delay the confirmation or a frame sign-in notice", async ({ page }) => {
  await signUp(page, E2E_USERS.settingsSlow);
  const expire = await holdFrame(page);
  const check = await holdRequest(page, me, (route) => route.fulfill({ status: 200, json: {} }));
  await submitChange(page);
  await check.started;
  await expectClosed(page);
  await expect(page.getByText(confirmedText, { exact: true })).toBeVisible();
  expire();
  await expectSignIn(page);
  const checked = page.waitForResponse(me);
  check.release();
  expect((await checked).status()).toBe(200);
  await expectSignIn(page);
  await expect(result(page)).toHaveText(confirmedText);
});

test("the session check stops after ten seconds and keeps the confirmation", async ({ page }) => {
  await signUp(page, E2E_USERS.settingsTimeout);
  await openSecurity(page);
  const check = await holdRequest(page, me, (route) => route.fulfill({ status: 200, json: {} }));
  const start = Date.now();
  const failed = page.waitForEvent("requestfailed", {
    predicate: (request) => request.url() === BASE_URL + me,
    timeout: 15000,
  });
  await submitChange(page);
  await check.started;
  await expectClosed(page);
  await expect(page.getByText(confirmedText, { exact: true })).toBeVisible();
  await failed;
  await expect(result(page)).toHaveText(confirmedText);
  await expect(page.getByText(/could not check this session/)).toHaveCount(0);
  expect(Date.now() - start).toBeGreaterThanOrEqual(10_000);
  check.release();
});

test("a new submission replaces only its old result and a late 401 redirects after refusals", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsRepeat);
  await openSecurity(page);
  const check = await holdRequest(page, me, (route) => route.fulfill({ status: 503, json: {} }));
  await submitChange(page);
  await check.started;
  await expectClosed(page);
  const changed = page.getByText(confirmedText, { exact: true });
  await expect(changed).toBeVisible();
  const label = "Sign out other sessions";
  await button(page, label).click();
  await confirm(page, label).click();
  const signedOut = page.getByText("Other sessions signed out.");
  await expect(signedOut).toBeVisible();
  await refuse(page, sessions, 429);
  await button(page, label).click();
  await confirm(page, label).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Too many attempts.");
  await page.keyboard.press("Escape");
  await expect(signedOut).toHaveCount(0);
  await expect(changed).toBeVisible();
  await submitChange(page, "incorrect");
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(
    "The current password is incorrect.",
  );
  await page.keyboard.press("Escape");
  await expectClosed(page);
  await expect(changed).toHaveCount(0);
  const late = page.waitForResponse(me);
  check.release();
  expect((await late).status()).toBe(503);
  await expect(page.getByText(/^Password changed/)).toHaveCount(0);
  await page.context().clearCookies();
  await page.locator("summary[aria-label^='Switch workspace']").click();
  await expect(page).toHaveURL("/sign-in");
});

for (const width of [360, 1280]) {
  for (const feedback of [false, true]) {
    test(`Sign-out clears the Security frame at ${width} px with feedback open = ${feedback}`, async ({
      page,
      context,
    }) => {
      const user = E2E_USERS.settingsNarrow;
      await deleteE2eUsers([user.email]);
      try {
        await signUp(page, user);
        const tab = await context.newPage();
        await tab.setViewportSize({ width, height: 740 });
        await openSecurity(tab);
        const checked = tab.waitForResponse(me);
        await submitChange(tab);
        expect((await checked).status()).toBe(200);
        await expect(result(tab)).toHaveText(confirmedText);
        if (feedback) {
          await (await menuItem(tab, "Send feedback")).click();
          await tab.getByLabel("Message", { exact: true }).fill("Unsent survey notes");
        }
        await (await menuItem(page, "Sign out")).click();
        await expect(page).toHaveURL("/sign-in");
        await expectSignIn(tab);
        await expect(result(tab)).toHaveText(confirmedText);
        await expect(
          tab.locator("#server-menu, #open-menu, header a, header [title], nav, dialog, textarea"),
        ).toHaveCount(0);
        await expect(tab.getByText("DevAxis", { exact: true })).toBeVisible();
        await expect(tab.locator('a:not([href="#main-content"])')).toHaveCount(1);
        await expect(tab.getByRole("button", { name: "Send feedback" })).toHaveCount(0);
        expect(await tab.content()).not.toContain(user.name);
        expect(await tab.content()).not.toContain(user.email);
        expect(await tab.content()).not.toContain("Unsent survey notes");
      } finally {
        await deleteE2eUsers([user.email]);
      }
    });
  }
}

test("an expired workspace request closes narrow navigation before focusing the confirmation", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsNarrow);
  await page.setViewportSize({ width: 360, height: 740 });
  await openSecurity(page);
  const checked = page.waitForResponse(me);
  await submitChange(page);
  expect((await checked).status()).toBe(200);
  await expectClosed(page);
  await page.context().clearCookies();
  await page.getByRole("button", { name: "Open menu" }).click();
  const workspaces = page.waitForResponse(/\/api\/v1\/workspaces\?/);
  await page.locator("summary[aria-label^='Switch workspace']").click();
  expect((await workspaces).status()).toBe(401);
  await expect(page.locator("details.workspace-menu, #server-menu, #open-menu")).toHaveCount(0);
  await expect(page.getByText(/Could not load Teams/)).toHaveCount(0);
  await expectSignIn(page);
  await expect(result(page)).toHaveText(confirmedText);
  await page.keyboard.press("Tab");
  const link = page.getByRole("link", { name: "Sign in", exact: true });
  await expect(link).toBeFocused();
  let requests = 0;
  page.on("request", (r) => {
    if (r.url().endsWith(me)) requests++;
  });
  const handled = page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.addEventListener(
          "devaxis:session-expired",
          () => requestAnimationFrame(() => resolve()),
          { once: true },
        );
      }),
  );
  const denied = page.waitForResponse(me);
  await page.evaluate(() => {
    const channel = new BroadcastChannel("devaxis-session");
    channel.postMessage(null);
    channel.close();
  });
  expect((await denied).status()).toBe(401);
  await handled;
  await expect(link).toBeFocused();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(sessionText + " Sign in");
  await expect(page).toHaveURL(security);
  expect(requests).toBe(1);
});

test("an unknown result permits a retry until the password route reports an ended session", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsEnded);
  await openSecurity(page);
  await refuse(page, changeEndpoint, 503);
  await submitChange(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("We could not confirm the change.");
  await refuse(page, changeEndpoint, 429);
  await confirm(page, change).click();
  await expect(dialog.getByRole("alert")).toContainText("Too many attempts.");
  await page.context().clearCookies();
  await confirm(page, change).click();
  await expect(page).toHaveURL("/sign-in");
  await expect(page.locator("#currentPassword, #newPassword, #repeat")).toHaveCount(0);
});

test("the frame can still redirect to sign-in before a password submission", async ({ page }) => {
  await signUp(page, E2E_USERS.settingsIdle);
  const expire = await holdFrame(page);
  await button(page, change).click();
  await fillPassword(page);
  await page.context().clearCookies();
  expire();
  await expect(page).toHaveURL("/sign-in");
  await expect(page.locator("#currentPassword, #newPassword, #repeat")).toHaveCount(0);
});

for (const [key, value, message] of [
  ["Length", "short", "Use 15 to 128 characters for the new password."],
  ["Mismatch", nextPassword + "x", "The new passwords do not match."],
] as const) {
  test("automatic closure keeps the password refusal: " + key, async ({ page }) => {
    await signUp(page, E2E_USERS[`settings${key}`]);
    const expire = await holdFrame(page);
    const label = "Sign out other sessions";
    await button(page, label).click();
    await confirm(page, label).click();
    await expect(result(page, "Other sessions")).toHaveText("Other sessions signed out.");
    await button(page, change).click();
    await fillPassword(page);
    await page.getByLabel("New password", { exact: true }).fill(value);
    await confirm(page, change).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(message);
    await page.context().clearCookies();
    expire();
    await expectSignIn(page);
    await expect(result(page)).toHaveText(message);
  });
}

test("a password length refusal alone permits sign-in", async ({ page }) => {
  await signUp(page, E2E_USERS.settingsLengthOnly);
  const expire = await holdFrame(page);
  await button(page, change).click();
  await fillPassword(page);
  await page.getByLabel("New password", { exact: true }).fill("short");
  await confirm(page, change).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("15 to 128");
  await page.context().clearCookies();
  expire();
  await expect(page).toHaveURL("/sign-in");
});

// Hold the initial frame request. Let the independent session check finish.
async function changeBeforeExpiry(page: Page) {
  const expire = await holdFrame(page);
  await page.route(BASE_URL + me, (route) => route.continue());
  const checked = page.waitForResponse(me);
  await submitChange(page);
  expect((await checked).status()).toBe(200);
  await expectClosed(page);
  return expire;
}

for (const order of ["LostFirst", "FrameFirst"] as const) {
  test(
    "a lost second password response cannot restore the first confirmation: " + order,
    async ({ page }) => {
      await signUp(page, E2E_USERS[`settings${order}`]);
      const expire = await changeBeforeExpiry(page);
      const lost = await holdRequest(page, changeEndpoint, async (route) => {
        const response = await route.fetch();
        expect(response.status()).toBe(400);
        await route.abort();
      });
      await button(page, change).click();
      await fillPassword(page, "incorrect");
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("New password", { exact: true }).fill(nextPassword + "-second");
      await dialog.getByLabel("Confirm new password").fill(nextPassword + "-second");
      await confirm(page, change).click();
      await lost.started;
      if (order === "LostFirst") {
        lost.release();
        await expect(dialog.getByRole("alert")).toContainText("We could not confirm the change.");
        await page.context().clearCookies();
        expire();
      } else {
        expire();
        await expectClosed(page);
        await expect(result(page)).toHaveText("Working…");
        lost.release();
      }
      await expectSignIn(page);
      await expect(result(page)).toHaveText(unknownText);
      await expect(page.getByText(/^Password changed/)).toHaveCount(0);
    },
  );
}

for (const [key, title, label, path, success] of [
  [
    "Reset",
    "Password reset",
    "Send reset link",
    "/api/auth/request-password-reset",
    "Reset link requested. Check your inbox.",
  ],
  ["Others", "Other sessions", "Sign out other sessions", sessions, "Other sessions signed out."],
] as const) {
  for (const outcome of ["Success", "Refusal"] as const) {
    test("a late " + key + " action keeps both results: " + outcome, async ({ page }) => {
      await signUp(page, E2E_USERS[`settings${key}${outcome}`]);
      const expire = await changeBeforeExpiry(page);
      const request = await holdRequest(page, path, (route) =>
        route.fulfill({
          status: outcome === "Success" ? 200 : 429,
          json: {},
        }),
      );
      await button(page, label).click();
      await confirm(page, label).click();
      await request.started;
      await page.context().clearCookies();
      expire();
      await expectClosed(page);
      await expect(result(page, title)).toHaveText("Working…");
      await expect(result(page)).toHaveText(confirmedText);
      request.release();
      await expect(result(page, title)).toHaveText(
        outcome === "Success" ? success : /Too many attempts\./,
      );
      await expect(result(page)).toHaveText(confirmedText);
      await expectSignIn(page);
      await expect(button(page, label)).toBeDisabled();
    });
  }

  test(label + " can keep its own result without a password attempt", async ({ page }) => {
    await signUp(page, E2E_USERS[`settingsOnly${key}`]);
    const expire = await holdFrame(page);
    await button(page, label).click();
    await confirm(page, label).click();
    await expect(result(page, title)).toHaveText(success);
    await page.context().clearCookies();
    expire();
    await expectSignIn(page);
    await expect(result(page, title)).toHaveText(success);
  });
}

test("a held refusal body cannot delay sign-in once the frame reports expiry", async ({ page }) => {
  await signUp(page, E2E_USERS.settingsSlowBody);
  const expire = await holdFrame(page);
  // Deliver the real refusal status with a body that never finishes.
  await page.evaluate((path) => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (new URL(response.url).pathname !== path) return response;
      document.documentElement.dataset.refusal = String(response.status);
      return new Response(new ReadableStream(), { status: response.status });
    };
  }, changeEndpoint);
  await submitChange(page, "incorrect");
  await expect(page.locator("html")).toHaveAttribute("data-refusal", "400");
  await page.context().clearCookies();
  expire();
  await expect(page).toHaveURL("/sign-in");
  await expect(page.locator("#currentPassword, #newPassword, #repeat")).toHaveCount(0);
});

test("sign out here can finish after the session notice takes focus", async ({ page }) => {
  await signUp(page, E2E_USERS.settingsLateHere);
  const expire = await holdFrame(page);
  const request = await holdRequest(page, "/api/auth/sign-out", (route) =>
    route.fulfill({ status: 200, json: {} }),
  );
  await button(page, "Sign out here").click();
  await confirm(page, "Sign out here").click();
  await request.started;
  await page.context().clearCookies();
  expire();
  await expectSignIn(page);
  await expect(result(page, "This session")).toHaveText("Working…");
  request.release();
  await expect(result(page, "This session")).toHaveText("Signed out here.");
  await expectSignIn(page);
});

test("an unknown reset result keeps the session notice after the dialog closes", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsUnknownReset);
  const expire = await holdFrame(page);
  await refuse(page, "/api/auth/request-password-reset", 503);
  await button(page, "Send reset link").click();
  await confirm(page, "Send reset link").click();
  const unknown = "We could not confirm the request. Check your connection and try again.";
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(unknown);
  await page.keyboard.press("Escape");
  await expect(result(page, "Password reset")).toHaveText(unknown);
  await page.context().clearCookies();
  expire();
  await expectSignIn(page);
  await expect(result(page, "Password reset")).toHaveText(unknown);
});

async function createPersonalProject(page: Page) {
  await openPersonal(page, "Projects");
  await newProject(page);
  await page.getByLabel("Project name").fill("Studio website");
  await page.getByRole("button", { name: "Create project" }).click();
  await openCreatedProject(page);
  await expect(page.getByRole("heading", { name: "Studio website" })).toBeVisible();
  return new URL(page.url()).pathname;
}

test("CLI tokens distinguish duplicate project names and save to the second project", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsDuplicates);
  const first = await createPersonalProject(page);
  await page.goto("/app");
  const second = await createPersonalProject(page);
  const ids = [first, second].map((path) => path.split("/").at(-1)!).sort();
  await page.goto(integrations);
  await expect(button(page, "Create token")).toBeEnabled();
  await button(page, "Create token").press("Enter");
  const dialog = page.getByRole("dialog");
  const project = dialog.getByLabel("Project");
  const options = project.getByRole("option");
  const labels = await options.allTextContents();
  expect(labels).toHaveLength(2);
  expect(labels[0]).not.toBe(labels[1]);
  for (const [index, id] of ids.entries()) {
    const label = labels[index]!;
    expect(label).toMatch(/^Studio website · [a-f0-9-]{8,}$/);
    expect(id.startsWith(label.split(" · ")[1]!)).toBe(true);
    await expect(options.nth(index)).toHaveAccessibleName(label);
  }
  await project.selectOption({ label: labels[1]! });
  await confirm(page, "Create token").press("Enter");
  await expect(dialog).toHaveAccessibleDescription(new RegExp(labels[1]! + " · Timer start"));
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: labels[1]!, exact: true })).toBeVisible();
  const projects = first.slice(0, first.lastIndexOf("/")).replace("/app", "/api/v1");
  async function savedTokens(id: string) {
    const response = await page.request.get(projects + "/" + id + "/terminal-tokens");
    expect(response.ok()).toBe(true);
    return (await response.json()).data;
  }
  expect(await savedTokens(ids[0]!)).toHaveLength(0);
  expect(await savedTokens(ids[1]!)).toHaveLength(1);
  await button(page, "Revoke").press("Enter");
  await expect(dialog).toHaveAccessibleDescription(new RegExp(labels[1]! + " · Timer start"));
  await confirm(page, "Revoke token").press("Enter");
  await expect(page.getByText("Token revoked.")).toBeVisible();

  const copy = await page.request.post(projects, {
    headers: { origin: BASE_URL },
    data: { name: labels[0], creationKey: crypto.randomUUID() },
  });
  expect(copy.status()).toBe(201);
  await page.reload();
  await button(page, "Create token").click();
  await expect(options).toHaveCount(3);
  const updated = await options.allTextContents();
  expect(new Set(updated).size).toBe(3);
  expect(updated).toContain(labels[1]);
});

const archiveNotice = "Restoring this archived project revokes its active tokens.";

async function editTokenProject(page: Page, path: string, data: Record<string, unknown>) {
  const response = await page.request.patch(path.replace("/app", "/api/v1"), {
    headers: { origin: BASE_URL },
    data,
  });
  expect(response.status()).toBe(200);
}

test("CLI tokens distinguish an archived namesake in both revoke confirmations", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsArchivedTokens);
  const current = await createPersonalProject(page);
  await page.goto("/app");
  const archived = await createPersonalProject(page);
  const paths = [current, archived];
  for (const path of paths) {
    await editTokenProject(page, path, { revision: 0, icon: "layers", color: "mint" });
  }
  await page.goto(integrations);
  const dialog = page.getByRole("dialog");
  const create = button(page, "Create token");
  const project = dialog.getByLabel("Project");
  const labels = new Map<string, string>();
  for (const path of paths) {
    await create.click();
    const id = path.split("/").at(-1)!;
    await project.selectOption(id);
    const label = await project.locator("option:checked").innerText();
    expect(label).toMatch(/^Studio website · [a-f0-9-]{8,}$/);
    expect(id.startsWith(label.split(" · ")[1]!)).toBe(true);
    labels.set(path, label);
    await confirm(page, "Create token").click();
    await confirm(page, "Close").click();
    await expect(create).toBeEnabled();
  }
  await editTokenProject(page, archived, { revision: 1, archive: true });
  await page.reload();
  await create.click();
  await expect(project.getByRole("option")).toHaveText([labels.get(current)!]);
  await page.keyboard.press("Escape");

  for (const path of [archived, current]) {
    const label = labels.get(path)!;
    const heading = page.getByRole("heading", { name: label, exact: true });
    const row = heading.locator("../..");
    await expect(row.getByText("Active", { exact: true })).toBeVisible();
    await expect(row.getByText(archiveNotice, { exact: true })).toHaveCount(
      path === archived ? 1 : 0,
    );
    await row.getByRole("button", { name: "Revoke" }).click();
    await expect(dialog).toHaveAccessibleDescription(new RegExp(label + " · Timer start"));
    if (path === archived) {
      await expect(dialog).toContainText(archiveNotice);
      await expect(dialog).not.toContainText("The CLI will lose access immediately.");
      await confirm(page, "Cancel").click();
    } else {
      await expect(dialog).not.toContainText(archiveNotice);
      await expect(dialog).toContainText("The CLI will lose access immediately.");
      await confirm(page, "Revoke token").click();
      await expect(row.getByText("Revoked", { exact: true })).toBeVisible();
    }
  }
  for (const path of paths) {
    const response = await page.request.get(path.replace("/app", "/api/v1") + "/terminal-tokens");
    expect(response.ok()).toBe(true);
    expect((await response.json()).data).toMatchObject([
      { revokedAt: path === current ? expect.any(String) : null },
    ]);
  }
});

test("CLI tokens keep the chosen name while a held refresh changes the project", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsTokenLabel);
  const path = await createPersonalProject(page);
  await page.goto(integrations);
  const dialog = page.getByRole("dialog");
  const refresh = await holdRequest(page, integrations + "*", (route) => route.continue());
  try {
    await button(page, "Create token").click();
    await confirm(page, "Create token").click();
    await expect(dialog).toHaveAccessibleDescription(/Studio website · Timer start/);
    await refresh.started;
    await editTokenProject(page, path, { revision: 0, name: "Earlier website" });
    await editTokenProject(page, path, { revision: 1, archive: true });
  } finally {
    refresh.release();
  }
  await expect(
    page.getByRole("heading", { name: "Earlier website", includeHidden: true }),
  ).toBeAttached();
  await expect(dialog).toHaveAccessibleDescription(/Studio website · Timer start/);
  await confirm(page, "Close").click();
  await button(page, "Revoke").click();
  await expect(dialog).toHaveAccessibleDescription(/Earlier website · Timer start/);
  await expect(dialog).toContainText(archiveNotice);
});

test("CLI tokens restore focus after a delayed refresh unless the user moves it", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsFocus);
  const project = await createPersonalProject(page);
  await page.goto(integrations);
  const create = button(page, "Create token");
  const revoke = button(page, "Revoke");
  const result = page.getByRole("main").getByRole("status");
  const holdRefresh = () => holdRequest(page, integrations + "*", (route) => route.continue());
  const refresh = await holdRefresh();
  try {
    await create.press("Enter");
    await confirm(page, "Create token").press("Enter");
    await expect(page.getByLabel("New CLI token")).toBeFocused();
    await refresh.started;
    await page.keyboard.press("Escape");
    await expect(create).toBeDisabled();
    await expect(result).toHaveText("Token created.");
    await expect(result).toBeFocused();
  } finally {
    refresh.release();
  }
  await expect(create).toBeFocused();
  const setup = page.getByRole("link", { name: "CLI setup instructions" });
  for (const move of [false, true]) {
    const held = await holdRefresh();
    await refuse(page, project.replace("/app", "/api/v1") + "/terminal-tokens/*");
    try {
      await revoke.press("Enter");
      await confirm(page, "Revoke token").press("Enter");
      await held.started;
      await expect(revoke).toBeDisabled();
      await expect(result).toHaveText("The server refused the request.");
      await expect(result).toBeFocused();
      if (move) {
        await page.keyboard.press("Tab");
        await expect(setup).toBeFocused();
      }
    } finally {
      held.release();
    }
    await expect(revoke).toBeEnabled();
    await expect(move ? setup : revoke).toBeFocused();
  }
});

test("CLI tokens support keyboard creation, one-time copy, close and revocation", async ({
  page,
}, info) => {
  await signUp(page, E2E_USERS.settingsTokens);
  const project = await createPersonalProject(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(value: string) {
          if (
            !value.startsWith("dwsq_") ||
            value !==
              document.querySelector<HTMLInputElement>('input[aria-label="New CLI token"]')?.value
          )
            throw new Error();
        },
      },
    });
  });
  await expectPageCsp(page, await page.goto(integrations));
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: "Open projects" })).toHaveAttribute(
    "href",
    project.slice(0, project.lastIndexOf("/")),
  );
  await expect(main.getByRole("link", { name: "Open devices" })).toHaveAttribute(
    "href",
    project.split("/projects/")[0] + "/herdr-devices",
  );
  const create = button(page, "Create token");
  const dialog = page.getByRole("dialog");
  const secret = dialog.getByLabel("New CLI token");
  async function checkDialog(name: string) {
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 1280, height: 850 });
      await page.screenshot({
        path: info.outputPath(name + "-" + colorScheme + ".png"),
        mask: [secret],
        animations: "disabled",
      });
      await page.setViewportSize({ width: 360, height: 800 });
      await expectNoHorizontalScroll(page);
      expect(await scanAccessibility(page)).toEqual([]);
    }
  }
  await create.press("Enter");
  await expect(dialog.getByLabel("Project")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByLabel("Permission")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(dialog).toContainText("pause, resume and stop");
  await page.keyboard.press("ArrowDown");
  await expect(dialog).toContainText("List and read tasks");
  await checkDialog("create");
  await confirm(page, "Create token").press("Enter");
  await expect(secret).toBeFocused();
  await checkDialog("one-time");
  await confirm(page, "Copy token").press("Enter");
  await expect(dialog.getByRole("status")).toHaveText("Copied.");
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error();
    };
  });
  await confirm(page, "Copy token").press("Enter");
  await expect(dialog.getByRole("status")).toHaveText(
    "Press Ctrl+C or ⌘C to copy the selected token.",
  );
  await page.keyboard.press("Escape");
  await expect(secret).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.outerHTML.includes("dwsq_") ||
        Array.from(document.querySelectorAll("input")).some((el) => el.value.includes("dwsq_")),
    ),
  ).toBe(false);
  await expect(main.getByText("Token created.")).toBeVisible();
  await expect(create).toBeFocused();
  await expect(main.getByText("Active", { exact: true })).toBeVisible();
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.screenshot({
      path: info.outputPath("integrations-" + colorScheme + ".png"),
      fullPage: true,
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 360, height: 800 });
  await expectNoHorizontalScroll(page);
  const revoke = button(page, "Revoke");
  await revoke.press("Enter");
  await expect(dialog).toContainText("Studio website · Task read");
  await page.keyboard.press("Escape");
  await expect(revoke).toBeFocused();
  await revoke.press("Enter");
  await confirm(page, "Revoke token").press("Enter");
  await expect(main.getByText("Token revoked.")).toBeFocused();
  await expect(main.getByText("Revoked", { exact: true })).toBeVisible();
  await expect(main.getByText("Token created.")).toHaveCount(0);
  await expect(revoke).toHaveCount(0);
});

test("CLI tokens report the active limit and a project archived after opening", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsLimits);
  const project = await createPersonalProject(page);
  await page.goto(integrations);
  await button(page, "Create token").click();
  await setSettingsTokenLimit(project.split("/").at(-1)!);
  await confirm(page, "Create token").click();
  const result = page.getByRole("main").getByRole("status");
  await expect(result).toHaveText(/active token limit/);
  await expect(button(page, "Revoke")).toHaveCount(20);
  await expect(
    page.getByText("Only the first 100 tokens appear here.", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText("Revoked", { exact: true })).toHaveCount(80);
  await button(page, "Create token").click();
  const other = await page.context().newPage();
  await other.goto(project);
  await changeProjectState(other);
  await expect(other.getByRole("button", { name: "Restore project" })).toBeVisible();
  await other.close();
  await confirm(page, "Create token").click();
  await expect(result).toHaveText("This project is archived. You cannot create a token for it.");
  await expect(button(page, "Create token")).toHaveCount(0);
});

test("CLI tokens read the list after lost create and revoke replies and redirect on 401", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsUnknown);
  const project = await createPersonalProject(page);
  const path = project.replace("/app", "/api/v1") + "/terminal-tokens";
  await page.goto(integrations);
  const result = page.getByRole("main").getByRole("status");
  for (const action of ["Create", "Revoke"] as const) {
    const held = await holdRequest(
      page,
      path + (action === "Create" ? "" : "/*"),
      async (route) => {
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        await route.abort();
      },
    );
    await button(page, action === "Create" ? "Create token" : "Revoke").click();
    await confirm(page, action + " token").click();
    await held.started;
    await expect(confirm(page, "Working…")).toBeDisabled();
    const working = page.getByRole("dialog").getByRole("status").filter({ hasText: "Working…" });
    await expect(working).toBeFocused();
    for (const key of ["Escape", "Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      await expect(working).toBeFocused();
    }
    await expect(page.locator('main p[role="status"][tabindex="-1"]')).toBeEmpty();
    held.release();
    await expect(result).toHaveText(
      "We could not confirm the change. Check the list before you try again.",
    );
    await expect(
      page.getByText(action === "Create" ? "Active" : "Revoked", { exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("New CLI token")).toHaveCount(0);
  }
  await page.unroute(BASE_URL + path);
  await page.route(BASE_URL + path, (route) => route.fulfill({ status: 403, json: {} }), {
    times: 1,
  });
  await button(page, "Create token").click();
  await confirm(page, "Create token").click();
  await expect(result).toHaveText("The server refused the request.");
  await page.context().clearCookies();
  await button(page, "Create token").click();
  await confirm(page, "Create token").click();
  await expect(page).toHaveURL("/sign-in");
});

test("a frame expiry clears the one-time CLI token before navigation", async ({ page }) => {
  await signUp(page, E2E_USERS.settingsExpiry);
  await createPersonalProject(page);
  await page.goto("/beta");
  const frame = await holdRequest(page, me, (route) => route.fulfill({ status: 401, json: {} }));
  await page.goto(integrations);
  await frame.started;
  await button(page, "Create token").click();
  await confirm(page, "Create token").click();
  const secret = page.getByLabel("New CLI token");
  await expect(secret).toBeVisible();
  const field = await secret.elementHandle();
  await page.context().clearCookies();
  const signIn = await holdRequest(page, "/sign-in*", (route) => route.continue());
  frame.release();
  await signIn.started;
  expect(await field!.evaluate((el) => (el as HTMLInputElement).value === "")).toBe(true);
  signIn.release();
  await expect(page).toHaveURL("/sign-in");
});

test("Data and privacy downloads both ZIP files directly and reports size errors", async ({
  page,
}, info) => {
  await signUp(page, E2E_USERS.settingsDownloads);
  await seedWorkspacePageTeams("settingsDownloads", "Studio", 1);
  await page.goto(root + "?tab=data");
  const main = page.getByRole("main");
  const personal = main.getByRole("link", { name: "Download personal export" });
  const team = main
    .getByRole("listitem")
    .filter({ hasText: "Studio 1" })
    .getByRole("link", { name: "Download workspace export" });
  await expect(team).toBeVisible();
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.screenshot({
      path: info.outputPath("data-" + colorScheme + ".png"),
      fullPage: true,
      animations: "disabled",
    });
  }
  for (const [link, scope] of [
    [personal, "personal"],
    [team, "workspace"],
  ] as const) {
    const download = page.waitForEvent("download");
    await link.press("Enter");
    expect((await download).suggestedFilename()).toBe("devws-" + scope + "-export.zip");
    await expect(page).toHaveURL(root + "?tab=data");
  }
  const held = await holdRequest(page, "/api/v1/account/export.zip", (route) =>
    route.fulfill({ status: 400, json: { error: { code: "DATA_EXPORT_LIMIT" } } }),
  );
  await personal.click();
  await held.started;
  await expect(personal).toBeDisabled();
  held.release();
  await expect(main.getByText("The export exceeds 4 MB or 20,000 records.")).toBeVisible();
  await expect(personal).toBeEnabled();
  await page.route(BASE_URL + "/api/v1/account/export.zip", (route) => route.abort(), { times: 1 });
  await personal.click();
  await expect(main.getByText("Could not download the export. Try again.")).toBeVisible();
  await expect(main.getByText("The export exceeds 4 MB or 20,000 records.")).toHaveCount(0);
});

for (const reset of [true, false]) {
  const label = reset ? "Send reset link" : "Create token";
  test(label + " releases the dialog when the request times out", async ({ page }) => {
    await signUp(page, reset ? E2E_USERS.settingsResetDeadline : E2E_USERS.settingsTokenDeadline);
    const path = reset
      ? "/api/auth/request-password-reset"
      : (await createPersonalProject(page)).replace("/app", "/api/v1") + "/terminal-tokens";
    await page.goto(reset ? security : integrations);
    const expire = await controlDeadline(page);
    const held = await holdRequest(page, path, (route) => route.abort());
    try {
      await button(page, label).click();
      await confirm(page, label).click();
      await held.started;
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("Working…").first()).toBeVisible();
      await expire();
      if (reset) {
        await expect(dialog.getByRole("alert")).toHaveText(
          "We could not confirm the request. Check your connection and try again.",
        );
        await confirm(page, "Cancel").click();
      } else {
        await expect(page.getByRole("main").getByRole("status")).toHaveText(
          "We could not confirm the change. Check the list before you try again.",
        );
      }
      await expect(dialog).toHaveCount(0);
      await expect(button(page, label)).toBeEnabled();
    } finally {
      held.release();
    }
  });
}

test("slow and failed checklist evidence leaves other preferences usable", async ({ page }) => {
  const user = E2E_USERS.settingsPreferences;
  await deleteE2eUsers([user.email]);
  await signUp(page, user);
  await page.goto(root);
  await withTestDatabase(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query(
        'LOCK TABLE "CompletedTimerSession", "ProjectTimerRequest" IN ACCESS EXCLUSIVE MODE',
      );
      await page.goto(preferences, { waitUntil: "commit" });
      await expect(button(page, "Dark")).toBeEnabled();
      await expect(page.getByText("Loading checklist…")).toBeVisible();
      await button(page, "Dark").click();
      await expect(button(page, "Dark")).toHaveAttribute("aria-pressed", "true");
      const cancelled = await db.query(
        "SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))",
      );
      expect(cancelled.rowCount).toBe(1);
      await expect(page.getByText("Could not load checklist.")).toBeVisible();
      await button(page, "Light").click();
      await expect(button(page, "Light")).toHaveAttribute("aria-pressed", "true");
    } finally {
      await db.query("ROLLBACK");
    }
  });
});
