import { menuItem } from "./support/frame";
import { openPersonal } from "./support/overview";
import { goBackAndSignOut } from "./support/go-back-and-sign-out";
import { herdrBaseline, herdrSignal } from "../fixtures/herdr-monitoring";
import { createHash } from "node:crypto";
import { scanAccessibility } from "./support/scan-accessibility";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";

import type { Page, Locator } from "@playwright/test";
import { herdrConsent } from "@devws/contracts/herdr-consent";
import {
  interceptEnrollment,
  enrollDevice,
  sendObservation,
  checkDeviceListDenied,
} from "./support/enrollment";
import { checkDraftSignOut, checkUnsavedSignOut, leaveWarning } from "./support/unsaved-sign-out";

test.use({ screenshot: "off" });
test.use({ viewport: { width: 320, height: 640 } });

test("enrolls and revokes a Herdr device without exposing the credential in raw reads", async ({
  page,
}) => {
  await signUp(page, E2E_USERS.herdrDevices);
  await openPersonal(page, "AI agents");
  await page.getByRole("link", { name: "Devices", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "Herdr devices" })).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(1);
  await expect(page.getByRole("textbox")).toHaveValue("");
  await expect(page.getByText("No enrolled devices.")).toBeVisible();
  expect(await page.locator("#herdr-consent p:not(:last-child)").allTextContents()).toEqual(
    herdrConsent.split("\n\n"),
  );
  await expect(page.getByRole("link", { name: "Live", exact: true })).toBeVisible();
  const consent = page.locator("#herdr-consent");
  await expect(consent).toContainText(
    "discards queued observations aged 24 hours or more at its next queue check",
  );
  await expect(consent).toContainText(
    "Files can stay on the device longer while the connector is not running.",
  );
  await expect(consent).toContainText(
    "delete queue.json and any temp-* files in the private directory specified by --state",
  );
  await expect(consent).toContainText("Press Ctrl+C");
  await expect(consent).toContainText(
    "Automatic deletion of observation history is not yet available",
  );
  await expect(consent).toContainText("Revoke the device");
  const issuance = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && response.url().endsWith("/herdr-devices"),
  );
  const enrollment = await interceptEnrollment(page);
  const enrollButton = page.getByRole("button", { name: "Enroll device", exact: true });
  await expect(enrollButton).toBeEnabled();
  await enrollButton.press("Enter");
  const issued = await issuance;
  expect(issued.status()).toBe(201);
  expect(issued.headers()["cache-control"]).toBe("no-store");
  const field = page.getByLabel("New device credential", { exact: true });
  await expect(field).toBeVisible();
  const { credential: token, marker } = enrollment();
  expect((await field.inputValue()) === marker && token !== marker).toBe(true);
  const deviceId = token.split(".")[1]!;
  const digest = createHash("sha256").update(token.split(".")[2]!).digest("hex");
  await expectNoHorizontalScroll(page);

  const rawPage = await page.request.get(page.url());
  const rawList = await page.request.get(issued.url());
  for (const response of [rawPage, rawList]) {
    expect(response.ok()).toBe(true);
    const raw = await response.text();
    expect(raw.includes(token) || raw.includes(digest)).toBe(false);
  }
  expect(rawList.headers()["cache-control"]).toBe("no-store");
  page.once("dialog", (dialog) => dialog.accept());
  await expectPageCsp(page, await page.reload());
  await expect(field).toHaveCount(0);

  const baseline = herdrBaseline([]);
  await sendObservation(token, baseline);
  await sendObservation(token, herdrSignal(baseline, 1));
  await checkDeviceListDenied(token, issued.url());
  // A second device proves the accessible names identify the individual device.
  const { id: secondId } = await enrollDevice(page, issued.url());
  await page.reload();
  const bar = page.locator(".connection-status summary").last();
  await expect(bar).toContainText("1 / 2 online");
  const label = "Unnamed device · " + deviceId.slice(0, 8);
  const row = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: label }) });
  const revoke = row.getByRole("button", {
    name: `Revoke device ${label}`,
    exact: true,
  });
  await expect(
    page.getByRole("button", {
      name: `Revoke device Unnamed device · ${secondId.slice(0, 8)}`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(row.locator("details")).not.toHaveAttribute("open");
  await row.locator("summary").press("Enter");
  await expect(row.getByText(deviceId, { exact: true })).toBeVisible();
  await expect(row.getByText("Device ID", { exact: true })).toBeVisible();
  await expect(row.getByText("Enrolled", { exact: true })).toBeVisible();
  await expect(row.getByText("State", { exact: true })).toBeVisible();
  await expect(row.getByText("Online", { exact: true })).toBeVisible();
  await expect(row.getByText("Current stream")).toBeVisible();
  await expect(row.locator("time")).toHaveText([/UTC$/, /UTC$/]);
  await expect(row.locator("time").last()).toHaveAttribute("datetime", /T.*\.\d{3}Z$/);
  await expect(revoke).toBeVisible();
  expect(await scanAccessibility(page)).toEqual([]);
  for (let step = 0; step < 15; step++) {
    if (await revoke.evaluate((button) => button === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(revoke).toBeFocused();
  await page.keyboard.press("Enter");
  const cancel = row.getByRole("button", {
    name: `Cancel revoke device ${label}`,
    exact: true,
  });
  const confirm = row.getByRole("button", {
    name: `Confirm revoke device ${label}`,
  });
  await expect(
    row.getByText(/New uploads stop.*Saved history stays.*cannot undo.*new enrollment/),
  ).toContainText(label);
  await expect(cancel).toBeFocused();
  await expect(confirm).toBeVisible();
  expect(await scanAccessibility(page)).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(revoke).toBeFocused();
  await expect(confirm).toHaveCount(0);
  await sendObservation(token, baseline);
  await page.keyboard.press("Enter");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(row.getByText("Revoked", { exact: true })).toBeVisible();
  await expect(bar).toContainText("Offline");
  await expect(row.getByRole("heading")).toBeFocused();
  await expect(row.locator("time")).toHaveCount(2);
  await expectNoHorizontalScroll(page);
  await sendObservation(token, baseline, 401);
});

const headers = { origin: BASE_URL };
const button = (page: Page | Locator, name: string) =>
  page.getByRole("button", { name, exact: true });
const field = (page: Page) => page.getByLabel("New device credential", { exact: true });
const row = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true }).locator("..");
const rename = (page: Page) => page.locator("#edit-device");
const refresh = (page: Page) => button(page, "Refresh").press("Enter");

async function setup(
  page: Page,
  user: { name: string; email: string },
  names: string[] = [],
  reply: "send" | "drop" = "send",
) {
  await page.setViewportSize({ width: 360, height: 800 });
  await signUp(page, user);
  await openPersonal(page, "AI agents");
  const path = (await page
    .getByRole("main")
    .getByRole("link", { name: "Devices", exact: true })
    .getAttribute("href"))!;
  const api = path.replace("/app/", "/api/v1/");
  async function add(name: string) {
    return (await enrollDevice(page, api, name)).id;
  }
  const ids: string[] = [];
  for (const name of names) ids.push(await add(name));
  const session = page.waitForResponse("/api/v1/me");
  await expectPageCsp(page, await page.goto(path));
  expect((await session).ok()).toBe(true);
  await expect(button(page, "Refresh")).toBeEnabled();
  const enrollment = await interceptEnrollment(page, reply);
  return { api, path, ids, add, enrollment };
}

async function checkReact(page: Page) {
  const clean = await field(page).evaluate((input: HTMLInputElement) => {
    const marker = input.value;
    const tracker = (input as HTMLInputElement & { _valueTracker?: { getValue(): string } })
      ._valueTracker;
    if (tracker?.getValue() === marker) return false;
    // Inspect React props, component state and refs without following DOM nodes.
    const seen = new Set<object>();
    function contains(value: unknown): boolean {
      if (typeof value === "string") return value.includes(marker);
      if (!value || typeof value !== "object" || value instanceof Node || seen.has(value))
        return false;
      seen.add(value);
      return Object.values(Object.getOwnPropertyDescriptors(value)).some((d) => contains(d.value));
    }
    for (const element of document.querySelectorAll("*")) {
      for (const key of Object.keys(element)) {
        if (key.startsWith("__react") && contains(Reflect.get(element, key))) return false;
      }
    }
    return true;
  });
  expect(clean).toBe(true);
}

test("keeps a named credential in this document and asks before leaving", async ({ page }) => {
  const { api, enrollment } = await setup(page, E2E_USERS.devicesCopy);
  const surfaces: string[] = [];
  const later: Promise<string>[] = [];
  let posts = 0;
  page.on("console", (msg) => surfaces.push(msg.text()));
  page.on("request", (r) => {
    surfaces.push(r.url());
    if (r.method() === "POST" && r.url().endsWith(api)) posts++;
  });
  page.on("response", (response) => {
    if (response.request().method() === "GET" && response.url().includes("/api/v1/"))
      later.push(response.text());
  });
  await page.evaluate(() => {
    let first = true;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          if (!first) throw new Error();
          first = false;
          if (value !== (document.getElementById("herdr-credential") as HTMLInputElement).value)
            throw new Error();
        },
      },
    });
  });
  const input = page.getByLabel("Device name (optional)");
  await input.fill("Private station");
  await input.press("Enter");
  await expect(field(page)).toHaveCount(0);
  expect(posts).toBe(0);
  await button(page, "Enroll device").dblclick();
  await expect(field(page)).toBeFocused();
  const { marker: token, credential } = enrollment();
  expect(token === "herdr1." + credential.split(".")[1] + "." + "A".repeat(43)).toBe(true);
  expect((await field(page).inputValue()) === token && token !== credential).toBe(true);
  await checkReact(page);
  await expect(row(page, "Private station")).toBeVisible();
  expect(posts).toBe(1);
  await button(page, "Copy").press("Enter");
  await expect(page.getByText("Credential copied.")).toHaveAttribute("role", "status");
  await button(page, "Copy").press("Enter");
  await expect(page.getByText(/Copy it by hand/)).toBeVisible();
  await expect(
    page.locator("code").filter({ hasText: "herdr login --provider herdr-core" }),
  ).toHaveCount(1);
  await expectNoHorizontalScroll(page);
  await button(page, "Rename Private station").press("Enter");
  await rename(page).fill("Work");
  await page.route("**/herdr-devices", (r) => r.abort(), { times: 1 });
  await refresh(page);
  await expect(page.getByText(/list may be out of date/)).toBeVisible();
  await expect(rename(page)).toHaveValue("Work");
  await expect(button(page, "Save Private station")).toBeDisabled();
  await refresh(page);
  await expect(button(page, "Save Private station")).toBeEnabled();
  await button(page, "Save Private station").press("Enter");
  await expect(row(page, "Work")).toContainText("Name saved.");
  expect((await field(page).inputValue()) === token).toBe(true);
  surfaces.push(
    ...(await Promise.all(later)),
    await page.evaluate(() =>
      JSON.stringify([
        location.href,
        document.title,
        localStorage,
        sessionStorage,
        history.state,
        document.cookie,
        document.body.innerText,
      ]),
    ),
  );
  expect(later.length).toBeGreaterThan(2);
  expect(surfaces.some((s) => s.includes(token) || s.includes(credential))).toBe(false);
  await checkReact(page);
  await button(page, "Open menu").click();
  await (await menuItem(page, "Sign out")).click();
  await expect(page.getByText(leaveWarning, { exact: true })).toBeVisible();
  await button(page, "Stay").click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator("#open-menu")).toBeFocused();
  const dialog = page.waitForEvent("dialog");
  const leave = page.getByRole("link", { name: "Live", exact: true }).press("Enter");
  const warning = await dialog;
  expect(warning.type()).toBe("beforeunload");
  await warning.dismiss();
  await leave;
  expect((await field(page).inputValue()) === token).toBe(true);
  await button(page, "Hide credential").press("Enter");
  await expect(field(page)).toHaveCount(0);
  await refresh(page);
  await expect(button(page, "Enroll device")).toBeEnabled();
  await expect(field(page)).toHaveCount(0);
});

