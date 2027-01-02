import { checkDraftSignOut } from "./support/unsaved-sign-out";
import { menuItem } from "./support/frame";
import { randomUUID } from "node:crypto";
import type { Browser, Page } from "@playwright/test";
import { BASE_URL, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, capturedMail, signUp, test } from "./support/fixtures";
import { deleteE2eUsers, seedTaskPages, withTestDatabase } from "./support/test-db";
import { scanAccessibility } from "./support/scan-accessibility";

const owner = E2E_USERS.teamPageOwner,
  member = E2E_USERS.teamPageMember,
  other = E2E_USERS.teamPageOther;
const roleChange = "Your role in this Team changed. Check the current details.";
const inbox = "/app/teams/invitations";
const headers = { origin: BASE_URL };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const submit = (page: Page, name: string) =>
  page.getByRole("dialog").last().getByRole("button", { name, exact: true });
const alert = (page: Page) => page.getByRole("main").getByRole("alert");
const details = (page: Page) =>
  page.getByRole("row").filter({ hasText: member.name }).getByRole("button");
const query = (text: string, args: string[] = []) => withTestDatabase((db) => db.query(text, args));
async function verified(actor: Page, email: string) {
  await actor.goto(inbox);
  await button(actor, "Send verification code").click();
  await expect(actor.getByText("Code sent.")).toBeVisible();
  await actor.getByLabel("Verification code").fill(await capturedMail("invitation", email));
  await button(actor, "Verify email").click();
  await expect(
    actor.getByText("No pending invitations for your verified email address."),
  ).toBeVisible();
}
const cleanup = () => deleteE2eUsers([owner.email, member.email, other.email]);
test.beforeEach(cleanup);

async function setup(page: Page, browser: Browser) {
  const guest = await browser.newPage({ baseURL: BASE_URL });
  await signUp(page, owner);
  await signUp(guest, member);
  const { workspaceId: id } = await seedTaskPages("teamPageMember");
  const base = "/app/workspaces/" + id,
    team = base + "/team",
    api = "/api/v1/workspaces/" + id;
  const membershipVersion = (await (await guest.request.get(api + "/presence")).json()).data
    .membershipVersion;
  const userId = (await (await guest.request.get("/api/v1/me")).json()).data.user.id as string;
  const target = { membershipVersion, userId };
  const drop = async () =>
    expect((await page.request.delete(api + "/members", { headers, data: target })).ok()).toBe(
      true,
    );
  return {
    guest,
    id,
    base,
    team,
    api,
    target,
    drop,
    management: team + "/management",
    invitations: team + "/invitations",
  };
}
async function offer(page: Page, api: string, email: string = other.email) {
  const response = await page.request.post(api + "/invitations", { headers, data: { email } });
  expect(response.status()).toBe(201);
  return (await response.json()).data.id as string;
}
async function missing(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText("Atlas Studio");
}

test("Team access and redirects follow current membership on every address", async ({
  page,
  browser,
}) => {
  test.setTimeout(150000);
  const { guest, id, base, team, management, invitations, drop } = await setup(page, browser);
  const outsider = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(outsider, other);
    for (const actor of [page, guest, outsider]) {
      await actor.goto("/app/invitations");
      await expect(actor).toHaveURL(inbox);
      await expect(actor.getByRole("heading", { name: "Verify your email" })).toBeVisible();
      await actor.getByRole("link", { name: "My teams" }).click();
      await expect(actor).toHaveURL("/app/teams");
      await expect(actor.getByRole("main")).toContainText(
        actor === outsider ? "No teams yet" : "Atlas Studio",
      );
    }
    await page.goto(base + "/members");
    await expect(page).toHaveURL(team);
    await page.getByRole("link", { name: "Management", exact: true }).click();
    await expect(button(page, "Rename Team")).toBeVisible();
    await expect(button(page, "Leave Team")).toHaveCount(0);
    await page.getByRole("link", { name: "Invitations", exact: true }).click();
    await expect(page).toHaveURL(invitations);
    await expect(page.getByText("No pending invitations.")).toBeVisible();
    for (const role of ["ADMIN", "MEMBER"]) {
      await query(
        'UPDATE "WorkspaceMember" SET role=$2 WHERE "workspaceId"=$1 AND role<>\'OWNER\'',
        [id, role],
      );
      await guest.goto(management);
      await expect(guest.getByRole("main")).toContainText(role === "ADMIN" ? "Admin" : "Member");
      await expect(button(guest, "Leave Team")).toHaveCount(role === "MEMBER" ? 1 : 0);
      await expect(button(guest, "Rename Team")).toHaveCount(0);
      await expect(guest.getByRole("link", { name: "Invitations", exact: true })).toHaveCount(0);
      await missing(guest, invitations);
      await missing(guest, base + "/members");
    }
    await drop();
    const personal = (await (await page.request.get("/api/v1/workspaces")).json()).data.find(
      (row: { type: string }) => row.type === "PERSONAL",
    );
    for (const suffix of ["/members", "/team/management", "/team/invitations"]) {
      for (const actor of [outsider, guest]) await missing(actor, base + suffix);
      for (const value of [personal.id, randomUUID(), "invalid"])
        await missing(page, "/app/workspaces/" + value + suffix);
    }
    await page.goto(management);
    await expect(page.getByRole("link", { name: "Open invitations" })).toBeVisible();
    await expect(button(page, "Transfer ownership")).toHaveCount(0);
  } finally {
    await guest.close();
    await outsider.close();
  }
});

test("Management, transfer, Invitations, My teams and Incoming invitations support keyboard and both themes", async ({
  page,
  browser,
}) => {
  test.setTimeout(180000);
  const { guest, api, management, invitations } = await setup(page, browser);
  const recipient = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(recipient, other);
    await verified(recipient, other.email);
    await query(
      'UPDATE "UserPreferences" SET timezone=$1 WHERE "userId" IN (SELECT id FROM "User" WHERE email IN ($2,$3))',
      ["Asia/Tokyo", owner.email, other.email],
    );
    await offer(page, api);
    const errors: string[] = [];
    for (const actor of [page, recipient])
      actor.on("console", (msg) => {
        if (/Content Security Policy/i.test(msg.text())) errors.push(msg.text());
      });
    for (const colorScheme of ["dark", "light"] as const)
      for (const width of [1440, 360]) {
        for (const actor of [page, recipient]) {
          await actor.emulateMedia({ colorScheme });
          await actor.setViewportSize({ width, height: width === 360 ? 900 : 960 });
        }
        async function check(actor: Page, view: string) {
          await expectNoHorizontalScroll(actor);
          expect(await scanAccessibility(actor)).toEqual([]);
          await actor.screenshot({
            path: test.info().outputPath([view, colorScheme, width].join("-") + ".png"),
            fullPage: view !== "transfer",
            animations: "disabled",
          });
        }
        await page.goto(management);
        const transfer = button(page, "Transfer ownership");
        await expect(transfer).toBeVisible();
        await check(page, "management");
        await transfer.focus();
        await page.keyboard.press("Enter");
        await expect(button(page, "Confirm transfer")).toBeDisabled();
        await page.getByRole("combobox").selectOption({ label: member.name });
        const modal = page.getByRole("dialog");
        await expect(modal).toContainText(
          "Transfer ownership of Atlas Studio to " +
            member.name +
            "? This takes effect immediately.",
        );
        await expect(modal.getByRole("listitem")).toHaveCount(4);
        await expect(modal).toContainText("DevAxis checks access again instead.");
        await expect(modal).toContainText("You keep access to your own sessions.");
        await check(page, "transfer");
        await page.keyboard.press("Escape");
        await expect(transfer).toBeFocused();
        await page.goto(invitations);
        await expect(page.locator("time")).toContainText("Asia/Tokyo");
        await check(page, "invitations");
        await page.goto("/app/teams");
        await expect(page.getByRole("list", { name: "My teams" })).toContainText("Atlas Studio");
        await check(page, "my-teams");
        await recipient.goto(inbox);
        await expect(recipient.locator("time")).toContainText("Asia/Tokyo");
        await check(recipient, "incoming");
      }
    expect(errors).toEqual([]);
  } finally {
    await guest.close();
    await recipient.close();
  }
});

