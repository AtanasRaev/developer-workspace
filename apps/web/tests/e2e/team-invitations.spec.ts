import { navigation, openTeamProjects } from "./support/overview";
import { projectSettings, projectTab, changeProjectState } from "./support/new-project";
import { newProject, openCreatedProject } from "./support/new-project";
import { randomUUID } from "node:crypto";
import { E2E_USERS } from "./support/env";
import { capturedMail, expect, expectNoHorizontalScroll, signUp, test } from "./support/fixtures";
import { pressEnabled } from "./support/press-enabled";
import { seedTeamTask } from "./support/test-db";

test.use({ viewport: { width: 320, height: 640 } });

test("an owner invites, revokes and removes, and only the verified recipient can join", async ({
  page,
  browser,
  baseURL,
}) => {
  const guestContext = await browser.newContext({ baseURL, viewport: { width: 320, height: 640 } });
  try {
    const guest = await guestContext.newPage();
    await signUp(guest, E2E_USERS.invitationGuest);
    await expect(guest).toHaveURL("/app");
    await (
      await navigation(guest)
    )
      .getByRole("link", { name: "Teams", exact: true })
      .press("Enter");
    await guest.getByRole("link", { name: "Incoming invitations" }).press("Enter");
    await pressEnabled(guest.getByRole("button", { name: "Send verification code" }));
    await expect(guest.getByRole("status").filter({ hasText: "Code sent." })).toBeVisible();
    const code = await capturedMail("invitation", E2E_USERS.invitationGuest.email);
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
    await page.goto("/app/teams");
    await page.getByLabel("Team workspace name").fill("Invitation practice");
    await expect(page.getByRole("button", { name: "Create team workspace" })).toBeEnabled();
    await page.getByRole("button", { name: "Create team workspace" }).press("Enter");
    await expect(page).toHaveURL(/\/team$/);
    await page.goto("/app/teams");
    const ownerTeam = page
      .getByRole("list", { name: "My teams" })
      .getByRole("listitem")
      .filter({ hasText: "Invitation practice" });
    await openTeamProjects(page, "Invitation practice");
    await newProject(page);
    await page.getByLabel("Project name").fill("Shared project");
    await page.getByRole("button", { name: "Create project" }).press("Enter");
    await openCreatedProject(page);
    await expect(page.getByRole("heading", { name: "Shared project" })).toBeVisible();
    const detailPath = new URL(page.url()).pathname;
    await projectSettings(page);
    await expect(page.getByLabel("Hourly rate", { exact: true })).toBeVisible();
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
    await page.goto("/app/teams");
    await ownerTeam.getByRole("link", { name: "Switch to team", exact: true }).press("Enter");
    await expect(page.getByRole("link", { name: "Invitations", exact: true })).toBeVisible();
    const rosterPath = new URL(page.url()).pathname;

    async function issueInvitation() {
      await page.goto(rosterPath + "/invitations");
      await page.getByRole("button", { name: "Invite member" }).press("Enter");
      await expect(page.getByRole("heading", { name: "Invite a team member" })).toBeVisible();
      const field = page.getByLabel("Invitee email");
      await field.fill(E2E_USERS.invitationGuest.email.toUpperCase());
      await field.press("Tab");
      await page.keyboard.press("Tab");
      const button = page.getByRole("dialog").getByRole("button", { name: "Invite member" });
      await expect(button).toBeFocused();
      await button.press("Enter");
      await expect(page.getByRole("list", { name: "Pending invitations" })).toContainText(
        E2E_USERS.invitationGuest.email,
      );
    }

    await issueInvitation();
    await expectNoHorizontalScroll(page);
    await page.getByRole("button", { name: "Revoke invitation" }).press("Enter");
    await page.getByRole("button", { name: "Confirm revocation" }).press("Enter");
    await expect(page.getByText("No pending invitations.")).toBeVisible();

    await issueInvitation();
    await guest.reload();
    await expect(guest.getByText("Invitation practice", { exact: true })).toBeVisible();
    await expectNoHorizontalScroll(guest);
    await guest.getByRole("button", { name: "Accept invitation" }).press("Enter");
    await expect(guest).toHaveURL(rosterPath);
    await expect(guest.getByText("You joined the Team. Sharing starts off.")).toBeVisible();
    await guest.goto("/app/teams");
    await expect(guest).toHaveURL("/app/teams");
    const team = guest
      .getByRole("list", { name: "My teams" })
      .getByRole("listitem")
      .filter({ hasText: "Invitation practice" });
    await expect(team).toContainText("Your role: Member");
    await guest.goto(rosterPath + "/management");
    await expect(guest.getByRole("button", { name: "Leave Team", exact: true })).toBeEnabled();
    await expect(
      guest.getByRole("main").getByRole("link", { name: /View members|View invitations/ }),
    ).toHaveCount(0);
    await openTeamProjects(guest, "Invitation practice");
    const listPath = new URL(guest.url()).pathname;
    await expect(guest.getByRole("button", { name: "Create project" })).toHaveCount(0);
    await expect(guest.getByRole("button", { name: "New project" })).toHaveCount(0);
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
    const ownerDetail = await page.request.get(detailPath + "/settings");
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
    await expect(projectTab(guest, "Time")).toHaveAttribute(
      "href",
      detailPath.replace("/projects/", "/time?projectId="),
    );
    await expect(projectTab(guest, "Settings")).toHaveCount(0);
    await expect(guest.getByRole("link", { name: "All entries" })).toHaveCount(0);
    await expect(guest.getByRole("button", { name: "Archive project" })).toHaveCount(0);
    const workStatusPath = `${detailPath.split("/projects/")[0]}/work-status`;
    await guest.goto(workStatusPath);
    await guest.getByRole("switch", { name: "Share working or paused status" }).click();
    await expect(
      guest.getByRole("status").filter({ hasText: "Saved. Work status sharing is on." }),
    ).toBeVisible();
    await guest.goto(detailPath);
    const guestTimer = guest.getByRole("region", { name: "Project timer" });
    await guestTimer.getByRole("button", { name: "Start timer" }).click();
    await expect(guestTimer.getByRole("status")).toHaveText("Timer running.");
    await expect(guestTimer.getByText("Elapsed work")).toHaveCount(0);
    await expect(guestTimer.getByRole("checkbox")).toHaveCount(0);
    await page.goto(workStatusPath.replace("/work-status", "/team"));
    const sharedStatus = page.getByRole("row").filter({ hasText: E2E_USERS.invitationGuest.name });
    await expect(sharedStatus).toContainText("Working");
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
    await page.goto(workStatusPath.replace("/work-status", "/team"));
    await expect(sharedStatus).toContainText("Paused");
    await guestTimer.getByRole("button", { name: "Stop timer" }).click();
    await expect(guestTimer.getByRole("status")).toHaveText("No unfinished timer.");
    await page.reload();
    await expect(sharedStatus.getByRole("cell").nth(2).getByText("—")).toBeVisible();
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
    await projectTab(guest, "Tasks").press("Enter");
    const tasksPath =
      "/app/tasks?tab=team&team=" +
      detailPath.split("/")[3] +
      "&project=" +
      detailPath.split("/").at(-1);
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
    await expect(guest.getByRole("link", { name: "Shared task" })).toHaveAccessibleDescription(
      new RegExp(E2E_USERS.invitationGuest.name),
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
    await pressEnabled(page.getByRole("button", { name: "Archive task" }));
    await expect(page.getByText("Archived task", { exact: true })).toBeVisible();
    await guest.reload();
    await expect(guest.getByLabel("Change status")).toHaveCount(0);
    await page.getByRole("button", { name: "Restore task" }).press("Enter");
    await expect(page.getByRole("heading", { name: "Edit task" })).toBeVisible();
    await guest.reload();
    await expect(guest.getByLabel("Change status")).toHaveValue("DONE");

    await page.goto(detailPath);
    await changeProjectState(page);
    await expect(page.getByRole("button", { name: "Restore project" })).toBeVisible();
    await guest.goto(detailPath);
    await expect(guest.getByText("Archived", { exact: true })).toBeVisible();
    await expect(guest.getByRole("button", { name: "Restore project" })).toHaveCount(0);
    await changeProjectState(page, true);
    await expect(page.getByRole("button", { name: "Archive project" })).toBeVisible();

    await guest.goto(listPath);
    await expect(projectRow.getByRole("definition")).toHaveText(["0", "0", "1"]);
    await guest.getByRole("link", { name: /^Archived \d+$/ }).press("Enter");
    await expect(guest.getByText("No archived projects.")).toBeVisible();
    await expect(guest.getByRole("definition")).toHaveCount(0);

    await page.goto(rosterPath + "/invitations");
    await expect(page.getByText("No pending invitations.")).toBeVisible();
    await page.goto(rosterPath);
    const roster = page.getByRole("table", { name: "Team members" });
    await expect(roster).toContainText(E2E_USERS.invitationGuest.name);
    const details = roster
      .getByRole("row")
      .filter({ hasText: E2E_USERS.invitationGuest.name })
      .getByRole("button");
    await details.press("Enter");
    const remove = page.getByRole("button", { name: "Remove member" });
    await remove.press("Enter");
    await expect(
      page.getByText("will lose access to Invitation practice immediately.", { exact: false }),
    ).toBeVisible();
    await expectNoHorizontalScroll(page);
    await page.getByRole("button", { name: "Cancel" }).press("Enter");
    await expect(details).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await details.press("Enter");
    await expect(remove).toBeVisible();
    await remove.press("Enter");
    const membersPath = rosterPath.replace("/team", "/members").replace(/^\/app\//, "/api/v1/");
    // The button changes its name before the server confirms the removal.
    const removal = page.waitForResponse(
      (response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname === membersPath,
    );
    await expect(page.getByRole("button", { name: "Confirm removal" })).toBeEnabled();
    await page.getByRole("button", { name: "Confirm removal" }).press("Enter");
    expect((await removal).status()).toBe(200);
    await expect(roster).toBeVisible();
    await expect(
      page.getByRole("table", { name: "Team members" }).getByText(E2E_USERS.invitationGuest.name, {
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

    for (const path of [
      listPath,
      detailPath,
      detailPath + "/tasks",
      detailPath + "/settings",
      taskPath,
    ]) {
      await guest.goto(path);
      await expect(guest.getByRole("heading", { name: "Page not found" })).toBeVisible();
    }
    await guest.goto(tasksPath);
    await expect(guest.getByRole("heading", { name: "Tasks", exact: true })).toBeVisible();
    await expect(guest.getByRole("main")).not.toContainText("Shared task");
    await guest.goto("/app/teams");
    await expect(guest.getByText(/No teams yet/)).toBeVisible();
    await expect(team).toHaveCount(0);
    await guest.goto("/app");
    const teamsLink = (await navigation(guest)).getByRole("link", { name: "Teams", exact: true });
    await expect(teamsLink).toBeVisible();

    await page.goto(rosterPath);
    await issueInvitation();
    await teamsLink.press("Enter");
    await guest.getByRole("link", { name: "Incoming invitations" }).press("Enter");
    await guest.getByRole("button", { name: "Accept invitation" }).press("Enter");
    await expect(guest).toHaveURL(rosterPath);
    await expect(guest.getByText("You joined the Team. Sharing starts off.")).toBeVisible();
    await guest.goto("/app/teams");
    await expect(team).toContainText("Your role: Member");

    await page.goto(rosterPath);
    await details.press("Enter");
    await page.getByRole("button", { name: "Transfer ownership" }).press("Enter");
    await expect(page.getByRole("button", { name: "Confirm transfer" })).toBeEnabled();
    await page.getByRole("button", { name: "Confirm transfer" }).press("Enter");
    await expect(
      page.getByRole("status").filter({
        hasText: E2E_USERS.invitationGuest.name + " is now the Owner of Invitation practice.",
      }),
    ).toBeFocused();
    await expect(page.getByRole("button", { name: "Transfer ownership" })).toHaveCount(0);
    await page.goto("/app/teams");
    await expect(ownerTeam).toContainText("Your role: Member");
    await guest.reload();
    await expect(team).toContainText("Your role: Owner");
    expect((await page.request.get(`${projectApi}/rates`)).status()).toBe(403);
    expect((await guest.request.get(`${projectApi}/rates`)).status()).toBe(200);
    await guest.goto(rosterPath + "/management");
    await expect(guest.getByText("Transfer ownership before you leave this Team.")).toBeVisible();
    await expect(guest.getByRole("button", { name: "Leave Team" })).toHaveCount(0);
    await guest.goto("/app/teams");
    await team.getByRole("link", { name: "Switch to team", exact: true }).press("Enter");
    await expect(guest.getByRole("table", { name: "Team members" })).toContainText(
      E2E_USERS.invitationOwner.name,
    );

    await page.goto(rosterPath + "/management");
    await page.getByRole("button", { name: "Leave Team" }).press("Enter");
    await expect(page.getByRole("button", { name: "Confirm leave" })).toBeEnabled();
    await page.getByRole("button", { name: "Confirm leave" }).press("Enter");
    await expect(page).toHaveURL("/app/teams");
    await page.goto("/app/teams");
    await expect(page.getByText(/No teams yet/)).toBeVisible();
    await expect(ownerTeam).toHaveCount(0);
    await page.goto("/app");
    await expect(
      page.getByRole("main").getByRole("link", { name: "View all projects" }),
    ).toBeVisible();
    await guest.reload();
    await expect(
      guest.getByRole("table", { name: "Team members" }).getByText(E2E_USERS.invitationOwner.name),
    ).toHaveCount(0);
  } finally {
    await guestContext.close();
  }
});