test("clears credentials on Back and Forward and hides private data after sign-out", async ({
  page,
}) => {
  const { path } = await setup(page, E2E_USERS.devicesLeave, ["Private station"]);
  async function enroll() {
    await button(page, "Enroll device").press("Enter");
    await expect(field(page)).toBeVisible();
    await expect(row(page, "Private station")).toBeVisible();
    page.once("dialog", (d) => d.accept());
  }
  await page.evaluate(() => history.pushState(history.state, "", "#enroll-device"));
  await button(page, "Enroll device").press("Enter");
  await expect(field(page)).toBeVisible();
  await page.goBack();
  await expect(field(page)).toHaveCount(0);
  await expect(button(page, "Enroll device")).toBeEnabled();
  await enroll();
  await page.goBack();
  await expect(page).toHaveURL(/herdr-monitoring$/);
  await page.goBack();
  await expect(page).toHaveURL("/app");
  await page.goForward();
  await expect(page).toHaveURL(/herdr-monitoring$/);
  await page.goForward();
  await expect(page).toHaveURL(path);
  await expect(button(page, "Enroll device")).toBeEnabled();
  await expect(field(page)).toHaveCount(0);
  await enroll();
  await page.getByRole("link", { name: "Live", exact: true }).press("Enter");
  await expect(page).toHaveURL(/herdr-monitoring$/);
  await page.goBack();
  await expect(row(page, "Private station")).toBeVisible();
  await expect(field(page)).toHaveCount(0);
  await goBackAndSignOut(page);
  await page.goForward();
  await expect(page).toHaveURL(/sign-in/);
  await expect(page.locator("body")).not.toContainText("Private station");
});