test("Invite gives the same answer for all four unavailable addresses", async ({
  page,
  browser,
}) => {
  const { guest, api, invitations } = await setup(page, browser);
  const account = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(account, other);
    await verified(guest, member.email);
    await page.goto(invitations);
    const answers: string[] = [];
    for (const email of ["missing@example.test", other.email, member.email, other.email]) {
      if (answers.length === 3) {
        await verified(account, other.email);
        await offer(page, api);
        await page.reload();
        await expect(page.getByRole("list", { name: "Pending invitations" })).toContainText(email);
      }
      if (answers.length === 0 || answers.length === 3) await button(page, "Invite member").click();
      await expect(page.getByRole("dialog")).toContainText("No email will be sent.");
      await page.getByLabel("Invitee email").fill(email);
      const response = page.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().endsWith("/invitations"),
      );
      await submit(page, "Invite member").click();
      expect((await response).status()).toBe(409);
      await expect(alert(page)).toContainText("Check that this address belongs");
      answers.push(await alert(page).innerText());
      if (answers.length === 3) await page.getByLabel("Invitee email").clear();
    }
    expect(new Set(answers).size).toBe(1);
  } finally {
    await guest.close();
    await account.close();
  }
});

for (const action of [
  "rename",
  "transfer",
  "leave",
  "remove",
  "invite",
  "revoke",
  "accept",
  "create",
] as const) {
  test(
    action + " handles refusal, duplicate presses and lost replies before and after commit",
    async ({ page, browser }) => {
      test.setTimeout(90000);
      const { guest, team, management, invitations, api, drop, target } = await setup(
        page,
        browser,
      );
      try {
        const actor = ["leave", "accept"].includes(action) ? guest : page;
        const path = {
          rename: api,
          transfer: api + "/members",
          leave: api + "/members/self",
          remove: api + "/members",
          invite: api + "/invitations",
          revoke: api + "/invitations",
          accept: "/api/v1/team-invitations",
          create: "/api/v1/workspaces",
        }[action];
        const method = {
          rename: "PATCH",
          transfer: "PATCH",
          leave: "DELETE",
          remove: "DELETE",
          invite: "POST",
          revoke: "DELETE",
          accept: "POST",
          create: "POST",
        }[action];
        if (["invite", "revoke", "accept"].includes(action)) {
          await drop();
          await verified(guest, member.email);
          if (action !== "invite") await offer(page, api, member.email);
        }
        const address = {
          rename: management,
          transfer: management,
          leave: management,
          remove: team,
          invite: invitations,
          revoke: invitations,
          accept: inbox,
          create: "/app/teams",
        }[action];
        await actor.goto(address);
        const name = "Cedar Grove";
        if (action === "create") await actor.getByLabel("Team workspace name").fill(name);
        const writes: Record<string, string>[] = [];
        let status = 403;
        await actor.route("**" + path, async (route) => {
          if (route.request().method() !== method) return route.continue();
          writes.push(route.request().postDataJSON());
          if (status === 200) {
            const saved = await route.fetch();
            expect(saved.ok()).toBe(true);
          }
          if (status === 0 || status === 200) return route.abort();
          await route.fulfill({
            status,
            json: { error: { code: status === 403 ? "FORBIDDEN" : "CONFLICT" } },
          });
        });
        for (const failure of [403, 409, 429, 503, 0, 200]) {
          status = failure;
          const before = writes.length;
          const dialog = actor.locator("dialog[open]").last();
          if (action === "invite") {
            if (!(await dialog.isVisible())) await button(actor, "Invite member").click();
            await actor.getByLabel("Invitee email").fill(member.email);
          } else if (action === "rename") {
            if (!(await dialog.isVisible())) await button(actor, "Rename Team").click();
            await actor.getByLabel("Team name", { exact: true }).fill(name);
          } else if (action === "revoke") {
            if (!(await dialog.isVisible())) await button(actor, "Revoke invitation").click();
          } else if (action === "transfer") {
            await button(actor, "Transfer ownership").click();
            await actor.getByRole("combobox").selectOption(target.userId);
          } else if (action === "leave" || action === "remove") {
            if (action === "remove") await details(page).click();
            await button(actor, action === "leave" ? "Leave Team" : "Remove member").click();
            await expect(dialog).toContainText(member.name);
            await expect(dialog).toContainText("Atlas Studio");
            await expect(dialog).toContainText("non-billable");
            await expect(dialog).toContainText("Recorded sessions stay with the Team.");
          }
          const label = {
            rename: "Save name",
            transfer: "Confirm transfer",
            leave: "Confirm leave",
            remove: "Confirm removal",
            invite: "Invite member",
            revoke: "Confirm revocation",
            accept: "Accept invitation",
            create: before < 2 ? "Create team workspace" : "Retry creation",
          }[action];
          const control =
            action === "accept" || action === "create"
              ? button(actor, label)
              : submit(actor, label);
          await control.dblclick();
          await expect.poll(() => writes.length).toBe(before + 1);
          if (status !== 200) {
            await expect(alert(actor)).toContainText(
              status === 403
                ? "You cannot"
                : status === 429
                  ? "Request limit"
                  : status === 409
                    ? /changed|conflicts|Check that|no longer available/
                    : "did not confirm",
            );
            await expect(actor).toHaveURL(address);
            if (status === 0 || status === 503) {
              if (action === "invite") await expect(button(actor, "Invite member")).toBeEnabled();
              if (action === "rename")
                await expect(alert(actor)).toContainText("Current Team name: Atlas Studio");
            }
          }
        }
        if (action === "create" || action === "accept") {
          await expect(actor).toHaveURL(action === "accept" ? team : /\/team$/);
          await expect(actor.getByRole("main")).toContainText(
            action === "create"
              ? "This Team already existed from your earlier attempt."
              : "Sharing starts off.",
          );
          if (action === "create")
            expect(new Set(writes.slice(1).map((w) => w.creationKey)).size).toBe(1);
        } else if (action === "rename") {
          await expect(page.locator("dialog[open]")).toHaveCount(0);
          await expect(page.locator("main h2")).toHaveText(name);
          await expect(page.locator(".page-head")).toContainText(name);
        } else if (action === "transfer") {
          await expect(button(page, "Leave Team")).toBeVisible();
          await expect(button(page, "Transfer ownership")).toHaveCount(0);
        } else if (action === "leave") {
          await expect(guest).toHaveURL("/app/teams");
          await expect(guest.getByRole("main")).not.toContainText("Atlas Studio");
        } else if (action === "remove") {
          await expect(details(page)).toHaveCount(0);
          await expect(page.locator("tbody tr")).toHaveCount(1);
        } else if (action === "invite")
          await expect(page.getByRole("list", { name: "Pending invitations" })).toContainText(
            member.email,
          );
        else await expect(page.getByText("No pending invitations.")).toBeVisible();
        expect(writes).toHaveLength(6);
      } finally {
        await guest.close();
      }
    },
  );
}

