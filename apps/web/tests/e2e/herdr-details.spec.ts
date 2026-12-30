import { randomUUID } from "node:crypto";
import type { Page, TestInfo, APIRequestContext } from "@playwright/test";
import { herdrBaseline, herdrSignal, herdrObservation } from "../fixtures/herdr-monitoring";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, expectPageCsp, signUp, test } from "./support/fixtures";
import { scanAccessibility } from "./support/scan-accessibility";
import { checkUnsavedSignOut } from "./support/unsaved-sign-out";
import { setDeviceOffline, seedAlertEvents } from "./support/test-db";

const headers = { origin: BASE_URL };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const title = (page: Page) => page.getByRole("heading", { level: 1 });
const select = (page: Page) => page.getByLabel("Active profile");
const draft = (page: Page) => page.getByLabel("New name");
const profiles = "/herdr-profiles";
const assignments = profiles + "/assignments";

async function setup(
  page: Page,
  request: APIRequestContext,
  user: { name: string; email: string },
  legacy = false,
) {
  await signUp(page, user);
  const live = (await page
    .locator("main")
    .getByRole("link", { name: "AI agents" })
    .getAttribute("href"))!;
  const api = live.replace("/app/", "/api/v1/").replace("/herdr-monitoring", "");
  async function post(url: string, data: unknown) {
    const res = await page.request.post(api + url, { headers, data });
    expect(res.ok(), url).toBe(true);
    return (await res.json()).data;
  }
  const device = await post("/herdr-devices", { enroll: true, name: "North station" });
  const send = async (data: unknown) => {
    const response = await request.post("/api/v1/herdr/intake", {
      headers: { authorization: "Bearer " + device.credential },
      data,
    });
    expect(response.status()).toBe(204);
  };
  const root = live + "/agents/" + device.id + "/";
  async function start(previous?: string) {
    const base = herdrBaseline([randomUUID(), randomUUID()], new Date().toISOString());
    if (!legacy) {
      base.durableSessions = true;
      base.observations.forEach((row, i) => {
        row.slotId = String(i).repeat(64);
        if (previous) row.agentType = "claude";
      });
      if (previous) base.endedSessionIds = [previous];
    }
    await send(base);
    await send(herdrSignal(base, 1));
    return base;
  }
  const base = await start();
  const agentSessionId = base.observations[0]!.agentSessionId;
  const session = {
    deviceId: device.id,
    agentSessionId,
    firstStreamId: base.streamId,
    assignmentRevision: 0,
  };
  return {
    session,
    base,
    device,
    send,
    start,
    post,
    live,
    api,
    root,
    path: root + agentSessionId,
    other: root + base.observations[1]!.agentSessionId,
  };
}

async function views(page: Page, info: TestInfo, state: string) {
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expectNoHorizontalScroll(page);
      expect(await scanAccessibility(page)).toEqual([]);
      await page.screenshot({
        path: info.outputPath(state + "-" + width + "-" + colorScheme + ".png"),
        fullPage: true,
      });
    }
  }
}