test("checks limits, clears a name and protects an unsaved rename", async ({ page }, info) => {
  const { ids } = await setup(page, E2E_USERS.devicesDraft, ["North", "South"]);
  await button(page, "Rename North").press("Enter");
  const input = rename(page);
  await expect(input).toHaveValue("North");
  await expect(input).toBeFocused();
  const save = button(page, "Save North");
  const max = "🖥".repeat(60);
  await input.fill(" " + max + "X");
  await expect(save).toBeDisabled();
  await input.fill("\u0301");
  await save.press("Enter");
  await expect(row(page, "North")).toContainText("server refused");
  await expect(input).toHaveValue("\u0301");
  await input.fill(" " + max + " ");
  await save.press("Enter");
  await expect(row(page, max)).toContainText("Name saved.");
  await expect(row(page, max).getByRole("heading")).toBeFocused();
  await expect(row(page, max).getByRole("heading")).toBeInViewport({ ratio: 1 });
  await expect(row(page, max).getByRole("status")).toHaveText("North · Name saved.");
  await expect(row(page, max).getByRole("status")).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(page);
  await expect(button(page, "Rename " + max)).toBeEnabled();
  await button(page, "Rename " + max).press("Enter");
  await button(page, "Remove name " + max).press("Enter");
  await expect(row(page, "Unnamed device · " + ids[0]!.slice(0, 8))).toContainText("Name removed.");
  await expect(button(page, "Rename South")).toBeEnabled();
  await button(page, "Rename South").press("Enter");
  await input.fill("Unsaved");
  const dialog = page.waitForEvent("dialog");
  const leaving = page.getByRole("link", { name: "Live", exact: true }).press("Enter");
  await (await dialog).dismiss();
  await leaving;
  await checkUnsavedSignOut(page, input, true, info);
});