test("Two Owner tabs keep typed names and show the last server name in the sidebar", async ({
  page,
  browser,
}) => {
  const { guest, management, api } = await setup(page, browser);
  const second = await page.context().newPage();
  try {
    await page.goto(management);
    await second.goto(management);
    expect((await second.request.patch(api, { headers, data: { name: "Pine Grove" } })).ok()).toBe(
      true,
    );
    await button(page, "Rename Team").click();
    const field = page.getByLabel("Team name", { exact: true });
    await expect(field).toHaveValue("Pine Grove");
    await field.fill("  Green Park  ");
    await button(second, "Rename Team").click();
    await second.getByLabel("Team name", { exact: true }).fill("Lake Road");
    await button(second, "Save name").click();
    await expect(second.locator(".page-head")).toContainText("Lake Road");
    await expect(page.getByRole("dialog")).toContainText("The Team name changed to Lake Road", {
      timeout: 12000,
    });
    await expect(field).toHaveValue("  Green Park  ");
    page.once("dialog", (prompt) => prompt.dismiss());
    await page.keyboard.press("Escape");
    await expect(field).toHaveValue("  Green Park  ");
    await button(page, "Save name").click();
    await expect(field).toHaveCount(0);
    await expect(page.locator("main h2")).toHaveText("Green Park");
    await expect(page.locator(".page-head")).toContainText("Green Park");
    await second.reload();
    await expect(second.locator("main h2")).toHaveText("Green Park");
  } finally {
    await second.close();
    await guest.close();
  }
});

test("Typed text survives navigation cancellation and disappears after sign-out and account change", async ({
  page,
  browser,
}) => {
  const { guest, invitations } = await setup(page, browser);
  const second = await page.context().newPage();
  try {
    await second.goto("/app");
    await page.goto("/app");
    await page.goto("/app/teams");
    const field = page.getByLabel("Team workspace name");
    await field.fill("Aspen Park");
    await checkDraftSignOut(page);
    for (const action of [
      () => page.getByRole("link", { name: "Incoming invitations" }).click(),
      () => page.evaluate(() => history.back()),
      () => page.evaluate(() => location.reload()),
    ]) {
      const dialog = page.waitForEvent("dialog", { timeout: 5000 });
      const running = action().catch(() => undefined);
      const warning = await dialog;
      expect(warning.type()).toBe("beforeunload");
      await warning.dismiss();
      await running;
      await expect(field).toHaveValue("Aspen Park");
    }
    await field.clear();
    await page.goto(invitations);
    await button(page, "Invite member").click();
    await page.getByLabel("Invitee email").fill(other.email);
    page.once("dialog", (prompt) => prompt.dismiss());
    await button(page, "Cancel").click();
    await expect(page.getByLabel("Invitee email")).toHaveValue(other.email);
    await (await menuItem(second, "Sign out")).click();
    await expect(second).toHaveURL("/sign-in");
    await expect(page).toHaveURL("/sign-in", { timeout: 12000 });
    for (const signedIn of [false, true]) {
      if (signedIn) await signUp(second, other);
      for (const go of [() => page.goBack(), () => page.goForward(), () => page.reload()]) {
        await go();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        expect(await page.content()).not.toContain("Atlas Studio");
      }
    }
  } finally {
    await guest.close();
    await second.close();
  }
});

test("Removal, leave and transfer cannot apply to a replacement membership", async ({
  page,
  browser,
}) => {
  const { guest, management, team, id, api, target } = await setup(page, browser);
  try {
    for (const action of ["remove", "leave", "transfer"]) {
      const actor = action === "leave" ? guest : page;
      await actor.goto(action === "remove" ? team : management);
      if (action === "remove") await details(page).click();
      await button(
        actor,
        action === "remove"
          ? "Remove member"
          : action === "leave"
            ? "Leave Team"
            : "Transfer ownership",
      ).click();
      if (action === "transfer") await actor.getByRole("combobox").selectOption(target.userId);
      const confirm = button(actor, "Confirm " + (action === "remove" ? "removal" : action));
      await expect(confirm).toBeEnabled();
      const old = (await (await guest.request.get(api + "/presence")).json()).data
        .membershipVersion;
      await query(
        'UPDATE "WorkspaceMember" SET "membershipVersion"=gen_random_uuid() WHERE "workspaceId"=$1 AND "userId"=$2',
        [id, target.userId],
      );
      const response = actor.waitForResponse(
        (r) =>
          r.url().includes(api + "/members") && ["DELETE", "PATCH"].includes(r.request().method()),
      );
      await confirm.click();
      const result = await response;
      expect(result.request().postDataJSON().membershipVersion).toBe(old);
      expect(result.status()).toBe(409);
      await expect(alert(actor)).toContainText("The membership changed");
      expect((await guest.request.get(api + "/presence")).ok()).toBe(true);
    }
  } finally {
    await guest.close();
  }
});

test("When another tab transfers ownership, private dialogs close and history rechecks access", async ({
  page,
  browser,
}) => {
  const { guest, management, invitations, team, target, api } = await setup(page, browser);
  const second = await page.context().newPage();
  try {
    await page.goto(invitations);
    await page.goto(management);
    await button(page, "Transfer ownership").click();
    await page.getByRole("combobox").selectOption(target.userId);
    await second.goto(invitations);
    await button(second, "Invite member").click();
    await second.getByLabel("Invitee email").fill(other.email);
    expect((await second.request.patch(api + "/members", { headers, data: target })).ok()).toBe(
      true,
    );
    await expect(button(page, "Leave Team")).toBeVisible({ timeout: 12000 });
    await expect(second.getByRole("heading", { name: "Page not found" })).toBeVisible({
      timeout: 12000,
    });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await page.goForward();
    await expect(button(page, "Leave Team")).toBeVisible();
    await page.reload();
    await button(page, "Leave Team").click();
    await expect(button(page, "Confirm leave")).toBeVisible();
    await second.goto(team);
    await second.goto(management);
    await button(second, "Leave Team").click();
    await button(second, "Confirm leave").click();
    await expect(second).toHaveURL("/app/teams");
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible({
      timeout: 12000,
    });
    for (const go of [() => second.goBack(), () => second.goForward(), () => second.reload()]) {
      await go();
      await expect(second.getByRole("main")).toBeVisible();
      expect(await second.content()).not.toContain("Atlas Studio");
    }
  } finally {
    await second.close();
    await guest.close();
  }
});

test("Only Members across all roster pages can receive ownership and equal names identify different records", async ({
  page,
  browser,
}) => {
  const { guest, id, management, invitations, target } = await setup(page, browser);
  const suffix = randomUUID() + ".example.test";
  try {
    await query(
      `WITH people AS (
 INSERT INTO "User" (id,name,email,"updatedAt")
 SELECT gen_random_uuid(),CASE WHEN i=1 THEN $2 WHEN i=2 THEN 'Alex' ELSE repeat('R',100) END,
 i::text||'@'||$3,now() FROM generate_series(1,99)i RETURNING id,name)
 INSERT INTO "WorkspaceMember" ("workspaceId","userId",role,"updatedAt")
 SELECT $1,id,(CASE WHEN name='Alex' THEN 'ADMIN' ELSE 'MEMBER' END)::"WorkspaceRole",now() FROM people`,
      [id, member.name, suffix],
    );
    await query(`UPDATE "Workspace" SET name=repeat('M',200) WHERE id=$1`, [id]);
    await page.setViewportSize({ width: 360, height: 720 });
    await page.goto(management);
    await button(page, "Transfer ownership").click();
    const select = page.getByRole("combobox");
    await expect(select.locator("option")).toHaveCount(100);
    await expect(select).not.toContainText("Alex");
    const matches = select.locator("option").filter({ hasText: member.name });
    await expect(matches).toHaveCount(2);
    expect(new Set(await matches.allTextContents()).size).toBe(2);
    await select.selectOption(target.userId);
    await expect(page.getByRole("dialog").locator("p").first()).toContainText(
      target.userId.slice(-8),
    );
    await expectNoHorizontalScroll(page);
    await page.keyboard.press("Escape");
    await query(
      `INSERT INTO "TeamInvitation" (id,"workspaceId","inviteeId","issuedById",email,"createdAt","expiresAt")
 SELECT gen_random_uuid(),w.id,u.id,w."ownerId",repeat('a',64)||'@'||repeat('x',62)||'.'||repeat('y',62)||'.'||repeat('z',60)||'.eu',now(),now()+interval '7 days'
 FROM "User" u,"Workspace" w WHERE w.id=$1 AND u.email LIKE '%@'||$2 LIMIT 50`,
      [id, suffix],
    );
    await page.goto(invitations);
    await expect(
      page.getByRole("list", { name: "Pending invitations" }).getByRole("listitem"),
    ).toHaveCount(50);
    await expectNoHorizontalScroll(page);
  } finally {
    await guest.close();
    await query("DELETE FROM \"User\" WHERE email LIKE '%@'||$1", [suffix]);
  }
});