test("names a run, confirms a new type and permanently dismisses the next suggestion", async ({
  page,
  request,
}, info) => {
  const { session, live, path, start, root } = await setup(page, request, E2E_USERS.agentDetails);
  await page.goto(live);
  const link = page.locator('a[href="' + path + '"]').first();
  await expect(link).toHaveText("Unassigned");
  const doc = page.waitForResponse(
    (r) => r.request().isNavigationRequest() && r.url() === BASE_URL + path,
  );
  await expect(page.getByText("No active targets found.")).toBeVisible();
  await link.focus();
  await expect(link).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(path);
  await expectPageCsp(page, await doc);
  await expect(title(page)).toHaveText("Unassigned");
  await expect(page.getByText("Working", { exact: true })).toBeVisible();
  await expect(page.getByText(/gives no access rights/)).toBeVisible();
  await draft(page).fill("Orion");
  await page.getByRole("combobox", { name: "Role", exact: true }).selectOption("REVIEWER");
  await button(page, "Create and assign").press("Enter");
  await expect(title(page)).toHaveText("Orion");
  await expect(page.getByText(/Codex .*Reviewer/)).toBeVisible();
  await views(page, info, "named");
  const next = await start(session.agentSessionId);
  await page.reload();
  await expect(page.getByText("Unknown", { exact: true })).toBeVisible();
  await expect(page.locator("dd").last()).toHaveText("Yes");
  await expect(page.locator("dd time").first()).toHaveAttribute("datetime", /T/);
  await page.getByRole("link", { name: "Back to AI agents" }).click();
  const note = page.getByRole("link", { name: "Same agent as before?" });
  await expect(note.locator("..")).toContainText("Unassigned");
  await expect(note.locator("..")).not.toContainText("Orion");
  await note.click();
  const id = next.observations[0]!.agentSessionId;
  await expect(page).toHaveURL(root + id);
  await expect(title(page)).toHaveText("Unassigned");
  await expect(page.getByText("Previously Orion, Reviewer. Same agent?")).toBeVisible();
  await expect(page.getByText(/Previous type: Codex.*Current type: Claude Code/)).toBeVisible();
  await views(page, info, "suggestion");
  await button(page, "Yes, same agent").press("Enter");
  await expect(title(page)).toHaveText("Orion");
  await expect(page.getByRole("heading", { name: "Name and role" })).toBeFocused();
  const last = await start(id);
  await page.goto(root + last.observations[0]!.agentSessionId);
  await button(page, "No, different agent").press("Enter");
  await expect(page.getByText(/Permanently dismiss/)).toBeVisible();
  await button(page, "Cancel").click();
  await expect(button(page, "Yes, same agent")).toBeVisible();
  await button(page, "No, different agent").click();
  await button(page, "Dismiss suggestion").press("Enter");
  await expect(button(page, "Yes, same agent")).toHaveCount(0);
  await page.reload();
  await expect(title(page)).toHaveText("Unassigned");
  await expect(button(page, "Yes, same agent")).toHaveCount(0);
});