test("uses the last server list after each lost answer without repeating the change", async ({
  page,
}) => {
  const { api, add } = await setup(page, E2E_USERS.devicesLost, [], "drop");
  const bar = page.locator(".connection-status summary").last();
  await expect(bar).toContainText("Not connected");
  let reads = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/connection-status?")) reads++;
  });
  const changes: string[] = [];
  await page.route("**/herdr-devices**", async (route) => {
    const method = route.request().method();
    if (method === "GET") return route.continue();
    changes.push(method);
    if (method === "POST") return route.fallback();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await response.dispose();
    await route.abort();
  });
  const input = page.getByLabel("Device name (optional)");
  await input.fill("Office");
  await button(page, "Enroll device").press("Enter");
  await expect(page.getByText(/Revoke any new device/)).toBeInViewport();
  await expect(input).toHaveValue("Office");
  await input.fill("Other desk");
  await checkDraftSignOut(page, true);
  await expect(input).toHaveValue("Other desk");
  await expect(field(page)).toHaveCount(0);
  await button(page, "Rename Office").press("Enter");
  await rename(page).fill("Desk");
  await button(page, "Save Office").press("Enter");
  const desk = row(page, "Desk");
  await expect(desk.getByRole("status")).toContainText("Office · The server did not confirm");
  await checkDraftSignOut(page, true);
  await expect(button(page, "Save Office")).toBeDisabled();
  await button(page, "Cancel rename Office").press("Enter");
  await expect(bar).toContainText("Offline");
  await button(page, "Revoke device Desk").press("Enter");
  await button(page, "Confirm revoke device Desk").press("Enter");
  await expectRevoked(page, "Desk");
  await expect(bar).toContainText("Not connected");
  await refresh(page);
  await expect(button(page, "Refresh")).toBeEnabled();
  expect(reads).toBe(3);
  expect(changes).toEqual(["POST", "PATCH", "DELETE"]);
  const list = (await (await page.request.get(api)).json()).data;
  expect(list).toHaveLength(1);
  expect(list[0].revokedAt).toBeTruthy();
  await add("Studio");
  await bar.press("Enter");
  await expect(button(page, "Rename Studio")).toBeVisible();
  await expect(input).toHaveValue("Other desk");
  expect(reads).toBe(4);
  await page.keyboard.press("Escape");
  await button(page, "Revoke device Studio").press("Enter");
  await add("Annex");
  await bar.press("Enter");
  await expect(button(page, "Rename Annex")).toBeVisible();
  await expect(button(page, "Confirm revoke device Studio")).toBeEnabled();
  expect(reads).toBe(5);
});