test("An expired, revoked or accepted invitation cannot create another membership", async ({
  page,
  browser,
}) => {
  const { guest, drop, api, invitations } = await setup(page, browser);
  try {
    await drop();
    await verified(guest, member.email);
    for (const state of ["expired", "revoked", "accepted"]) {
      const invitationId = await offer(page, api, member.email);
      await guest.goto(inbox);
      await expect(button(guest, "Accept invitation")).toBeVisible();
      await page.goto(invitations);
      await button(page, "Revoke invitation").click();
      await expect(page.getByRole("dialog")).toContainText(member.email);
      if (state === "expired")
        await query(
          `UPDATE "TeamInvitation" SET "createdAt"=now()-interval '8 days',"expiresAt"=now()-interval '1 day' WHERE id=$1`,
          [invitationId],
        );
      else if (state === "revoked")
        expect(
          (
            await page.request.delete(api + "/invitations", { headers, data: { invitationId } })
          ).ok(),
        ).toBe(true);
      else
        expect(
          (
            await guest.request.post("/api/v1/team-invitations", {
              headers,
              data: { invitationId },
            })
          ).ok(),
        ).toBe(true);
      await button(page, "Confirm revocation").click();
      await expect(alert(page)).toContainText("no longer available");
      await expect(page.getByText("No pending invitations.")).toBeVisible();
      await button(guest, "Accept invitation").click();
      await expect(alert(guest)).toContainText("no longer available");
      await expect(button(guest, "Accept invitation")).toHaveCount(0);
      expect((await guest.request.get(api)).ok()).toBe(state === "accepted");
    }
  } finally {
    await guest.close();
  }
});

for (const mode of ["leaves", "is removed"]) {
  test(
    "A Member who " + mode + " disappears from open transfer and removal dialogs",
    async ({ page, browser }) => {
      const { guest, management, team, drop, target, api } = await setup(page, browser);
      const second = await page.context().newPage();
      try {
        await second.goto(team);
        await details(second).click();
        await button(second, "Remove member").click();
        await expect(button(second, "Confirm removal")).toBeEnabled();
        await page.goto(management);
        await button(page, "Transfer ownership").click();
        await page.getByRole("combobox").selectOption(target.userId);
        await guest.goto(management);
        await button(guest, "Leave Team").click();
        await expect(button(guest, "Confirm leave")).toBeEnabled();
        if (mode === "leaves")
          expect(
            (
              await guest.request.delete(api + "/members/self", {
                headers,
                data: { membershipVersion: target.membershipVersion },
              })
            ).ok(),
          ).toBe(true);
        else await drop();
        await expect(button(page, "Confirm transfer")).toBeDisabled({ timeout: 12000 });
        await expect(page.getByRole("combobox")).toHaveValue("");
        await expect(page.getByRole("dialog")).toContainText("The membership changed");
        await expect(button(second, "Confirm removal")).toBeDisabled({ timeout: 12000 });
        await expect(second.locator("dialog[open]").last()).toContainText("The membership changed");
        await page.keyboard.press("Escape");
        await second.keyboard.press("Escape");
        await expect(page.getByRole("link", { name: "Open invitations" })).toBeVisible({
          timeout: 12000,
        });
        await expect(button(page, "Confirm transfer")).toHaveCount(0);
        await expect(second.getByRole("dialog")).toHaveCount(0, { timeout: 12000 });
        await expect(guest.getByRole("heading", { name: "Page not found" })).toBeVisible({
          timeout: 12000,
        });
        expect(await guest.content()).not.toContain("Atlas Studio");
      } finally {
        await guest.close();
        await second.close();
      }
    },
  );
}

test("A changed Team name requires a new acceptance choice, even with two equal names", async ({
  page,
  browser,
}) => {
  const { guest, api, team, invitations, drop } = await setup(page, browser);
  const second = await page.context().newPage();
  try {
    await drop();
    await verified(guest, member.email);
    const first = await offer(page, api, member.email);
    const created = await page.request.post("/api/v1/workspaces", {
      headers,
      data: { name: "Atlas Studio", creationKey: randomUUID() },
    });
    expect(created.status()).toBe(201);
    const another = "/api/v1/workspaces/" + (await created.json()).data.id;
    const otherId = await offer(page, another, member.email);
    await guest.goto(inbox);
    const list = guest.getByRole("list", { name: "Pending team invitations" });
    await expect(list.getByRole("listitem")).toHaveCount(2);
    const firstRow = list.getByRole("listitem").filter({ hasText: first.slice(-8) });
    await expect(firstRow).toContainText("Atlas Studio");
    await expect(list).toContainText(otherId.slice(-8));
    await page.goto(invitations);
    await button(page, "Revoke invitation").click();
    await second.goto("/app/settings");
    expect(
      (
        await second.request.patch("/api/v1/me/preferences", {
          headers,
          data: { timezone: "Asia/Kathmandu" },
        })
      ).ok(),
    ).toBe(true);
    expect((await second.request.patch(api, { headers, data: { name: "Blue Bay" } })).ok()).toBe(
      true,
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.locator("time")).toContainText("Asia/Kathmandu");
    await expect(page.getByRole("dialog")).toContainText("Blue Bay");
    await button(page, "Cancel").click();
    await firstRow.getByRole("button").click();
    await expect(alert(guest)).toContainText("The Team name changed");
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await list.getByRole("listitem").filter({ hasText: "Blue Bay" }).getByRole("button").dblclick();
    await expect(guest).toHaveURL(team);
    await guest.goto(inbox);
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await expect(list).toContainText("Atlas Studio");
  } finally {
    await second.close();
    await guest.close();
  }
});

for (const form of ["invite", "rename", "create"]) {
  test(
    form + " gives focus to each refusal once and keeps focus during corrections",
    async ({ page, browser }) => {
      const { guest, invitations, management } = await setup(page, browser);
      try {
        await page.goto(
          form === "invite" ? invitations : form === "rename" ? management : "/app/teams",
        );
        if (form !== "create")
          await button(page, form === "invite" ? "Invite member" : "Rename Team").click();
        const field = page.getByLabel(
          form === "invite"
            ? "Invitee email"
            : form === "rename"
              ? "Team name"
              : "Team workspace name",
          { exact: true },
        );
        const save =
          form === "create"
            ? button(page, "Create team workspace")
            : submit(page, form === "invite" ? "Invite member" : "Save name");
        for (const corrected of ["new@example.test", "next@example.test"]) {
          await field.fill(
            form === "invite"
              ? "missing@example.test"
              : form === "rename"
                ? "   "
                : "w".repeat(201),
          );
          await save.click();
          await expect(alert(page)).toBeFocused();
          const message = await alert(page).innerText();
          await field.focus();
          await field.selectText();
          await page.keyboard.type(corrected);
          await expect(field).toHaveValue(corrected);
          await expect(field).toBeFocused();
          await expect(alert(page)).toHaveText(message);
        }
      } finally {
        await guest.close();
      }
    },
  );
}

