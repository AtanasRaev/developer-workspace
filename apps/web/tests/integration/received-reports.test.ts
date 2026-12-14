import { randomUUID } from "node:crypto";
import { beforeEach, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { listReceivedReports } from "@/modules/integrations/received-reports";
import type { SessionPrincipal } from "@/modules/workspaces/authorization";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();

async function account(): Promise<SessionPrincipal> {
  const user = await db.user.create({
    data: { name: "Synthetic user", email: `${randomUUID()}@example.com` },
  });
  return { authMethod: "session", userId: user.id, sessionId: randomUUID() };
}

async function makeWorkspace(owner: SessionPrincipal, type: "PERSONAL" | "TEAM") {
  return db.workspace.create({
    data: {
      ownerId: owner.userId,
      type,
      name: "Synthetic workspace",
      slug: randomUUID(),
      members: { create: { userId: owner.userId, role: "OWNER" } },
    },
  });
}

async function makeProject(workspaceId: string) {
  return db.project.create({
    data: { workspaceId, name: "Synthetic project", creationKey: randomUUID() },
  });
}

beforeEach(() => resetTestDatabase(db));

it("requires workspace membership and limits report reads to the authorized project", async () => {
  const owner = await account();
  const member = await account();
  const outsider = await account();
  const team = await makeWorkspace(owner, "TEAM");
  const personal = await makeWorkspace(owner, "PERSONAL");
  await db.workspaceMember.createMany({
    data: [team, personal].map(({ id: workspaceId }) => ({
      workspaceId,
      userId: member.userId,
      role: "MEMBER",
    })),
  });
  const project = await makeProject(team.id);
  const sibling = await makeProject(team.id);
  const privateProject = await makeProject(personal.id);
  for (const [target, title] of [
    [project, "Visible report"],
    [sibling, "Sibling report"],
    [privateProject, "Personal report"],
  ] as const) {
    await db.externalReport.create({
      data: {
        id: randomUUID(),
        workspaceId: target.workspaceId,
        projectId: target.id,
        externalId: "case:42",
        title,
        description: "Private report description",
      },
    });
  }

  const reports = await listReceivedReports(member, team.id, project.id, undefined);
  expect(reports.items).toEqual([
    {
      id: expect.any(String),
      externalId: "case:42",
      title: "Visible report",
      status: "Pending",
      taskId: null,
    },
  ]);
  await expect(listReceivedReports(outsider, team.id, project.id, undefined)).rejects.toMatchObject(
    { code: "WORKSPACE_NOT_FOUND" },
  );
  await expect(
    listReceivedReports(member, team.id, privateProject.id, undefined),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    listReceivedReports(member, personal.id, privateProject.id, undefined),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  await db.workspaceMember.delete({
    where: { workspaceId_userId: { workspaceId: team.id, userId: member.userId } },
  });
  await expect(listReceivedReports(member, team.id, project.id, undefined)).rejects.toMatchObject({
    code: "WORKSPACE_NOT_FOUND",
  });
});

it("reports current outbox status and links only the task created in the report project", async () => {
  const owner = await account();
  const workspace = await makeWorkspace(owner, "PERSONAL");
  const project = await makeProject(workspace.id);
  const scope = { workspaceId: workspace.id, projectId: project.id };
  const id = randomUUID();
  await db.externalReport.create({
    data: { ...scope, id, externalId: "case:42", title: "Test report" },
  });
  const claimToken = randomUUID();
  await db.outboxEvent.update({
    where: { id },
    data: { claimToken, availableAt: new Date(Date.now() + 60_000) },
  });
  const read = async () =>
    (await listReceivedReports(owner, workspace.id, project.id, undefined)).items[0];
  expect(await read()).toMatchObject({ status: "Processing", taskId: null });

  const other = await makeProject(workspace.id);
  const unrelated = await db.task.create({
    data: {
      workspaceId: workspace.id,
      projectId: other.id,
      creationKey: id,
      title: "Other",
      type: "BUG",
    },
  });
  await db.$queryRaw`SELECT merge_outbox_process(${id}::uuid, ${claimToken}::uuid)`;
  const task = await db.task.findUniqueOrThrow({
    where: { workspaceId_projectId_creationKey: { ...scope, creationKey: id } },
  });
  expect(task.id).not.toBe(unrelated.id);
  expect(await read()).toMatchObject({ status: "Processed", taskId: task.id });

  await db.outboxEvent.update({
    where: { id },
    data: { deliveredAt: null, terminalAt: new Date(), failureCode: "processing_failed" },
  });
  expect(await read()).toMatchObject({ status: "Failed", taskId: task.id });
});