async function expectRevoked(page: Page, name: string) {
  const device = row(page, name);
  await expect(device.getByRole("status")).toHaveText(name + " · Device revoked.");
  await expect(device.getByRole("heading")).toBeFocused();
  await expect(device.getByRole("heading")).toBeInViewport({ ratio: 1 });
  await expect(device.getByRole("status")).toBeInViewport({ ratio: 1 });
  await expect(device.getByText("Revoked at")).toBeVisible();
  await expect(device.getByText("Offline")).toHaveCount(0);
  await expect(device.getByRole("button", { name: /revoke device/i })).toHaveCount(0);
  await expect(button(page, "Rename " + name)).toHaveCount(1);
}

test("keeps one sign-out warning until both the credential and rename draft are gone", async ({
  page,
}) => {
  await setup(page, E2E_USERS.devicesWarnings);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByLabel("Device name (optional)").fill("West");
  await button(page, "Enroll device").press("Enter");
  await expect(button(page, "Rename West")).toBeEnabled();
  await button(page, "Rename West").press("Enter");
  await rename(page).fill("New West");
  await (await menuItem(page, "Sign out")).click();
  const credential = page.getByText(/Save the credential before you hide it, leave or sign out/);
  const draft = page.getByText(leaveWarning, { exact: true });
  await expect(credential).toBeVisible();
  await expect(draft).toBeVisible();
  const old = await field(page).elementHandle();
  await button(page, "Hide credential").click();
  await menuItem(page, "Sign out");
  await expect(credential).toHaveCount(0);
  await expect(draft).toBeVisible();
  await expect(button(page, "Sign out anyway")).toBeVisible();
  expect(await old!.evaluate((input: HTMLInputElement) => !input.isConnected && !input.value)).toBe(
    true,
  );
  await button(page, "Cancel rename West").press("Enter");
  await menuItem(page, "Sign out");
  await expect(draft).toHaveCount(0);
  await expect(button(page, "Sign out anyway")).toHaveCount(0);
});