test("A new invitation dialog clears the result of the last invitation or revocation", async ({
  page,
  browser,
}) => {
  const { guest, drop, invitations } = await setup(page, browser);
  try {
    await drop();
    await verified(guest, member.email);
    await page.goto(invitations);
    const open = button(page, "Invite member");
    const dialog = page.getByRole("dialog");
    await open.click();
    await page.getByLabel("Invitee email").fill(member.email);
    await submit(page, "Invite member").click();
    await expect(page.getByRole("main")).toContainText("Invitation created.");
    await open.click();
    await expect(dialog).toBeVisible();
    await expect(dialog).not.toContainText("Invitation created.");
    await submit(page, "Cancel").click();
    await button(page, "Revoke invitation").click();
    await submit(page, "Confirm revocation").click();
    await expect(page.getByRole("main")).toContainText("Invitation revoked.");
    await open.click();
    await expect(dialog).toBeVisible();
    await expect(dialog).not.toContainText("Invitation revoked.");
    await page.getByLabel("Invitee email").fill(member.email);
    await submit(page, "Invite member").click();
    await expect(page.getByRole("main")).toContainText("Invitation created.");
    await button(page, "Revoke invitation").click();
    await expect(dialog).not.toContainText("Invitation created.");
    await page.route("**/invitations", (route) => route.fulfill({ status: 409 }));
    await submit(page, "Confirm revocation").click();
    await expect(alert(page)).toContainText("This invitation is no longer available.");
    await open.click();
    await expect(dialog).toBeVisible();
    await expect(alert(page)).toHaveCount(0);
  } finally {
    await guest.close();
  }
});

for (const path of [inbox, "/app/settings"]) {
  for (const saved of [false, true]) {
    test(`Offline verification at ${path} can retry the same code after a lost reply ${saved ? "after" : "before"} save`, async ({
      page,
      context,
    }) => {
      await signUp(page, member);
      await page.goto(path);
      const send = button(page, "Send verification code");
      const verify = button(page, "Verify email");
      const field = page.getByLabel("Verification code", { exact: true });
      const reload = page.getByRole("button", { name: /^Reload (account|invitations)$/ });
      const dialogs: string[] = [];
      page.on("dialog", async (prompt) => {
        dialogs.push(prompt.type());
        await prompt.dismiss();
      });
      await send.click();
      await expect(page.getByText("Code sent.")).toBeVisible();
      const code = await capturedMail("invitation", member.email);
      await field.fill(code);
      const endpoint = "**/api/v1/account/email-verification";
      const confirmations: string[] = [];
      page.on("request", (request) => {
        if (request.url().endsWith("/account/email-verification") && request.method() === "POST") {
          const body = request.postDataJSON();
          if (body.action === "confirm") confirmations.push(body.code);
        }
      });
      if (saved) {
        await page.route(
          endpoint,
          async (route) => {
            expect((await route.fetch()).status()).toBe(200);
            await context.setOffline(true);
            await route.abort();
          },
          { times: 1 },
        );
      } else await context.setOffline(true);
      await verify.click();
      await expect(alert(page)).toContainText(
        "Verification was not confirmed. Select Verify email again with the same code.",
      );
      await expect(reload).toHaveCount(0);
      await expect(field).toBeEditable();
      await expect(field).toHaveValue(code);
      await expect(verify).toBeEnabled();
      await expect(send).toBeEnabled();
      if (!saved) {
        await send.click();
        await expect(alert(page)).toContainText("Delivery was not confirmed.");
        await expect(reload).toHaveCount(0);
        await expect(field).toHaveValue(code);
      }
      await context.setOffline(false);
      const response = page.waitForResponse(endpoint);
      await verify.click();
      const retry = await response;
      expect(retry.status()).toBe(200);
      expect(retry.request().postDataJSON()).toEqual({ action: "confirm", code });
      await expect(
        page
          .getByRole("main")
          .getByText(
            path === inbox ? "No pending invitations for your verified email address." : "Verified",
            { exact: true },
          ),
      ).toBeVisible();
      await page.goto("/app/teams");
      expect(dialogs).toEqual([]);
      expect(confirmations).toEqual([code, code]);
    });
  }
}

for (const storage of ["blocked", "full", "ignored"]) {
  test(`Creation with ${storage} session storage warns before leaving and retries one Team`, async ({
    page,
  }) => {
    await signUp(page, owner);
    await page.goto("/app/teams");
    await page.evaluate((mode) => {
      if (mode === "blocked")
        Object.defineProperty(window, "sessionStorage", {
          get() {
            throw new DOMException("Blocked", "SecurityError");
          },
        });
      else if (mode === "ignored") Storage.prototype.setItem = () => {};
      else {
        for (const size of [1024 * 1024, 1024, 1]) {
          try {
            for (let i = 0; ; i++)
              sessionStorage.setItem("quota-" + size + "-" + i, "x".repeat(size));
          } catch (error) {
            if (!(error instanceof DOMException && error.name === "QuotaExceededError"))
              throw error;
          }
        }
      }
    }, storage);
    const keys: string[] = [];
    await page.route("**/api/v1/workspaces", async (route) => {
      keys.push(route.request().postDataJSON().creationKey);
      const response = await route.fetch();
      if (keys.length === 1) {
        expect(response.status()).toBe(201);
        return route.abort();
      }
      expect(response.status()).toBe(409);
      await route.fulfill({ response });
    });
    await page.route("**/api/v1/workspaces?limit=100", (route) => route.abort(), { times: 1 });
    await page.getByLabel("Team workspace name").fill("North Studio");
    await button(page, "Create team workspace").click();
    await expect(alert(page)).toContainText(
      "Stay on this page and retry. If you leave, check My teams before you create this Team again.",
    );
    await expect(alert(page)).not.toContainText(/reload/i);
    await checkDraftSignOut(page);
    await page.keyboard.press("Escape");
    const cancel = page.waitForEvent("dialog").then(async (question) => {
      await question.dismiss();
      expect(question.message()).toBe(
        "The change may already be saved. Stay on this page and retry. If you leave, check My teams before you create this Team again. Discard this Team name?",
      );
    });
    await button(page, "Cancel").click();
    await cancel;
    await expect(page.getByLabel("Team workspace name")).toHaveValue("North Studio");
    await button(page, "Retry creation").click();
    await expect(page).toHaveURL(/\/team$/);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    await page.goto("/app/teams");
    const teams = page.getByRole("list", { name: "My teams" }).getByRole("listitem");
    await expect(teams).toHaveCount(1);
    await expect(teams).toContainText("North Studio");
  });
}

for (const action of ["Cancel", "Reload", "Back"]) {
  test(
    action +
      " after losing the creation reply and first read distinguishes a new Team from a retry",
    async ({ page }) => {
      await signUp(page, owner);
      await page.goto("/app/teams");
      const field = page.getByLabel("Team workspace name");
      const create = button(page, "Create team workspace");
      const keys: string[] = [];
      const name = "North Studio";
      const list = page.getByRole("list", { name: "My teams" });
      await page.route("**/api/v1/workspaces", async (route) => {
        keys.push(route.request().postDataJSON().creationKey);
        const response = await route.fetch();
        if (keys.length === 1) {
          expect(response.status()).toBe(201);
          return route.abort();
        }
        await route.fulfill({ response });
      });
      await page.route("**/api/v1/workspaces?limit=100", (route) => route.abort(), { times: 1 });
      await field.fill(name);
      await create.click();
      await expect(alert(page)).toContainText("Could not check the current details");
      await expect(list.getByRole("listitem")).toHaveCount(1);
      const original = await list.getByRole("link").getAttribute("href");
      page.once("dialog", (prompt) => prompt.accept());
      if (action === "Cancel") {
        await button(page, "Cancel").click();
        await expect(field).toHaveValue("");
        await page.reload();
      } else if (action === "Reload") await page.reload();
      else {
        await page.goto(inbox);
        await page.goBack();
      }
      await field.fill(name);
      await create.click();
      await expect(page).toHaveURL(/\/team$/);
      expect(keys).toHaveLength(2);
      if (action === "Cancel") {
        expect(keys[1]).not.toBe(keys[0]);
        expect(new URL(page.url()).pathname).not.toEqual(original);
        await expect(page.getByRole("main")).toContainText("Team workspace created.");
      } else {
        expect(keys[1]).toBe(keys[0]);
        expect(new URL(page.url()).pathname).toEqual(original);
        await expect(page.getByRole("main")).toContainText(
          "This Team already existed from your earlier attempt.",
        );
      }
      await page.goto("/app/teams");
      await expect(list.getByRole("listitem")).toHaveCount(action === "Cancel" ? 2 : 1);
      await field.fill(name);
      await create.click();
      await expect(page).toHaveURL(/\/team$/);
      expect(new Set(keys).size).toBe(action === "Cancel" ? 3 : 2);
      await page.goto("/app/teams");
      await expect(list.getByRole("listitem")).toHaveCount(action === "Cancel" ? 3 : 2);
    },
  );
}

