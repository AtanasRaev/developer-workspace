import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { E2E_MAIL_PORT, E2E_USERS } from "./support/env";
import { expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";
import { seedTeamTask } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 } });

test("an owner invites, revokes and removes, and only the verified recipient can join", async ({
  page,
  browser,
  baseURL,
}) => {
  let delivery: { To: { Email: string }[]; Text: string } | undefined;
  const inbox = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/api/v1/send") {
      response.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    delivery = JSON.parse(Buffer.concat(chunks).toString()) as typeof delivery;
    response.writeHead(200).end();
  });
  await new Promise<void>((resolve, reject) => {
    inbox.once("error", reject);
    inbox.listen(E2E_MAIL_PORT, "127.0.0.1", resolve);
  });
  const guestContext = await browser.newContext({ baseURL, viewport: { width: 320, height: 640 } });
  try {
    const guest = await guestContext.newPage();
    await signUp(guest, E2E_USERS.invitationGuest);
    await expect(guest).toHaveURL("/app");
    await guest.getByRole("link", { name: "Team invitations" }).press("Enter");
    await guest.getByRole("button", { name: "Send verification code" }).press("Enter");
    await expect(guest.getByRole("status").filter({ hasText: "Code sent." })).toBeVisible();
    expect(delivery?.To).toEqual([{ Email: E2E_USERS.invitationGuest.email }]);
    const code = delivery?.Text.match(/^[0-9a-f]{32}$/m)?.[0];
    if (!code) throw new Error("Missing synthetic verification code.");
    const codeField = guest.getByLabel("Verification code");
    await codeField.fill(code);
    await codeField.press("Tab");
    const verify = guest.getByRole("button", { name: "Verify email" });
    await expect(verify).toBeFocused();
    await verify.press("Enter");
    await expect(
      guest.getByText("No pending invitations for your verified email address."),
    ).toBeVisible();
    await expectNoHorizontalScroll(guest);

    await signUp(page, E2E_USERS.invitationOwner);
    await expect(page).toHaveURL("/app");
    await page.getByLabel("Team workspace name").fill("Invitation practice");
    await page.getByRole("button", { name: "Create team workspace" }).press("Enter");
    const ownerTeam = page.getByRole("listitem").filter({ hasText: "Invitation practice" });
    await ownerTeam.getByRole("link", { name: "Projects", exact: true }).press("Enter");
    await page.getByLabel("Project name").fill("Shared project");
    await page.getByRole("button", { name: "Create project" }).press("Enter");
    await expect(page.getByRole("heading", { name: "Shared project" })).toBeVisible();
    await expect(page.getByLabel("Hourly rate", { exact: true })).toBeVisible();
    const detailPath = new URL(page.url()).pathname;
    const projectApi = detailPath.replace(/^\/app\//, "/api/v1/");
    const summaryApi = `${projectApi.split("/projects/")[0]}/time-summary`;
    const clientApi = `${projectApi.split("/projects/")[0]}/clients`;
    const clientName = `Private Team client ${randomUUID()}`;
    const clientResponse = await page.request.post(clientApi, {
      headers: { origin: baseURL! },
      data: { name: clientName },
    });
    expect(clientResponse.status()).toBe(201);
    const { data: client } = await clientResponse.json();
    expect(
      (
        await page.request.patch(projectApi, {
          headers: { origin: baseURL! },
          data: { revision: 0, clientId: client.id },
        })
      ).status(),
    ).toBe(200);
    const budgetAmount = "987654321.23";
    expect(
      (
        await page.request.patch(projectApi, {
          headers: { origin: baseURL! },
          data: { revision: 1, budget: { amount: budgetAmount, currency: "USD" } },
        })
      ).status(),
    ).toBe(200);
    await seedTeamTask(detailPath.split("/").at(-1)!);
    await page.goto("/app");
    await ownerTeam.getByRole("link", { name: "Team members" }).press("Enter");
    await expect(page.getByRole("heading", { name: "Invite a team member" })).toBeVisible();
    const rosterPath = new URL(page.url()).pathname;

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

    await issueInvitation();
    await guest.reload();
    await expect(guest.getByText("Invitation practice", { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(guest);
    await guest.getByRole("button", { name: "Accept invitation" }).press("Enter");
    await expect(guest).toHaveURL("/app");
    const team = guest.getByRole("listitem").filter({ hasText: "Invitation practice" });
    await expect(team).toContainText("Your role: Member");
    await expect(team.getByRole("link", { name: "Team members" })).toHaveCount(0);
    await team.getByRole("link", { name: "Projects", exact: true }).press("Enter");
    const listPath = new URL(guest.url()).pathname;
    await expect(guest.getByRole("button", { name: "Create project" })).toHaveCount(0);
    await expect(guest.getByRole("link", { name: "Clients", exact: true })).toHaveCount(0);
    const projectRow = guest.getByRole("listitem").filter({ hasText: "Shared project" });
    await expect(projectRow.getByRole("term")).toHaveText(["To do", "In progress", "Done"]);
    await expect(projectRow.getByRole("definition")).toHaveText(["1", "0", "0"]);
    await expectNoHorizontalScroll(guest);
    await guest.getByRole("link", { name: "Shared project" }).press("Enter");
    await expect(guest).toHaveURL(detailPath);
    await expect(guest.getByRole("heading", { name: "Shared project" })).toBeVisible();
    await expect(guest.getByLabel("Client", { exact: true })).toHaveCount(0);
    await expect(guest.getByText(clientName)).toHaveCount(0);
    const ownerDetail = await page.request.get(detailPath);
    expect(ownerDetail.status()).toBe(200);
    const ownerBody = await ownerDetail.text();
    expect(ownerBody).toContain(clientName);
    expect(ownerBody).toContain(client.id);
    expect(ownerBody).toContain(budgetAmount);
    await expect(guest.getByLabel("Budget amount")).toHaveCount(0);
    await expect(guest.getByRole("button", { name: "Save budget" })).toHaveCount(0);
    for (const path of [listPath, detailPath]) {
      for (const rsc of [false, true]) {
        const response = await guest.request.get(path, { headers: rsc ? { RSC: "1" } : {} });
        expect(response.status()).toBe(200);
        expect(response.headers()["content-type"]).toContain(
          rsc ? "text/x-component" : "text/html",
        );
        const body = await response.text();
        expect(body).not.toContain(clientName);
        expect(body).not.toContain(client.id);
        expect(body).not.toContain(budgetAmount);
        expect(body).not.toMatch(/\b(?:budget|budgetAmount|budgetCurrency)\b/);
      }
    }
    expect((await guest.request.get(clientApi)).status()).toBe(403);
    await expect(guest.getByRole("heading", { name: "Rate history" })).toHaveCount(0);
    await expect(guest.getByRole("link", { name: "Time", exact: true })).toHaveCount(0);
    await expect(guest.getByRole("button", { name: "Archive project" })).toHaveCount(0);
    const workStatusPath = `${detailPath.split("/projects/")[0]}/work-status`;
    await guest.goto(workStatusPath);
    await guest.getByRole("button", { name: "Turn on sharing" }).click();
    await expect(guest.getByRole("status").filter({ hasText: "Sharing is on." })).toBeVisible();
    await guest.goto(detailPath);
    const guestTimer = guest.getByRole("region", { name: "Project timer" });
    await guestTimer.getByRole("button", { name: "Start timer" }).click();
    await expect(guestTimer.getByRole("status")).toHaveText("Timer running.");
    await expect(guestTimer.getByText("Elapsed work")).toHaveCount(0);
    await expect(guestTimer.getByRole("checkbox")).toHaveCount(0);
    await page.goto(workStatusPath);
    const sharedStatus = page.getByRole("region", { name: "Shared work status" });
    await expect(sharedStatus).toContainText(`${E2E_USERS.invitationGuest.name} · Working`);
    await expect(sharedStatus).not.toContainText("Shared project");
    await page.goto(detailPath);
    const ownerTimer = page.getByRole("region", { name: "Project timer" });
    await expect(ownerTimer.getByRole("status")).toHaveText("No unfinished timer.");
    await ownerTimer.getByRole("button", { name: "Start timer" }).click();
    await expect(ownerTimer.getByRole("status")).toHaveText("Timer running.");
    await guestTimer.getByRole("button", { name: "Pause timer" }).click();
    await expect(guestTimer.getByRole("status")).toHaveText("Timer paused.");
    await expect(ownerTimer.getByRole("status")).toHaveText("Timer running.");
    await ownerTimer.getByRole("button", { name: "Stop timer" }).click();
    await expect(ownerTimer.getByRole("status")).toHaveText("No unfinished timer.");
    await page.goto(workStatusPath);
    await expect(sharedStatus).toContainText(`${E2E_USERS.invitationGuest.name} · Paused`);
    await guestTimer.getByRole("button", { name: "Stop timer" }).click();
    await expect(guestTimer.getByRole("status")).toHaveText("No unfinished timer.");
    await page.reload();
    await expect(sharedStatus.getByText("No shared work status.")).toBeVisible();
    await page.goto(detailPath);

    for (const path of [`${projectApi}/rates`, `${projectApi}/time-entries`, summaryApi]) {
      expect((await guest.request.get(path, { headers: { accept: "text/csv" } })).status()).toBe(
        403,
      );
      expect((await page.request.get(path)).status()).toBe(200);
    }
    for (const path of [`${projectApi}/rates/export`, `${summaryApi}/export`]) {
      for (const caller of [page, guest]) {
        const response = await caller.request.get(path);
        expect(response.status()).toBe(404);
        expect((await response.json()).error.code).toBe("NOT_FOUND");
      }
    }
    await guest.getByRole("link", { name: "Tasks", exact: true }).press("Enter");
    const tasksPath = `${detailPath}/tasks`;
    await expect(guest).toHaveURL(tasksPath);
    await expect(guest.getByRole("heading", { name: "New task" })).toHaveCount(0);

    await guest.getByRole("link", { name: "Shared task" }).press("Enter");
    await expect(guest.getByLabel("Change status")).toHaveCount(0);
    await guest.getByRole("link", { name: "Back to tasks" }).press("Enter");

    await page.goto(tasksPath);
    await page.getByRole("link", { name: "Shared task" }).press("Enter");
    await page
      .getByRole("region", { name: "Edit task" })
      .getByLabel("Status", { exact: true })
      .selectOption("IN_PROGRESS");
    await page.getByRole("button", { name: "Save task" }).press("Enter");
    await expect(page.getByRole("definition").filter({ hasText: "In progress" })).toBeVisible();

    const assignment = page.getByRole("region", { name: "Assignee" });
    await expect(assignment.locator("p").filter({ hasText: "Unassigned" })).toBeVisible();
    const picker = assignment.getByLabel("Assign to");
    await picker.selectOption({ label: E2E_USERS.invitationGuest.name });
    const assignedGuest = await picker.inputValue();
    await assignment.getByRole("button", { name: "Save assignment" }).press("Enter");
    await expect(
      assignment.locator("p").filter({ hasText: E2E_USERS.invitationGuest.name }),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);

    await guest.reload();
    await expect(guest.getByRole("link", { name: "Shared task" })).toContainText(
      E2E_USERS.invitationGuest.name,
    );
    await guest.getByRole("link", { name: "Shared task" }).press("Enter");
    await expect(guest.getByRole("heading", { name: "Shared task" })).toBeVisible();
    await expect(guest.getByText("Team task description.")).toBeVisible();
    await expect(guest.getByRole("heading", { name: "Edit task" })).toHaveCount(0);
    await expect(guest.getByRole("button", { name: "Save changes" })).toHaveCount(0);
    await expect(
      guest.getByRole("region", { name: "Assignee" }).getByText(E2E_USERS.invitationGuest.name),
    ).toBeVisible();
    await expect(guest.getByLabel("Assign to")).toHaveCount(0);
    const taskPath = new URL(guest.url()).pathname;
    await expect(guest.getByLabel("Change status")).toHaveValue("IN_PROGRESS");
    await guest.getByLabel("Change status").selectOption("DONE");
    await guest.getByRole("button", { name: "Save status" }).press("Enter");
    await expect(guest.getByRole("definition").filter({ hasText: "Done" })).toBeVisible();
    await guest.reload();
    await expect(guest.getByLabel("Change status")).toHaveValue("DONE");
    await expectNoHorizontalScroll(guest);
    await page.goto(taskPath);
    await page.getByRole("button", { name: "Archive task" }).press("Enter");
    await expect(page.getByText("Archived task", { exact: true })).toBeVisible();
    await guest.reload();
    await expect(guest.getByLabel("Change status")).toHaveCount(0);
    await page.getByRole("button", { name: "Restore task" }).press("Enter");
    await expect(page.getByRole("heading", { name: "Edit task" })).toBeVisible();
    await guest.reload();
    await expect(guest.getByLabel("Change status")).toHaveValue("DONE");

    await page.goto(detailPath);
    await page.getByRole("button", { name: "Archive project" }).press("Enter");
    await expect(page.getByRole("button", { name: "Restore project" })).toBeVisible();
    await guest.goto(detailPath);
    await expect(guest.getByText("Archived", { exact: true })).toBeVisible();
    await expect(guest.getByRole("button", { name: "Restore project" })).toHaveCount(0);
    await page.getByRole("button", { name: "Restore project" }).press("Enter");
    await expect(page.getByRole("button", { name: "Archive project" })).toBeVisible();

    await guest.goto(listPath);
    await expect(projectRow.getByRole("definition")).toHaveText(["0", "0", "1"]);
    await guest.getByRole("link", { name: "Archived projects" }).press("Enter");
    await expect(guest.getByText("No archived projects.")).toBeVisible();
    await expect(guest.getByRole("definition")).toHaveCount(0);

    await page.goto(rosterPath);
    await expect(page.getByRole("list", { name: "Team members" })).toContainText(
      E2E_USERS.invitationGuest.name,
    );
    await expect(page.getByText("No pending invitations.")).toBeVisible();
    const remove = page.getByRole("button", {
      name: `Remove member: ${E2E_USERS.invitationGuest.name}`,
    });
    await remove.press("Enter");
    await expect(
      page.getByText("They will lose access to this workspace.", { exact: false }),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.getByRole("button", { name: "Cancel" }).press("Enter");
    await expect(remove).toBeVisible();
    await remove.press("Enter");
    const membersPath = new URL(page.url()).pathname.replace(/^\/app\//, "/api/v1/");
    // The button changes its name before the server confirms the removal.
    const removal = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname === membersPath,
    );
    await page.getByRole("button", { name: "Confirm removal" }).press("Enter");
    expect((await removal).status()).toBe(200);
    await expect(
      page.getByRole("list", { name: "Team members" }).getByText(E2E_USERS.invitationGuest.name, {
        exact: true,
      }),
    ).toHaveCount(0);

    await page.goto(taskPath);
    await expect(assignment.locator("p").filter({ hasText: "Unassigned" })).toBeVisible();
    await expect(
      assignment.getByText(
        `Previous assignees on completed work: ${E2E_USERS.invitationGuest.name}`,
      ),
    ).toBeVisible();
    await expect(picker).toHaveValue("");
    await expect(picker.locator(`option[value="${assignedGuest}"]`)).toHaveCount(0);

    for (const path of [listPath, detailPath, tasksPath, taskPath]) {
      await guest.goto(path);
      await expect(guest.getByRole("heading", { name: "Page not found" })).toBeVisible();
    }
    await guest.goto("/app");
    await expect(guest.getByRole("list", { name: "Workspaces" })).toBeVisible();
    await expect(team).toHaveCount(0);
    await expect(guest.getByRole("link", { name: "Team invitations" })).toBeVisible();

    await page.goto(rosterPath);
    await issueInvitation();
    await guest.getByRole("link", { name: "Team invitations" }).press("Enter");
    await guest.getByRole("button", { name: "Accept invitation" }).press("Enter");
    await expect(team).toContainText("Your role: Member");

    await page.reload();
    await page
      .getByRole("button", {
        name: `Transfer ownership: ${E2E_USERS.invitationGuest.name}`,
      })
      .press("Enter");
    await page.getByRole("button", { name: "Confirm transfer" }).press("Enter");
    await expect(page).toHaveURL("/app");
    await expect(ownerTeam).toContainText("Your role: Member");
    await guest.reload();
    await expect(team).toContainText("Your role: Owner");
    expect((await page.request.get(`${projectApi}/rates`)).status()).toBe(403);
    expect((await guest.request.get(`${projectApi}/rates`)).status()).toBe(200);
    await expect(team.getByRole("button", { name: "Leave Team" })).toHaveCount(0);
    await team.getByRole("link", { name: "Team members" }).press("Enter");
    await expect(guest.getByRole("list", { name: "Team members" })).toContainText(
      E2E_USERS.invitationOwner.name,
    );

    await ownerTeam.getByRole("button", { name: "Leave Team" }).press("Enter");
    await ownerTeam.getByRole("button", { name: "Confirm leave" }).press("Enter");
    await expect(ownerTeam).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Personal workspace" })).toBeVisible();
    await guest.reload();
    await expect(
      guest.getByRole("list", { name: "Team members" }).getByText(E2E_USERS.invitationOwner.name),
    ).toHaveCount(0);
  } finally {
    await guestContext.close();
    inbox.close();
  }
});
