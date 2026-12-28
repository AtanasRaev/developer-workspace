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
  prepareSettingsMember,
  seedWorkspacePageTeams,
  setE2ePlatformRole,
} from "./support/test-db";

const root = "/app/settings";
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
    ["Billing", "Free plan"],
    ["Data", "Workspace export"],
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
      const url = name === "Account" ? root : root + "?tab=" + name.toLowerCase();
      await page.setViewportSize({ width: 1440, height: 940 });
      await expectPageCsp(page, await page.goto(url));
      await expect(page).toHaveTitle("Account settings · DevAxis");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Account settings");
      await expect(
        page.getByRole("navigation", { name: "Settings", exact: true }).getByRole("link"),
      ).toHaveText(tabs.map(([label]) => label));
      await expect(page.locator("main a[aria-current=page]")).toHaveText(name);
      await expect(page.getByRole("button", { name: "Send feedback" })).toBeVisible();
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
  await expect(page.locator("main a[aria-current=page]")).toHaveText("Data");
  await expect(page.getByRole("list", { name: "Workspaces for export" })).toContainText(
    "Export Team 1",
  );
  await expect(page.getByRole("link", { name: "First workspace page" })).toHaveAttribute(
    "href",
    root + "?tab=data",
  );
});

test("a Team Member without a workspace sees account settings and only authorized export links", async ({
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
    await page.goto(preferences);
    await expect(page.getByRole("switch")).toHaveCount(4);
    await page.getByRole("link", { name: "Data", exact: true }).click();
    await expect(page.getByRole("link", { name: "Download personal export" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Workspaces for export" })).not.toContainText(
      "Studio",
    );
    await expect(
      page.getByRole("link", { name: "View your submissions and their status" }),
    ).toHaveAttribute("href", root + "/feedback");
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
    await expect(page.getByText("Password changed.", { exact: true })).toBeVisible();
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
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "Password changed. Sign in with your new password.",
    );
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
        await expect(page.getByText("Password changed.", { exact: true })).toBeVisible();
        release();
        expect(await late).toBe(401);
        const label = "Sign out other sessions";
        await button(page, label).click();
        const denied = page.waitForResponse(sessions);
        await confirm(page, label).click();
        expect((await denied).status()).toBe(401);
      }
      const notice = page.getByRole("main").getByRole("alert");
      await expect(notice).toContainText("Password changed. Sign in with your new password.");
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
    await expect(page.getByText("Password changed.", { exact: true })).toBeVisible();
    release();
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "Password changed. Sign in with your new password.",
    );
  } finally {
    release();
  }
});

test("a feedback refusal after a password change keeps the confirmation and the draft", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsFeedback);
  await openSecurity(page);
  await button(page, change).click();
  await fillPassword(page);
  await confirm(page, change).click();
  await expect(page.getByText("Password changed.", { exact: true })).toBeVisible();
  await page.context().clearCookies();
  await page.getByRole("button", { name: "Send feedback" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Message").fill("Test feedback from Settings");
  const denial = page.waitForResponse("/api/v1/feedback");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  expect((await denial).status()).toBe(401);
  await expect(dialog.getByRole("alert")).toContainText("Your session ended.");
  await expect(dialog.getByLabel("Message")).toHaveValue("Test feedback from Settings");
  await page.keyboard.press("Escape");
  const notice = page.getByRole("main").getByRole("alert");
  await expect(notice).toContainText("Password changed. Sign in with your new password.");
  await expect(notice.getByRole("link")).toHaveAttribute("href", "/sign-in");
});

// Keep each response in its own handler until the test releases it.
async function holdRequest(page: Page, path: string, respond: (route: Route) => Promise<void>) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = page.waitForRequest(path);
  // Keep interception active while the frame and the check are both in flight.
  await page.route(BASE_URL + path, async (route) => {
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

async function expectSignIn(
  page: Page,
  message = "Password changed. Sign in with your new password.",
) {
  await expectClosed(page);
  const notice = page.getByRole("main").getByRole("alert");
  await expect(notice).toContainText(message);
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
    await page.context().clearCookies();
    expire();
    await expect(page.locator("input[type=password]")).toHaveCount(3);
    for (const field of await page.locator("input[type=password]").all())
      await expect(field).toHaveValue("");
    await expect(page.getByRole("button", { name: "Working…" })).toBeDisabled();
    const checked = outcome === "Confirmed" ? page.waitForResponse(me) : null;
    release();
    if (outcome === "Refused") {
      await expect(page).toHaveURL("/sign-in");
      await expect(page.locator("#currentPassword, #newPassword, #repeat")).toHaveCount(0);
    } else if (checked) {
      expect((await checked).status()).toBe(200);
      await expectSignIn(page);
    } else {
      await expectSignIn(
        page,
        "We could not confirm the change. Try your new password first, then your old password.",
      );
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
  await expect(page.getByText("Password changed.", { exact: true })).toBeVisible();
  expire();
  await expectSignIn(page);
  const checked = page.waitForResponse(me);
  check.release();
  expect((await checked).status()).toBe(200);
  await expectSignIn(page);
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
  await expect(page.getByText("Password changed.", { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      "Password changed. We could not check this session. Use your new password to sign in again.",
    ),
  ).toBeVisible({ timeout: 14000 });
  await failed;
  expect(Date.now() - start).toBeGreaterThanOrEqual(10_000);
  check.release();
});

test("a new submission clears only its old result and preserves the confirmed change for a late 401", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.settingsRepeat);
  await openSecurity(page);
  const check = await holdRequest(page, me, (route) => route.fulfill({ status: 503, json: {} }));
  await submitChange(page);
  await check.started;
  await expectClosed(page);
  const changed = page.getByText("Password changed.", { exact: true });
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
  await expectSignIn(page);
});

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
  // The notice must also regain focus if the user opens the switch again.
  for (let visit = 0; visit < 2; visit++) {
    await page.getByRole("button", { name: "Open menu" }).click();
    const workspaces = page.waitForResponse(/\/api\/v1\/workspaces\?/);
    await page.locator("summary[aria-label^='Switch workspace']").click();
    expect((await workspaces).status()).toBe(401);
    await expect(
      page.locator("details.workspace-menu[open], #server-menu:popover-open"),
    ).toHaveCount(0);
    await expect(page.getByText(/Could not load Teams/)).toHaveCount(0);
    await expectSignIn(page);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Sign in", exact: true })).toBeFocused();
  }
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
  await expectSignIn(page, "Your session ended.");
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