test("Open membership dialogs follow names and invalidate a replaced Member before confirmation", async ({
  page,
  browser,
}) => {
  const { guest, id, api, target, team, management } = await setup(page, browser);
  const second = await page.context().newPage();
  const extra = await browser.newPage({ baseURL: BASE_URL });
  try {
    await signUp(extra, other);
    await verified(extra, other.email);
    const invitationId = await offer(page, api);
    expect(
      (
        await extra.request.post("/api/v1/team-invitations", { headers, data: { invitationId } })
      ).ok(),
    ).toBe(true);
    let rosterReads = 0;
    page.on("request", (request) => {
      if (request.method() === "GET" && new URL(request.url()).pathname === api + "/members")
        rosterReads++;
    });
    await page.goto(management);
    await button(page, "Transfer ownership").click();
    const select = page.getByRole("combobox");
    await select.selectOption(target.userId);
    expect(rosterReads).toBe(1);
    await second.goto(team);
    await details(second).click();
    await button(second, "Remove member").click();
    await guest.goto(management);
    await button(guest, "Leave Team").click();
    const actors = [page, second, guest];
    for (const actor of actors)
      await expect(actor.locator("dialog[open]").last()).toContainText(member.name);
    await query('UPDATE "User" SET name=$1 WHERE id=$2', ["Mika West", target.userId]);
    expect((await page.request.patch(api, { headers, data: { name: "New Atlas" } })).ok()).toBe(
      true,
    );
    for (const actor of actors) {
      await actor.evaluate(() => window.dispatchEvent(new Event("focus")));
      const modal = actor.locator("dialog[open]").last();
      await expect(modal).toContainText("New Atlas", { timeout: 12000 });
      await expect(modal).toContainText("Mika West", { timeout: 12000 });
    }
    await expect(button(page, "Confirm transfer")).toBeEnabled();
    await expect(button(second, "Confirm removal")).toBeEnabled();
    await expect(page.getByRole("dialog")).toContainText(
      "Transfer ownership of New Atlas to Mika West?",
    );
    expect(rosterReads).toBe(2);
    const version = randomUUID();
    await query(
      'UPDATE "WorkspaceMember" SET "membershipVersion"=$1 WHERE "workspaceId"=$2 AND "userId"=$3',
      [version, id, target.userId],
    );
    // The overview exposes names and roles. A changed name triggers the version check.
    await query('UPDATE "User" SET name=$1 WHERE id=$2', ["Mika North", target.userId]);
    await guest.evaluate(() => window.dispatchEvent(new Event("focus")));
    for (const [actor, label] of [
      [page, "Confirm transfer"],
      [second, "Confirm removal"],
      [guest, "Confirm leave"],
    ] as const) {
      await expect(button(actor, label)).toBeDisabled({ timeout: 12000 });
      await expect(actor.locator("dialog[open]").last()).toContainText("The membership changed");
    }
    await expect(select).toHaveValue("");
    await expect(second.locator("dialog[open]").last().getByRole("combobox")).toHaveCount(0);
    await second.keyboard.press("Escape");
    await expect(button(second, "Confirm removal")).toHaveCount(0);
    expect(rosterReads).toBe(3);
    await select.selectOption({ label: other.name });
    await expect(button(page, "Confirm transfer")).toBeEnabled();
    const { data } = await (await extra.request.get(api + "/presence")).json();
    expect(
      (
        await extra.request.delete(api + "/members/self", {
          headers,
          data: { membershipVersion: data.membershipVersion },
        })
      ).ok(),
    ).toBe(true);
    await expect(select).toHaveValue("", { timeout: 12000 });
    await expect(button(page, "Confirm transfer")).toBeDisabled();
    await expect(page.getByRole("dialog")).toContainText("The membership changed");
    expect(rosterReads).toBe(4);
    await select.selectOption(target.userId);
    await expect(page.getByRole("dialog")).toContainText("Mika North");
    const request = page.waitForRequest(
      (r) => r.method() === "PATCH" && r.url().endsWith("/members"),
    );
    await button(page, "Confirm transfer").click();
    expect((await request).postDataJSON()).toEqual({ ...target, membershipVersion: version });
    await expect(button(page, "Leave Team")).toBeVisible();
  } finally {
    await second.close();
    await guest.close();
    await extra.close();
  }
});

test("A rejoin cannot reopen details over an invalid removal", async ({ page, browser }) => {
  const { guest, api, team, drop } = await setup(page, browser);
  try {
    await verified(guest, member.email);
    await page.goto(team);
    await details(page).click();
    await button(page, "Remove member").click();
    await expect(button(page, "Confirm removal")).toBeEnabled();
    await drop();
    const warning = page.getByText(/The membership changed/);
    await expect(warning).toBeVisible({ timeout: 12000 });
    await expect(button(page, "Close")).toHaveCount(0);
    const invitationId = await offer(page, api, member.email);
    expect(
      (
        await guest.request.post("/api/v1/team-invitations", { headers, data: { invitationId } })
      ).ok(),
    ).toBe(true);
    await expect(details(page)).toBeVisible({ timeout: 12000 });
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect(button(page, "Close")).toHaveCount(0);
    await expect(warning).toBeVisible();
    await expect(button(page, "Confirm removal")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Members", exact: true })).toBeFocused();
    await details(page).click();
    await button(page, "Transfer ownership").click();
    await expect(button(page, "Confirm transfer")).toBeEnabled();
  } finally {
    await guest.close();
  }
});

for (const action of ["remove", "transfer", "management"]) {
  test(`A delayed ${action} success keeps the confirmation until the reply and focuses one result`, async ({
    page,
    browser,
  }) => {
    const { guest, api, team, management, target } = await setup(page, browser);
    let release!: () => void;
    let committed!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const saved = new Promise<void>((resolve) => {
      committed = resolve;
    });
    try {
      const remove = action === "remove";
      const fromDetails = action !== "management";
      await page.goto(fromDetails ? team : management);
      if (fromDetails) await details(page).click();
      await button(page, remove ? "Remove member" : "Transfer ownership").click();
      if (!fromDetails) await page.getByRole("combobox").selectOption(target.userId);
      const success = remove
        ? member.name + " was removed from the Team."
        : member.name + " is now the Owner of Atlas Studio.";
      await page.evaluate((message) => {
        document.addEventListener("focusin", (event) => {
          if (event.target instanceof HTMLElement && event.target.textContent === message)
            document.body.dataset.resultFocus = String(
              Number(document.body.dataset.resultFocus ?? 0) + 1,
            );
        });
      }, success);
      await page.route("**" + api + "/members", async (route) => {
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        committed();
        await held;
        await route.fulfill({ response });
      });
      await button(page, remove ? "Confirm removal" : "Confirm transfer").click();
      await saved;
      if (remove) await expect(details(page)).toHaveCount(0, { timeout: 12000 });
      else if (fromDetails)
        await expect(
          page.getByRole("link", { name: "Manage members and invitations" }),
        ).toHaveCount(0, { timeout: 12000 });
      else await expect(button(page, "Leave Team")).toBeVisible({ timeout: 12000 });
      await expect(page.getByText("Working…", { exact: true })).toBeVisible();
      await expect(page.getByText(/The membership changed/)).toHaveCount(0);
      release();
      const result = page.getByRole("status").filter({ hasText: success });
      await expect(result).toHaveCount(1);
      await expect(result).toBeFocused();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.getByText(roleChange)).toHaveCount(0);
      if (action === "transfer") {
        await details(page).click();
        await expect(result).toHaveCount(0);
        await button(page, "Close").click();
        await expect(details(page)).toBeFocused();
        await expect(result).toHaveCount(0);
      }
      await expect(page.locator("body")).toHaveAttribute("data-result-focus", "1");
    } finally {
      release();
      await guest.close();
    }
  });
}