test("keeps confirmed changes when the next summary fails and retires the credential", async ({
  page,
}) => {
  const { enrollment } = await setup(page, E2E_USERS.devicesConfirmed);
  await page.getByLabel("Device name (optional)").fill("Desk");
  await button(page, "Enroll device").press("Enter");
  await expect(button(page, "Rename Desk")).toBeEnabled();
  await button(page, "Rename Desk").press("Enter");
  await rename(page).fill("Lab");
  const failed = page.getByText(/list may be out of date/);
  const summary = "**/herdr-alerts/summary";
  async function failAfterConfirmation(action: string, check: () => Promise<void>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      summary,
      async (r) => {
        await gate;
        await r.abort();
      },
      { times: 1 },
    );
    await button(page, action).press("Enter");
    try {
      await check();
    } finally {
      release();
    }
    await expect(failed).toBeVisible();
    await check();
  }
  await failAfterConfirmation("Save Desk", () =>
    expect(row(page, "Lab").getByRole("status")).toHaveText("Desk · Name saved."),
  );
  await refresh(page);
  await expect(button(page, "Revoke device Lab")).toBeEnabled();
  await button(page, "Revoke device Lab").press("Enter");
  await failAfterConfirmation("Confirm revoke device Lab", () => expectRevoked(page, "Lab"));
  await expect(field(page)).toBeVisible();
  expect((await field(page).inputValue()) === enrollment().marker).toBe(true);
  await expect(
    page.getByText(
      "This device is revoked. Its credential no longer works. Enroll the device again.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(button(page, "Copy")).toHaveCount(0);
  await expect(button(page, "Hide credential")).toBeVisible();
  await expect(page.getByText("Connect Herdr Core")).toHaveCount(0);
  await expect(page.locator("code")).toHaveCount(0);
  await refresh(page);
  await expect(failed).toHaveCount(0);
  await expect(row(page, "Lab").getByRole("status")).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ),
  ).toBe(true);
  await button(page, "Open menu").click();
  await (await menuItem(page, "Sign out")).click();
  await expect(page).toHaveURL(/sign-in/);
});

test("keeps a revocation from the pre-save list if the next list fails", async ({ page }) => {
  const { api, enrollment } = await setup(page, E2E_USERS.devicesPreSave, ["Desk"]);
  await page.getByLabel("Device name (optional)").fill("New");
  await button(page, "Enroll device").press("Enter");
  await expect(button(page, "Rename Desk")).toBeEnabled();
  const other = await page.context().newPage();
  const id = enrollment().marker.split(".")[1];
  expect((await other.request.delete(api + "/" + id, { headers, data: {} })).ok()).toBe(true);
  await other.close();
  await button(page, "Rename Desk").press("Enter");
  await rename(page).fill("West");
  let reads = 0;
  await page.route("**/herdr-devices", (route) =>
    ++reads === 2 ? route.abort() : route.continue(),
  );
  await button(page, "Save Desk").press("Enter");
  await expect(page.getByText(/list may be out of date/)).toBeVisible();
  expect(reads).toBe(2);
  await expect(row(page, "West").getByRole("status")).toHaveText("Desk · Name saved.");
  await expect(button(page, "Revoke device New")).toHaveCount(0);
  await expect(
    page.getByText(
      "This device is revoked. Its credential no longer works. Enroll the device again.",
    ),
  ).toBeVisible();
  await expect(button(page, "Copy")).toHaveCount(0);
  await expect(page.getByText("Connect Herdr Core")).toHaveCount(0);
  await expect(field(page)).toBeVisible();
  await page.getByText("Revoked (1)", { exact: true }).press("Enter");
  await expect(row(page, "New").getByText("Revoked at")).toBeVisible();
});

