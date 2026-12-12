import { E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";
import { verifyInvitationGuest } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 } });

test("an owner invites and revokes, and only the verified recipient can join", async ({
  page,
  browser,
  baseURL,
}) => {
  const guestContext = await browser.newContext({ baseURL, viewport: { width: 320, height: 640 } });
  try {
    const guest = await guestContext.newPage();
    await signUp(guest, E2E_USERS.invitationGuest);
    await expect(guest).toHaveURL("/app");
    await verifyInvitationGuest();

    await signUp(page, E2E_USERS.invitationOwner);
    await expect(page).toHaveURL("/app");
    await page.getByLabel("Team workspace name").fill("Invitation practice");
    await page.getByRole("button", { name: "Create team workspace" }).press("Enter");
    await page.getByRole("link", { name: "Team members" }).press("Enter");
    await expect(page.getByRole("heading", { name: "Invite a team member" })).toBeVisible();

    async function issueInvitation() {
      const field = page.getByLabel("Invitee email");
      await field.fill(E2E_USERS.invitationGuest.email.toUpperCase());
      await field.press("Tab");
      const button = page.getByRole("button", { name: "Invite member" });
      await expect(button).toBeFocused();
      await button.press("Enter");
      await expect(page.getByRole("list", { name: "Pending invitations" })).toContainText(
        E2E_USERS.invitationGuest.email,
      );
    }

    await issueInvitation();
    await expectNoHorizontalScroll(page);
    await page.getByRole("button", { name: "Revoke invitation" }).press("Enter");
    await expect(page.getByText("No pending invitations.")).toBeVisible();

    await guest.getByRole("link", { name: "Team invitations" }).press("Enter");
    await expect(
      guest.getByText("No pending invitations for your verified email address."),
    ).toBeVisible();
    await issueInvitation();
    await guest.reload();
    await expect(guest.getByText("Invitation practice", { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(guest);
    await guest.getByRole("button", { name: "Accept invitation" }).press("Enter");
    await expect(guest).toHaveURL("/app");
    const team = guest.getByRole("listitem").filter({ hasText: "Invitation practice" });
    await expect(team).toContainText("Your role: Member");
    await expect(team.getByRole("link", { name: "Team members" })).toHaveCount(0);
    await expect(team.getByRole("link", { name: "Projects" })).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole("list", { name: "Team members" })).toContainText(
      E2E_USERS.invitationGuest.name,
    );
    await expect(page.getByText("No pending invitations.")).toBeVisible();
  } finally {
    await guestContext.close();
  }
});