for (const close of ["Escape", "Close"]) {
  test(`A role change in another tab keeps details open and ${close} returns to the name`, async ({
    page,
    browser,
  }) => {
    const { guest, team, api, target } = await setup(page, browser);
    const second = await page.context().newPage();
    try {
      await page.goto(team);
      await details(page).click();
      await expect(button(page, "Remove member")).toBeVisible();
      const panel = page.getByRole("dialog");
      await panel.evaluate((node) => node.setAttribute("data-original", "yes"));
      expect((await second.request.patch(api + "/members", { headers, data: target })).ok()).toBe(
        true,
      );
      await expect(button(page, "Remove member")).toHaveCount(0, { timeout: 12000 });
      await expect(page.getByText(roleChange)).toHaveCount(0);
      await expect(panel).toBeVisible();
      await expect(panel).toHaveAttribute("data-original", "yes");
      if (close === "Escape") await page.keyboard.press(close);
      else await button(page, close).click();
      await expect(details(page)).toBeFocused();
    } finally {
      await second.close();
      await guest.close();
    }
  });
}

test("Leave Team waits for the server refusal when the Member becomes Owner during submission", async ({
  page,
  browser,
}) => {
  const { guest, api, management, target } = await setup(page, browser);
  const path = "**" + api + "/members/self";
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await guest.goto(management);
    await button(guest, "Leave Team").click();
    await guest.route(path, async (route) => {
      await held;
      await route.continue();
    });
    const sending = guest.waitForRequest(path);
    await button(guest, "Confirm leave").click();
    expect((await sending).postDataJSON()).toEqual({ membershipVersion: target.membershipVersion });
    expect((await page.request.patch(api + "/members", { headers, data: target })).ok()).toBe(true);
    await expect(button(guest, "Rename Team")).toBeVisible({ timeout: 12000 });
    await expect(guest.getByRole("dialog")).toContainText("Working…");
    await expect(guest.getByText(/The membership changed/)).toHaveCount(0);
    const reply = guest.waitForResponse(path);
    release();
    expect((await reply).status()).toBe(409);
    await expect(guest.getByRole("dialog")).toHaveCount(0);
    await expect(alert(guest)).toContainText("The membership changed");
    await expect(alert(guest)).toBeFocused();
  } finally {
    release();
    await guest.close();
  }
});

function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

async function joinOther(page: Page, extra: Page, api: string) {
  await signUp(extra, other);
  await verified(extra, other.email);
  const invitationId = await offer(page, api);
  expect(
    (
      await extra.request.post("/api/v1/team-invitations", { headers, data: { invitationId } })
    ).ok(),
  ).toBe(true);
}

test("Escape stops the Leave Team check and a different role prevents confirmation", async ({
  page,
  browser,
}) => {
  const { guest, api, management } = await setup(page, browser);
  const held = gate();
  try {
    await guest.goto(management);
    const leave = button(guest, "Leave Team");
    const confirm = button(guest, "Confirm leave");
    const role = "**" + api;
    await guest.route(
      role,
      async (route) => {
        await held.wait;
        await route.continue();
      },
      { times: 1 },
    );
    const reading = guest.waitForRequest(role);
    await leave.click();
    await reading;
    const dialog = guest.getByRole("dialog");
    await expect(dialog).toContainText("Checking current members");
    for (const key of ["Tab", "Shift+Tab"]) {
      await guest.keyboard.press(key);
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    }
    await expect(confirm).toBeDisabled();
    const aborted = guest.waitForEvent("requestfailed", (r) => r.url().endsWith(api));
    await guest.keyboard.press("Escape");
    await expect(leave).toBeFocused();
    held.release();
    await aborted;
    await expect(dialog).toHaveCount(0);
    await guest.route(role, (route) => route.fulfill({ json: { data: { role: "ADMIN" } } }), {
      times: 1,
    });
    await leave.click();
    await expect(dialog).toContainText("The membership changed");
    await expect(confirm).toBeDisabled();
    await button(guest, "Cancel").click();
    await expect(leave).toBeFocused();
  } finally {
    held.release();
    await guest.close();
  }
});