test("closes a revoke question when another tab revokes the device", async ({ page }) => {
  const { api, ids } = await setup(page, E2E_USERS.devicesOutside, ["West"]);
  await button(page, "Revoke device West").press("Enter");
  const other = await page.context().newPage();
  expect((await other.request.delete(api + "/" + ids[0], { headers, data: {} })).ok()).toBe(true);
  await other.close();
  await page.route("**/herdr-alerts/summary", (r) => r.abort(), { times: 1 });
  await refresh(page);
  await expectRevoked(page, "West");
  await expect(page.getByText(/list may be out of date/)).toBeVisible();
  await refresh(page);
  await expect(button(page, "Rename West")).toBeEnabled();
});

test("checks changed devices before writing and keeps the original question across a read", async ({
  page,
}) => {
  await page.clock.install();
  const { api, ids, add } = await setup(page, E2E_USERS.devicesRace, ["Studio", "Office"]);
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes(api) && r.method() !== "GET") writes.push(r.method());
  });
  const other = await page.context().newPage();
  const path = api + "/" + ids[0];
  await button(page, "Rename Studio").press("Enter");
  await rename(page).fill("Draft");
  await page.route("**/herdr-devices", (r) => r.abort(), { times: 1 });
  await button(page, "Save Studio").press("Enter");
  await expect(row(page, "Studio")).toContainText("No change was sent.");
  await expect(rename(page)).toHaveValue("Draft");
  await refresh(page);
  await expect(button(page, "Save Studio")).toBeEnabled();
  expect((await other.request.patch(path, { headers, data: { name: "Lab" } })).ok()).toBe(true);
  await button(page, "Save Studio").press("Enter");
  await expect(row(page, "Lab")).toContainText("This device changed.");
  await expect(rename(page)).toHaveValue("Draft");
  await expect(button(page, "Cancel rename Studio")).toBeEnabled();
  await button(page, "Cancel rename Studio").press("Enter");
  await button(page, "Revoke device Lab").press("Enter");
  await expect(button(page, "Rename Office")).toBeDisabled();
  expect((await other.request.patch(path, { headers, data: { name: "Library" } })).ok()).toBe(true);
  await refresh(page);
  await expect(row(page, "Library")).toContainText("Revoke device Lab?");
  await expect(button(page, "Confirm revoke device Lab")).toBeDisabled();
  await expect(button(page, "Cancel revoke device Lab")).toBeEnabled();
  await button(page, "Cancel revoke device Lab").press("Enter");
  await expect(button(page, "Revoke device Library")).toBeFocused();
  await other.close();
  expect(writes).toEqual([]);

  await page.clock.pauseAt(new Date(Date.now() + 2000));
  const reads: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/herdr-")) reads.push(r.method());
  });
  await page.clock.fastForward(61000);
  expect(reads).toEqual([]);
  const office = button(page, "Rename Office");
  await office.hover();
  await page.mouse.down();
  await add("Annex");
  await refresh(page);
  await expect(row(page, "Annex")).toBeVisible();
  expect(reads).toEqual(["GET", "GET", "GET"]);
  await page.clock.fastForward(501);
  await office.hover();
  await page.mouse.up();
  await expect(office).toBeEnabled();
  await add("Hall");
  await refresh(page);
  await expect(row(page, "Hall")).toBeVisible();
  await page.clock.fastForward(450);
  await office.hover();
  await page.mouse.down();
  await page.clock.fastForward(60);
  await page.mouse.up();
  await expect(office).toBeEnabled();
  await office.click();
  await expect(rename(page)).toHaveValue("Office");
});