test("keeps alerts separate when legacy and durable runs reuse a session ID", async ({
  page,
  request,
}) => {
  const { path, live, base, send, session, post } = await setup(
    page,
    request,
    E2E_USERS.agentCollision,
    true,
  );
  const { agentSessionId } = session;
  const recent = page.locator("main ol li");
  const all = page.getByRole("link", { name: "All alerts of this agent" });
  await send(herdrObservation(base, base.observations[0]!, 2, "blocked", new Date().toISOString()));
  const durable = herdrBaseline([agentSessionId], new Date().toISOString());
  durable.durableSessions = true;
  const row = durable.observations[0]!;
  row.agentType = "claude";
  row.slotId = "a".repeat(64);
  await send(durable);
  await send(herdrSignal(durable, 1));
  const nova = await post(profiles, { name: "Nova" });
  await post(assignments, {
    ...session,
    firstStreamId: durable.streamId,
    action: "assign",
    profileId: nova.id,
  });
  await page.goto(live + "/alerts");
  const codex = page
    .locator("tbody tr")
    .filter({ hasText: agentSessionId.slice(0, 8) })
    .filter({ hasText: "Codex" });
  await expect(codex).toContainText("Unassigned");
  await expect(codex.locator("a[href]")).toHaveCount(0);
  await page.goto(path);
  await expect(title(page)).toHaveText("Nova");
  await expect(page.getByText("No alerts in the last 30 days.")).toBeVisible();
  await all.click();
  await expect(page.getByRole("link", { name: /Remove agent filter/ })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(0);

  const observed = new Date().toISOString();
  await send(herdrObservation(durable, row, 2, "blocked", observed));
  const legacy = herdrBaseline([agentSessionId], new Date().toISOString());
  await send(legacy);
  await send(herdrSignal(legacy, 1));
  const latest = new Date().toISOString();
  await send(herdrObservation(legacy, legacy.observations[0]!, 2, "blocked", latest));
  await page.goto(path);
  await expect(page.getByText(/connector cannot keep names/)).toBeVisible();
  await expect(recent).toHaveCount(1);
  await expect(recent.locator("time")).toHaveAttribute("datetime", latest);
  await expect(all).toHaveCount(0);
  await page.goto(live + "/alerts");
  await expect(codex).toHaveCount(2);
  await expect(codex.locator("a[href]")).toHaveCount(0);
  await page.getByRole("link", { name: "Nova" }).click();
  await expect(title(page)).toHaveText("Nova");
  await expect(recent).toHaveCount(1);
  await expect(recent.locator("time")).toHaveAttribute("datetime", observed);
  await expect(page.locator("dl time").first()).toHaveAttribute("datetime", observed);
  await all.click();
  await expect(page.locator("tbody tr")).toHaveCount(1);
  await expect(page.locator("tbody")).toContainText("Nova");
});

test("refuses dismissal when the previous run changes from Alpha to Beta", async ({
  page,
  request,
  context,
}) => {
  const { path, root, start, session, post } = await setup(page, request, E2E_USERS.agentDismiss);
  const alpha = await post(profiles, { name: "Alpha" });
  await post(profiles, { name: "Beta" });
  await post(assignments, { ...session, action: "assign", profileId: alpha.id });
  const next = await start(session.agentSessionId);
  await page.clock.install();
  await page.goto(root + next.observations[0]!.agentSessionId);
  await expect(page.getByText(/Previously Alpha/)).toBeVisible();
  await button(page, "No, different agent").click();
  const tab = await context.newPage();
  await tab.goto(path);
  await select(tab).selectOption({ label: "Beta · Unspecified" });
  await button(tab, "Assign name").click();
  await expect(title(tab)).toHaveText("Beta");
  await tab.close();
  await page.clock.fastForward(60001);
  await expect(page.getByText(/^This agent changed/)).toBeVisible();
  await button(page, "Dismiss suggestion").click();
  await expect(page.getByText(/data changed/)).toBeVisible();
  await expect(button(page, "Dismiss suggestion")).toHaveCount(0);
  await expect(page.getByText(/Previously Beta/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Previously Beta/)).toBeVisible();
});

test("refuses a renamed profile when replacing history or assigning directly", async ({
  page,
  request,
}) => {
  const { path, other, api, post, session } = await setup(page, request, E2E_USERS.agentRename);
  const atlas = await post(profiles, { name: "Atlas" });
  const nova = await post(profiles, { name: "Nova" });
  const rename = async (revision: number, name: string) => {
    const response = await page.request.patch(api + profiles + "/" + nova.id, {
      headers,
      data: { revision, name },
    });
    expect(response.status()).toBe(200);
  };
  await post(assignments, { ...session, action: "assign", profileId: atlas.id });
  await page.goto(other);
  await select(page).selectOption({ label: "Atlas · Unspecified" });
  await button(page, "Assign name").click();
  const assignment = () =>
    page.waitForRequest((r) => r.url().endsWith(assignments) && r.method() === "POST");
  const moving = assignment();
  await button(page, "Move name").click();
  expect((await moving).postDataJSON()).toMatchObject({
    profileId: atlas.id,
    profileRevision: atlas.revision,
    moveFrom: { agentSessionId: session.agentSessionId },
  });
  await expect(title(page)).toHaveText("Atlas");
  await page.goto(path);
  await select(page).selectOption({ label: "Nova · Unspecified" });
  await button(page, "Assign name").click();
  await expect(page.getByText(/Replace the history of Atlas with Nova/)).toBeVisible();
  await rename(1, "Vega");
  await button(page, "Replace history").click();
  await expect(page.getByText(/data changed/)).toBeVisible();
  await expect(button(page, "Replace history")).toHaveCount(0);
  await expect(select(page)).toContainText("Vega");
  await expect(page.getByText(/Named Atlas until/)).toBeVisible();
  await expect(title(page)).toHaveText("Unassigned");
  await page.goto(other);
  await select(page).selectOption({ label: "Vega · Unspecified" });
  await rename(2, "Lyra");
  await button(page, "Assign name").click();
  await expect(page.getByText(/data changed/)).toBeVisible();
  await expect(select(page)).toContainText("Lyra");
  await expect(title(page)).toHaveText("Atlas");
  await draft(page).fill("Orion");
  const created = assignment();
  await button(page, "Create and assign").click();
  expect((await created).postDataJSON()).toMatchObject({ action: "assign", profileRevision: 1 });
  await expect(title(page)).toHaveText("Orion");
});

test("uses the last observation before exit even if a legacy stream reuses the ID", async ({
  page,
  request,
}) => {
  const { path, base, send, session, start } = await setup(page, request, E2E_USERS.agentExit);
  await page.clock.install();
  await page.goto(path);
  await expect(page.getByText("No active targets found.")).toBeVisible();
  const observed = new Date().toISOString();
  await send(herdrObservation(base, base.observations[0]!, 2, "blocked", observed));
  await start(session.agentSessionId);
  await page.clock.fastForward(60001);
  await expect(page.getByText("Unknown", { exact: true })).toBeVisible();
  await expect(page.locator("dl time").first()).toHaveAttribute("datetime", observed);
  const legacy = herdrBaseline([session.agentSessionId], new Date().toISOString());
  await send(legacy);
  await send(herdrSignal(legacy, 1));
  const checked = page.locator("main time").first();
  const before = await checked.getAttribute("datetime");
  await page.clock.fastForward(60001);
  await expect(checked).not.toHaveAttribute("datetime", before!);
  await expect(page.getByText("Unknown", { exact: true })).toBeVisible();
  await expect(page.locator("dl time").first()).toHaveAttribute("datetime", observed);
});

test("asks before a move, history replacement and removal", async ({ page, request }) => {
  const { path, other, post, session } = await setup(page, request, E2E_USERS.agentMove);
  const profile = await post(profiles, { name: "Atlas" });
  await post(profiles, { name: "Altair" });
  await post(assignments, { ...session, action: "assign", profileId: profile.id });
  await page.goto(other);
  await page.getByLabel("Search profiles").fill("tLA");
  await expect(select(page).locator("option")).toHaveCount(2);
  await select(page).selectOption({ label: "Atlas · Unspecified" });
  const assign = button(page, "Assign name");
  await assign.press("Enter");
  await expect(page.getByText(/Move the name from/)).toContainText(
    session.agentSessionId.slice(0, 8) + " on North station",
  );
  await button(page, "Cancel").press("Enter");
  await expect(title(page)).toHaveText("Unassigned");
  await assign.click();
  await button(page, "Move name").click();
  await expect(title(page)).toHaveText("Atlas");
  await page.goto(path);
  await expect(title(page)).toHaveText("Unassigned");
  await expect(page.getByText(/Named Atlas until .* UTC/)).toBeVisible();
  await draft(page).fill("Nova");
  await button(page, "Create and assign").click();
  await expect(page.getByText(/Replace the history of Atlas with Nova/)).toBeVisible();
  await button(page, "Cancel").click();
  await expect(title(page)).toHaveText("Unassigned");
  await select(page).selectOption({ label: "Altair · Unspecified" });
  await assign.click();
  await expect(page.getByText(/Replace the history of Atlas with Altair/)).toBeVisible();
  await button(page, "Replace history").click();
  await expect(title(page)).toHaveText("Altair");
  await button(page, "Remove name").press("Enter");
  await expect(page.getByText(/Earlier alerts and history/)).toBeVisible();
  await button(page, "Confirm removal").press("Enter");
  await expect(title(page)).toHaveText("Unassigned");
  await expect(page.getByText(/Named Atlas until/)).toHaveCount(0);
});

test("recovers lost replies without a second profile and explains name and limit conflicts", async ({
  page,
  request,
}) => {
  const { path, post } = await setup(page, request, E2E_USERS.agentRetry);
  await post(profiles, { name: "North" });
  await page.goto(path);
  const create = button(page, "Create and assign");
  const assign = button(page, "Assign name");
  await draft(page).fill("NORTH");
  await create.click();
  await expect(page.getByText(/name is taken/)).toBeVisible();
  for (const [code, text] of [
    ["profile_limit", "Delete an unused"],
    ["active_profile_limit", "Archive a profile"],
    ["profile_busy_try_again", "same button again"],
  ] as const) {
    await page.route(
      "**" + profiles,
      (r) => r.fulfill({ status: 409, json: { error: { code: "CONFLICT", details: [{ code }] } } }),
      { times: 1 },
    );
    await create.click();
    await expect(page.getByRole("status").filter({ hasText: text })).toBeVisible();
    await expect(create).toBeFocused();
  }
  let creates = 0;
  page.on("request", (r) => {
    if (r.url().endsWith(profiles) && r.method() === "POST") creates++;
  });
  await page.route(
    "**" + profiles,
    async (r) => {
      expect((await r.fetch()).status()).toBe(201);
      await r.abort();
    },
    { times: 1 },
  );
  await draft(page).fill("Dawn");
  await create.click();
  await expect(page.getByText(/did not confirm profile creation/)).toBeVisible();
  await expect(title(page)).toHaveText("Unassigned");
  await expect(create).toBeDisabled();
  await select(page).selectOption({ label: "Dawn · Unspecified" });
  await assign.click();
  await expect(title(page)).toHaveText("Dawn");
  expect(creates).toBe(1);
  await draft(page).fill("Luna");
  await page.route("**" + assignments, (r) => r.abort(), { times: 1 });
  await create.click();
  await expect(page.getByText(/Luna was created.*did not confirm the assignment/)).toBeVisible();
  await expect(create).toBeDisabled();
  await expect(select(page).locator("option:checked")).toHaveText("Luna · Unspecified");
  await assign.click();
  await expect(title(page)).toHaveText("Luna");
  expect(creates).toBe(2);
  await draft(page).fill("Polaris");
  await page.route(
    "**" + assignments,
    async (r) => {
      expect((await r.fetch()).ok()).toBe(true);
      await r.abort();
    },
    { times: 1 },
  );
  await create.click();
  await expect(title(page)).toHaveText("Polaris");
  await expect(assign).toBeDisabled();
  expect(creates).toBe(3);
});

test("keeps typed text on stale data, rejects an archived profile and warns before leaving", async ({
  page,
  request,
  context,
}) => {
  const { path, post, api } = await setup(page, request, E2E_USERS.agentStale);
  await page.clock.install();
  const p = await post(profiles, { name: "West" });
  await post(profiles, { name: "East" });
  await page.goto(path);
  await draft(page).fill("My draft");
  await select(page).selectOption({ label: "West · Unspecified" });
  const tab = await context.newPage();
  await tab.goto(path);
  await select(tab).selectOption({ label: "East · Unspecified" });
  await button(tab, "Assign name").click();
  await expect(title(tab)).toHaveText("East");
  await page.clock.fastForward(60001);
  await expect(button(page, "Show latest")).toBeVisible();
  await expect(button(page, "Assign name")).toBeEnabled();
  await button(page, "Assign name").click();
  await expect(page.getByText(/data changed/)).toBeVisible();
  await expect(title(page)).toHaveText("East");
  await expect(draft(page)).toHaveValue("My draft");
  expect(
    (
      await tab.request.patch(api + profiles + "/" + p.id, {
        headers,
        data: { archived: true, revision: p.revision },
      })
    ).ok(),
  ).toBe(true);
  await select(page).selectOption({ label: "West · Unspecified" });
  await button(page, "Assign name").click();
  await expect(
    page.getByText("The data changed. Check the latest details and try again."),
  ).toBeVisible();
  await expect(select(page).locator("option")).toHaveCount(2);
  await expect(button(page, "Assign name")).toBeDisabled();
  const dialog = page.waitForEvent("dialog").then(async (d) => {
    await d.dismiss();
    return d.type();
  });
  await page.getByRole("link", { name: "Back to AI agents" }).click({ noWaitAfter: true });
  expect(await dialog).toBe("beforeunload");

  await expect(draft(page)).toHaveValue("My draft");
});

test("legacy run, fixed links, offline and revoked devices, missing IDs and Forward after sign-out", async ({
  page,
  request,
  browser,
}) => {
  const { live, api, base, device, send, post, root, path } = await setup(
    page,
    request,
    E2E_USERS.agentLegacy,
    true,
  );
  const project = await post("/projects", { name: "Aurora", creationKey: randomUUID() });
  await send(herdrObservation(base, base.observations[0]!, 2, "blocked", new Date().toISOString()));
  await page.goto(live + "/alerts");
  await expect(
    page.locator("tbody").getByText("Unassigned", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.locator('tbody a[href*="/agents/"]')).toHaveCount(0);
  await page.goto(live);
  await page
    .locator('a[href="' + path + '"]')
    .first()
    .click();
  await expect(page).toHaveURL(path);
  await expect(page.getByText(/connector cannot keep names/)).toBeVisible();
  await expect(select(page)).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Agent session", exact: true })).toHaveCount(0);
  await page.getByLabel("Find target").fill("Aur");
  await button(page, "Search").click();
  await page.getByRole("combobox", { name: "Target", exact: true }).selectOption(project.id);
  await button(page, "Link agent session").click();
  const saved = page.getByRole("list", { name: "Saved agent links" });
  await expect(saved).toContainText("Aurora");
  await saved.getByRole("button").press("Enter");
  await expect(page.getByText("No saved links.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Agent links" })).toBeFocused();
  await page.getByLabel("Find target").fill("");
  await setDeviceOffline(device.id);
  await button(page, "Refresh").click();
  await expect(page.getByText(/North station.*Offline/)).toBeVisible();
  await expect(page.getByText("Unknown", { exact: true }).first()).toBeVisible();
  expect(
    (await page.request.delete(api + "/herdr-devices/" + device.id, { headers, data: {} })).ok(),
  ).toBe(true);
  await button(page, "Refresh").click();
  await expect(page.getByText(/North station.*Revoked/)).toBeVisible();
  await expect(button(page, "Link agent session")).toHaveCount(0);
  const foreign = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(foreign, E2E_USERS.agentForeign);
    for (const url of [path, root + randomUUID(), root + "invalid"]) {
      await foreign.goto(url);
      await expect(title(foreign)).toHaveText("Page not found");
      await expect(foreign.locator("body")).not.toContainText("North station");
    }
  } finally {
    await foreign.close();
  }
  await page.goto(root + randomUUID());
  await expect(title(page)).toHaveText("Page not found");
  await page.goto(path);
  await expect(page.getByText(/North station.*Revoked/)).toBeVisible();
  await page.goBack();
  expect((await page.request.post("/api/auth/sign-out", { headers, data: {} })).ok()).toBe(true);
  await page.goForward();
  await expect(page).toHaveURL(/sign-in/);
  await expect(page.locator("body")).not.toContainText("North station");
});