test("A slow roster belongs to one open confirmation and cannot follow the next person", async ({
  page,
  browser,
}) => {
  const { guest, api, team } = await setup(page, browser);
  const extra = await browser.newPage({ baseURL: BASE_URL });
  const held = gate();
  try {
    await joinOther(page, extra, api);
    await page.goto(team);
    const roster = "**" + api + "/members?*";
    const dialog = page.getByRole("dialog");
    const next = page.getByRole("row").filter({ hasText: other.name }).getByRole("button");
    const failed = page.waitForEvent("requestfailed", (request) =>
      request.url().includes(api + "/members?"),
    );
    await page.route(
      roster,
      async (route) => {
        await held.wait;
        await route.continue();
      },
      { times: 1 },
    );
    await details(page).click();
    const reading = page.waitForRequest(roster);
    await button(page, "Remove member").click();
    await reading;
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toContainText("Checking current members");
    for (const key of ["Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    }
    await expect(button(page, "Confirm removal")).toBeDisabled();
    await expect(button(page, "Cancel")).toBeFocused();
    await expect(button(page, "Close")).toHaveCount(0);
    await button(page, "Cancel").click();
    await expect(details(page)).toBeFocused();
    await next.click();
    held.release();
    await failed;
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toContainText(other.name);
    await page.route(roster, (route) => route.fulfill({ status: 503 }), { times: 1 });
    await button(page, "Transfer ownership").click();
    await expect(dialog).toContainText("Could not check the current members.");
    await expect(button(page, "Confirm transfer")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(next).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await details(page).click();
    await button(page, "Remove member").click();
    await expect(dialog).toContainText(member.name);
    await button(page, "Confirm removal").click();
    await expect(
      page.getByRole("status").filter({ hasText: member.name + " was removed from the Team." }),
    ).toBeFocused();
    await expect(details(page)).toHaveCount(0);
    await expect(next).toBeVisible();
  } finally {
    held.release();
    await guest.close();
    await extra.close();
  }
});

for (const action of ["remove", "transfer"]) {
  test(
    "Fast " + action + " keeps the named result and focus across overview reads",
    async ({ page, browser }) => {
      const { guest, id, api, team, target } = await setup(page, browser);
      const suffix = randomUUID() + ".example.test";
      try {
        await query(
          `WITH person AS (INSERT INTO "User" (id,name,email,"updatedAt") VALUES(gen_random_uuid(),$2,$3,now()) RETURNING id)
        INSERT INTO "WorkspaceMember" ("workspaceId","userId",role,"updatedAt") SELECT $1,id,'MEMBER',now() FROM person`,
          [id, member.name, "also@" + suffix],
        );
        await page.goto(team);
        const label = member.name + " · " + target.userId.slice(-8);
        const trigger = page.getByRole("row").filter({ hasText: label }).getByRole("button");
        await trigger.click();
        const remove = action === "remove";
        await button(page, remove ? "Remove member" : "Transfer ownership").click();
        await expect(page.getByRole("dialog")).toContainText(label);
        await page.evaluate(() => {
          document.addEventListener("focusin", (event) => {
            const el = event.target;
            if (
              el instanceof HTMLElement &&
              el.matches("main [role=status]") &&
              el.textContent !== "Working…"
            ) {
              el.dataset.initial = "true";
              document.body.dataset.focuses = String(
                Number(document.body.dataset.focuses ?? 0) + 1,
              );
            }
          });
        });
        await button(page, remove ? "Confirm removal" : "Confirm transfer").click();
        const result = page.getByRole("status").filter({
          hasText:
            label + (remove ? " was removed from the Team." : " is now the Owner of Atlas Studio."),
        });
        await expect(result).toBeFocused();
        await page.waitForResponse("**" + api + "/team-overview?*");
        if (remove) await expect(trigger).toHaveCount(0);
        else
          await expect(
            page.getByRole("link", { name: "Manage members and invitations" }),
          ).toHaveCount(0);
        await expect(result).toHaveAttribute("data-initial", "true");
        await expect(result).toBeFocused();
        await expect(page.locator("body")).toHaveAttribute("data-focuses", "1");
        await page.getByRole("row").filter({ hasText: owner.name }).getByRole("button").click();
        await expect(result).toHaveCount(0);
        await button(page, "Close").click();
        await expect(result).toHaveCount(0);
      } finally {
        await query('DELETE FROM "User" WHERE email=$1', ["also@" + suffix]);
        await guest.close();
      }
    },
  );
}

for (const action of ["rename", "remove", "transfer"]) {
  for (const stage of ["before confirmation", "during account check", "during write"]) {
    test("Owner role changes " + stage + " for " + action, async ({ page, browser }) => {
      const { guest, team, management, target, api } = await setup(page, browser);
      const second = await page.context().newPage();
      const held = gate();
      const extra =
        action === "remove" && stage === "before confirmation"
          ? await browser.newPage({ baseURL: BASE_URL })
          : undefined;
      try {
        const rename = action === "rename",
          remove = action === "remove";
        const fromDetails = remove || (action === "transfer" && stage === "during write");
        if (extra) await joinOther(page, extra, api);
        await page.goto(fromDetails ? team : management);
        if (extra)
          await page.getByRole("row").filter({ hasText: other.name }).getByRole("button").click();
        else if (fromDetails) await details(page).click();
        await button(
          page,
          rename ? "Rename Team" : remove ? "Remove member" : "Transfer ownership",
        ).click();
        const confirm = button(
          page,
          rename ? "Save name" : remove ? "Confirm removal" : "Confirm transfer",
        );
        if (rename) {
          const field = page.getByLabel("Team name", { exact: true });
          if (stage === "before confirmation") {
            await field.fill("   ");
            await confirm.click();
            await expect(alert(page)).toContainText("Enter a valid Team name.");
          }
          await field.fill("Pine Ridge");
        } else if (!fromDetails) await page.getByRole("combobox").selectOption(target.userId);
        await expect(confirm).toBeEnabled();
        const sent = stage === "during write";
        const path = api + (rename ? "" : "/members");
        const method = remove ? "DELETE" : "PATCH";
        const writes: string[] = [];
        page.on("request", (r) => {
          if (r.url().endsWith(path) && r.method() === method) writes.push(r.method());
        });
        if (stage !== "before confirmation") {
          const url = "**" + (sent ? path : "/api/v1/me");
          await page.route(
            url,
            async (route) => {
              await held.wait;
              await route.continue();
            },
            { times: 1 },
          );
          const request = page.waitForRequest(url);
          await confirm.click();
          await request;
          await expect(page.getByRole("dialog")).toContainText("Working…");
        }
        expect((await second.request.patch(api + "/members", { headers, data: target })).ok()).toBe(
          true,
        );
        if (fromDetails)
          await expect(
            page.getByRole("link", { name: "Manage members and invitations" }),
          ).toHaveCount(0, { timeout: 12000 });
        else await expect(button(page, "Leave Team")).toBeVisible({ timeout: 12000 });
        const notice = page.getByRole("status").filter({ hasText: roleChange });
        if (sent) {
          await expect(page.getByRole("dialog")).toContainText("Working…");
          await expect(notice).toHaveCount(0);
          await expect(page.getByRole("dialog")).toHaveCount(1);
          const response = page.waitForResponse(
            (r) => r.url().endsWith(path) && r.request().method() === method,
          );
          held.release();
          expect((await response).status()).toBe(403);
          await expect(alert(page)).toContainText("You cannot make this change.");
          await expect(alert(page)).toBeFocused();
          await expect(notice).toHaveCount(0);
        } else {
          await expect(notice).toBeFocused();
          await expect(alert(page)).toHaveCount(0);
          held.release();
          await page.waitForResponse("**" + api + "/team-overview?*");
          await expect(notice).toBeFocused();
        }
        await expect(page.getByRole("dialog")).toHaveCount(0);
        expect(writes).toEqual(sent ? [method] : []);
      } finally {
        held.release();
        await extra?.close();
        await second.close();
        await guest.close();
      }
    });
  }
}

for (const section of ["Members", "Management"]) {
  test(
    section + " reconciles the first overview with ownership at page load",
    async ({ page, browser }) => {
      const { guest, team, management, api, target } = await setup(page, browser);
      const held = gate();
      try {
        await guest.route("**" + api + "/team-overview?*", async (route) => {
          await held.wait;
          await route.continue();
        });
        const first = guest.waitForRequest("**" + api + "/team-overview?*");
        await guest.goto(section === "Members" ? team : management);
        await first;
        expect((await page.request.patch(api + "/members", { headers, data: target })).ok()).toBe(
          true,
        );
        held.release();
        if (section === "Members") {
          await guest.getByRole("row").filter({ hasText: owner.name }).getByRole("button").click();
          await expect(button(guest, "Remove member")).toBeVisible();
        } else await expect(button(guest, "Rename Team")).toBeVisible();
      } finally {
        held.release();
        await guest.close();
      }
    },
  );
}

test("Rename reports loss of ownership during the workspace read", async ({ page, browser }) => {
  const { guest, management, api, target } = await setup(page, browser);
  const held = gate();
  try {
    await page.goto(management);
    await page.route("**" + api, async (route) => {
      await held.wait;
      await route.continue();
    });
    const read = page.waitForRequest("**" + api);
    await button(page, "Rename Team").click();
    await read;
    expect((await page.request.patch(api + "/members", { headers, data: target })).ok()).toBe(true);
    held.release();
    await expect(page.getByText(roleChange)).toBeFocused();
    await expect(button(page, "Leave Team")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    held.release();
    await guest.close();
  }
});

test("Escape returns to Open invitations after the last Member leaves", async ({
  page,
  browser,
}) => {
  const { guest, management, api, target } = await setup(page, browser);
  const held = gate();
  try {
    await page.goto(management);
    await page.route("**" + api + "/members?*", async (route) => {
      await held.wait;
      await route.continue();
    });
    const read = page.waitForRequest("**" + api + "/members?*");
    await button(page, "Transfer ownership").click();
    await read;
    expect(
      (
        await guest.request.delete(api + "/members/self", {
          headers,
          data: { membershipVersion: target.membershipVersion },
        })
      ).ok(),
    ).toBe(true);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const link = page.getByText("Open invitations", { exact: true });
    await expect(link).toBeVisible();
    held.release();
    await expect(page.getByRole("dialog")).toContainText("The membership changed");
    await page.keyboard.press("Escape");
    await expect(link).toBeFocused();
  } finally {
    held.release();
    await guest.close();
  }
});