test("shows the latest twenty checks, distinct labels, revoked names and weekly history", async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const names = [
    "First",
    ...Array.from({ length: 16 }, (_, i) => "Station " + (i + 1)),
    "Library",
    "North desk",
    "North  Desk",
    "Studio",
  ];
  const { api, path, ids } = await setup(page, E2E_USERS.devicesList, names);
  const listed = page.getByRole("list", { name: "Herdr device list" }).getByRole("listitem");
  await expect(listed).toHaveCount(21);
  await expect(listed.first().getByRole("heading")).toHaveText("Studio");
  await expect(listed.last().getByRole("heading")).toHaveText("First");
  await expect(listed.last()).toContainText("Not checked");
  await expect(listed.last()).not.toContainText("Offline");
  await expect(row(page, "Studio")).toContainText("Offline");
  await expect(row(page, "Studio")).toContainText("Awaiting baseline");
  await expect(row(page, "Studio")).toContainText("No heartbeat yet");
  for (const i of [18, 19]) {
    const label = names[i] + " · " + ids[i]!.slice(-8);
    await expect(button(page, "Rename " + label)).toBeVisible();
    expect(await row(page, label).locator("h3 bdi").textContent()).toBe(label);
  }
  expect((await page.request.delete(api + "/" + ids[17], { headers, data: {} })).ok()).toBe(true);
  await refresh(page);
  const group = page.getByText("Revoked (1)", { exact: true });
  await expect(group).toBeVisible();
  await expect(row(page, "Library")).toBeHidden();
  await group.press("Enter");
  await expect(button(page, "Rename Library")).toBeEnabled();
  await button(page, "Rename Library").press("Enter");
  await rename(page).fill("Old library");
  await group.press("Enter");
  await expect(rename(page)).toBeHidden();
  await checkDraftSignOut(page, true);
  await group.press("Enter");
  await expect(rename(page)).toHaveValue("Old library");
  await button(page, "Save Library").press("Enter");
  await expect(row(page, "Old library")).toContainText("Revoked at");
  const history = page.getByRole("link", { name: "History Old library" });
  await expect(history).toHaveAttribute(
    "href",
    path.replace("herdr-devices", "herdr-monitoring/history?period=week&deviceId=" + ids[17]),
  );
  await history.press("Enter");
  await expect(page.getByRole("combobox", { name: "Device", exact: true })).toHaveValue(ids[17]!);
  const tabs = page.getByRole("navigation", { name: "AI agent views" });
  await tabs.getByRole("link", { name: "Devices", exact: true }).press("Enter");
  await expect(tabs.getByRole("link").nth(4)).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("AI agents");
  await expect(page.getByText(/^Checked at/)).toHaveText(/^Checked at .* UTC$/);
  await expect(button(page, "Rename Studio")).toBeEnabled();
  await button(page, "Rename Studio").press("Enter");
  await rename(page).fill("Studio workstation");
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: width === 360 ? 980 : 960 });
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate(() => window.scrollTo(0, 0));
      await expectNoHorizontalScroll(page);
      await expect(field(page)).toHaveCount(0);
      if (width === 1440)
        await expect(page.getByRole("link", { name: "AI agents", exact: true })).toHaveAttribute(
          "aria-current",
          "location",
        );
      expect(await scanAccessibility(page)).toEqual([]);
      await page.screenshot({
        path: info.outputPath("list-" + width + "-" + colorScheme + ".png"),
      });
    }
  }
  await button(page, "Cancel rename Studio").press("Enter");
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: width === 360 ? 980 : 960 });
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      const clip = await page.locator("#enroll-device").evaluate((section) => {
        const { top, height } = section.getBoundingClientRect();
        return {
          x: 0,
          y: Math.floor(top + scrollY) - 12,
          width: innerWidth,
          height: Math.ceil(height) + 24,
        };
      });
      await page.screenshot({
        clip,
        fullPage: true,
        path: info.outputPath("enroll-" + width + "-" + colorScheme + ".png"),
      });
    }
  }
});