for (const failure of ["drop", "500"]) {
  test(
    "automatic read failure keeps the draft and question after " + failure,
    async ({ page, request }) => {
      const { path, api, session, post } = await setup(
        page,
        request,
        failure === "drop" ? E2E_USERS.agentDrop : E2E_USERS.agentError,
      );
      const profile = await post(profiles, { name: "Orion" });
      await post(assignments, { ...session, action: "assign", profileId: profile.id });
      await page.clock.install();
      await page.goto(path);
      await expect(page.getByText("No active targets found.")).toBeVisible();
      await button(page, "Remove name").click();
      await expect(button(page, "Confirm removal")).toBeVisible();
      await draft(page).fill("Nova");
      const checked = page.locator("main time").first();
      const before = await checked.getAttribute("datetime");
      let failures = 0;
      page.on("dialog", (dialog) => dialog.accept());
      await page.route("**/*", (route) => {
        const r = route.request();
        if (
          r.resourceType() !== "fetch" ||
          ![path, api + "/herdr-monitoring"].includes(new URL(r.url()).pathname)
        )
          return route.continue();
        failures++;
        return failure === "drop"
          ? route.abort("connectionreset")
          : route.fulfill({ status: 500, json: { error: { code: "INTERNAL_ERROR" } } });
      });
      await page.clock.fastForward(60001);
      await expect.soft(page.getByText("Data are old", { exact: true })).toBeVisible();
      expect(failures).toBe(1);
      await expect(draft(page)).toHaveValue("Nova");
      await expect(draft(page)).toBeFocused();
      await expect(button(page, "Confirm removal")).toBeVisible();
      await expect(checked).toHaveAttribute("datetime", before!);
      await page.unroute("**/*");
      await setDeviceOffline(session.deviceId);
      await page.clock.fastForward(60001);
      await expect(page.getByText(/North station.*Offline/)).toBeVisible();
      await expect(page.getByText("Unknown", { exact: true })).toBeVisible();
      await expect(page.getByText("Data are old", { exact: true })).toHaveCount(0);
      await expect(button(page, "Confirm removal")).toBeVisible();
      await expect(draft(page)).toBeFocused();
      await expect(draft(page)).toHaveValue("Nova");
    },
  );
}

function watchReads(page: Page) {
  const calls: string[] = [];
  page.on("request", (r) => {
    const { pathname, search } = new URL(r.url());
    if (r.resourceType() === "fetch") calls.push(r.method() + " " + pathname + search);
  });
  return calls;
}

test("updates only the head while visible and online and keeps the last observation", async ({
  page,
  request,
}) => {
  const { path, api, base, send, device, start, session } = await setup(
    page,
    request,
    E2E_USERS.agentHead,
  );
  await page.clock.install();
  await page.goto(path);
  await expect(page.getByText("No active targets found.")).toBeVisible();
  await expect(page.getByText(/North station.*Online/)).toBeVisible();
  const checked = page.locator("main time").first();
  const before = await checked.getAttribute("datetime");
  const observed = page.locator("dl time").first();
  const now = new Date().toISOString();
  await send(herdrObservation(base, base.observations[0]!, 2, "blocked", now));
  await draft(page).fill("Nova");
  const calls = watchReads(page);
  const get = "GET " + api + "/herdr-monitoring?profiles=true&deviceId=" + device.id;
  const minute = () => page.clock.fastForward(60001);
  const hide = (value: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    }, value);
  await minute();
  await expect(page.getByText("Needs attention", { exact: true })).toBeVisible();
  await expect(checked).not.toHaveAttribute("datetime", before!);
  await expect(observed).toHaveAttribute("datetime", now);
  await expect(button(page, "Show latest")).toHaveCount(0);
  await expect(page.getByText("No alerts in the last 30 days.")).toBeVisible();
  await expect(draft(page)).toBeFocused();
  await expect(draft(page)).toHaveValue("Nova");
  expect(calls).toEqual([get]);
  await hide(true);
  await minute();
  expect(calls).toEqual([get]);
  await start(session.agentSessionId);
  await hide(false);
  await expect(page.getByText("Unknown", { exact: true })).toBeVisible();
  await expect(observed).toHaveAttribute("datetime", now);
  expect(calls).toEqual([get, get]);
  await setDeviceOffline(device.id);
  await minute();
  await expect(page.getByText(/North station.*Offline/)).toBeVisible();
  await minute();
  await hide(true);
  await hide(false);
  expect(calls).toEqual([get, get, get]);
  await expect(draft(page)).toBeFocused();
  await expect(draft(page)).toHaveValue("Nova");
});

test("updates once a minute, queues Refresh and filters the last ten alerts by run", async ({
  page,
  request,
}) => {
  const { path, session, post, device, live, api } = await setup(
    page,
    request,
    E2E_USERS.agentRead,
  );
  const name = "N".repeat(60);
  await post(profiles, { name });
  await seedAlertEvents(device.id, new Date(), 11, session.agentSessionId);
  await seedAlertEvents(device.id, new Date(), 1, randomUUID(), "finished");
  await page.clock.install();
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(path);
  await expect(page.getByText("No active targets found.")).toBeVisible();
  await draft(page).fill("Keep this");
  const tab = await page.context().newPage();
  await tab.goto(path);
  await select(tab).selectOption({ label: name + " · Unspecified" });
  await button(tab, "Assign name").click();
  await expect(title(tab)).toHaveText(name);
  await tab.close();
  const calls = watchReads(page);
  await page.clock.fastForward(60001);
  await expect(page.getByText(/^This agent changed/)).toBeVisible();
  await expect(title(page)).toHaveText("Unassigned");
  expect(calls).toEqual(["GET " + api + "/herdr-monitoring?profiles=true&deviceId=" + device.id]);
  await expect(draft(page)).toBeFocused();
  await expect(draft(page)).toHaveValue("Keep this");
  await button(page, "Show latest").click();
  await expect(title(page)).toHaveText(name);
  await expect(button(page, "Show latest")).toHaveCount(0);
  await expect(button(page, "Refresh")).toBeFocused();
  await expect(draft(page)).toHaveValue("Keep this");
  await expectNoHorizontalScroll(page);
  await draft(page).fill("");
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let captured!: () => void;
  const waiting = new Promise<void>((resolve) => {
    captured = resolve;
  });
  await page.route(
    "**/agents/**",
    async (route) => {
      const response = await route.fetch();
      captured();
      await gate;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await button(page, "Refresh").click();
  await waiting;
  await post(assignments, { ...session, assignmentRevision: 1, action: "remove" });
  await button(page, "Refresh").click();
  resume();
  await expect(title(page)).toHaveText("Unassigned");
  const recent = page.locator("main ol li");
  await expect(recent).toHaveCount(10);
  await expect(recent.filter({ hasText: /^Error reported/ })).toHaveCount(10);
  await page.getByRole("link", { name: "All alerts of this agent" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(11);
  await expect(page.locator("tbody")).not.toContainText("Finished turn");
  await page.getByRole("link", { name: /Remove agent filter/ }).click();
  await expect(page.locator("tbody tr")).toHaveCount(12);
  await expect(page.locator("tbody")).toContainText("Finished turn");
  await expect(page.getByRole("combobox", { name: "Device", exact: true })).toHaveValue(device.id);
  await page.goto(live + "/alerts?agentSessionId=" + session.agentSessionId);
  await expect(page.getByText("Invalid alert filters or page.")).toBeVisible();
});

test("asks before sign-out with an agent draft in the narrow menu", async ({
  page,
  request,
}, info) => {
  await page.setViewportSize({ width: 360, height: 720 });
  const { path } = await setup(page, request, E2E_USERS.agentLeave);
  const session = page.waitForResponse("/api/v1/me");
  await page.goto(path);
  expect((await session).ok()).toBe(true);
  await draft(page).fill("New star");
  await page.getByLabel("Find target").fill("Aur");
  await page.getByLabel("Find target").clear();
  await checkUnsavedSignOut(page, draft(page), true, info);
});

test("signs out directly after saving an agent draft", async ({ page, request }) => {
  const { path } = await setup(page, request, E2E_USERS.agentSaved);
  const session = page.waitForResponse("/api/v1/me");
  await page.goto(path);
  expect((await session).ok()).toBe(true);
  await draft(page).fill("Orion");
  await button(page, "Create and assign").press("Enter");
  await expect(title(page)).toHaveText("Orion");
  await button(page, "Sign out").click();
  await expect(page).toHaveURL(/\/sign-in/);
});
