import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it } from "vitest";
import { GET as personalExport } from "@/app/api/v1/account/export.zip/route";
import { GET as me, PATCH as changeName } from "@/app/api/v1/me/route";
import { GET as workspaces } from "@/app/api/v1/workspaces/route";
import { GET as workspace, PATCH as rename } from "@/app/api/v1/workspaces/[id]/route";
import { GET as workspaceExport } from "@/app/api/v1/workspaces/[id]/export.zip/route";
import {
  GET as members,
  PATCH as transfer,
  DELETE as remove,
} from "@/app/api/v1/workspaces/[id]/members/route";
import { GET as overview } from "@/app/api/v1/workspaces/[id]/team-overview/route";
import { GET as task } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/route";
import { getDb } from "@/lib/db";
import { changeDisplayName, getUserName } from "@/modules/identity/me";
import { requireAuth, requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { getWorkspaceSummary } from "@/modules/workspaces/queries";
import { renameTeamWorkspace } from "@/modules/workspaces/rename-team";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { exportFiles } from "../setup/export-zip";
import { resetTestDatabase } from "../setup/reset-db";
import { cookieHeaders, createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

function patch(cookie: string, body: object, id?: string) {
  return apiRequest(id ? rename : changeName, id ? `/workspaces/${id}` : "/me", {
    method: "PATCH",
    cookie,
    params: id ? { id } : {},
    headers: { origin: BASE_URL, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function fixture() {
  const owner = await createSignedInUser(db, "owner@example.com", "Owner");
  const member = await createSignedInUser(db, "member@example.com", "Member");
  const id = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const { membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId: id, userId: member.userId } },
  });
  const membershipWrite = (method: "PATCH" | "DELETE") =>
    apiRequest(method === "PATCH" ? transfer : remove, `/workspaces/${id}/members`, {
      method,
      cookie: owner.cookie,
      params: { id },
      headers: { origin: BASE_URL, "content-type": "application/json" },
      body: JSON.stringify({ userId: member.userId, membershipVersion }),
    });
  return { owner, member, id, membershipWrite };
}

it("reads legacy names and accepts only a valid name for either write", async () => {
  const { userId, cookie } = await createSignedInUser(db, "names@example.com");
  const team = await createTeamWorkspace(db, userId);
  const readMe = async () => (await (await apiRequest(me, "/me", { cookie })).json()).data;
  for (const name of ["", "Old\u0001name"]) {
    await db.user.update({ where: { id: userId }, data: { name } });
    expect((await readMe()).user.name).toBe(name);
  }
  for (const id of [undefined, team]) {
    const read = () =>
      id
        ? db.workspace.findUniqueOrThrow({ where: { id } })
        : db.user.findUniqueOrThrow({ where: { id: userId } });
    const before = await read();
    for (const body of [
      {},
      { name: null },
      { name: "" },
      { name: "   " },
      { name: "a".repeat(201) },
      { name: "🌱".repeat(201) },
      { name: "a\nb" },
      { name: "a\u007fb" },
      { name: "a\ud800b" },
      { name: "Other", userId: randomUUID() },
      { name: "Other", slug: "changed" },
      { name: "Other", email: "other@example.com" },
    ]) {
      const bad = await patch(cookie, body, id);
      expect(bad.status).toBe(400);
      expect((await bad.json()).error.code).toBe("VALIDATION_ERROR");
    }
    expect(await read()).toEqual(before);
    const get = async () =>
      id
        ? (
            await (
              await apiRequest(workspace, `/workspaces/${id}`, { cookie, params: { id } })
            ).json()
          ).data
        : (await readMe()).user;
    for (const name of ["x", "a".repeat(200), "🌱".repeat(200), "New 🌱"]) {
      const expected = { ...(await get()), name };
      const response = await patch(cookie, { name: `  ${name}  ` }, id);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: expected });
      expect(await get()).toEqual(expected);
      const saved = await read();
      expect(saved).toEqual({ ...before, name, updatedAt: expect.any(Date) });
      expect(await (await patch(cookie, { name }, id)).json()).toEqual({ data: expected });
      expect(await read()).toEqual(saved);
    }
  }
});

it("uses the current names for members, assignments, the frame and exports and keeps saved attribution", async () => {
  const { owner, member, id, membershipWrite } = await fixture();
  const { id: projectId } = await db.project.create({
    data: { workspaceId: id, name: "Project", creationKey: randomUUID() },
  });
  const scope = { workspaceId: id, projectId };
  const { id: taskId } = await db.task.create({
    data: { ...scope, type: "BUG", title: "Work", creationKey: randomUUID(), status: "DONE" },
  });
  const userId = member.userId;
  await db.teamTaskAssignment.create({ data: { ...scope, taskId, userId } });
  const readTask = async () => {
    const response = await apiRequest(
      task,
      `/workspaces/${id}/projects/${projectId}/tasks/${taskId}`,
      {
        cookie: owner.cookie,
        params: { id, projectId, taskId },
      },
    );
    return (await response.json()).data;
  };
  const name = "New member name";
  const team = "New Team name";
  const cookie = member.cookie;
  const principal = await requireAuth(cookieHeaders(cookie));
  const access = await requireWorkspaceMember(principal, id);
  expect(await getUserName(principal)).toBe("Member");
  expect((await getWorkspaceSummary(access)).name).toBe("Team");
  expect((await readTask()).assignee).toEqual({ userId, name: "Member" });
  expect((await patch(cookie, { name })).status).toBe(200);
  expect((await patch(owner.cookie, { name: team }, id)).status).toBe(200);
  expect(await getUserName(principal)).toBe(name);
  expect((await getWorkspaceSummary(access)).name).toBe(team);
  expect((await readTask()).assignee).toEqual({ userId, name });
  for (const [handler, path] of [
    [members, "members"],
    [overview, "team-overview"],
  ] as const) {
    const response = await apiRequest(handler, `/workspaces/${id}/${path}`, {
      cookie: owner.cookie,
      params: { id },
    });
    expect((await response.json()).data).toContainEqual(expect.objectContaining({ userId, name }));
  }
  const list = await apiRequest(workspaces, "/workspaces", { cookie });
  expect((await list.json()).data).toContainEqual(expect.objectContaining({ id, name: team }));
  const personal = await exportFiles(
    await apiRequest(personalExport, "/account/export.zip", { cookie }),
  );
  expect(JSON.parse(personal["profile.json"]!)).toMatchObject([{ id: userId, name }]);
  expect(JSON.parse(personal["memberships.json"]!)).toContainEqual(
    expect.objectContaining({
      workspaceId: id,
      workspace: { name: team, type: "TEAM" },
    }),
  );
  const files = await exportFiles(
    await apiRequest(workspaceExport, `/workspaces/${id}/export.zip`, {
      cookie: owner.cookie,
      params: { id },
    }),
  );
  expect(JSON.parse(files["workspace.json"]!)).toMatchObject([{ id, name: team }]);
  expect(JSON.parse(files["members.json"]!)).toContainEqual(
    expect.objectContaining({ userId, user: { name } }),
  );
  expect((await membershipWrite("DELETE")).status).toBe(200);
  expect((await patch(cookie, { name: "After removal" })).status).toBe(200);
  expect((await readTask()).completedAssignees).toEqual([{ userId, name }]);
  expect((await patch(cookie, { name: "Forbidden" }, id)).status).toBe(404);
});

it("refuses a terminal principal even for its own account and Team", async () => {
  const { owner, id } = await fixture();
  const token = {
    authMethod: "token",
    userId: owner.userId,
    workspaceId: id,
    projectId: randomUUID(),
    purpose: "TIMER",
    control: true,
  } as const;
  await expect(changeDisplayName(token, "Other")).rejects.toMatchObject({
    code: "UNAUTHENTICATED",
  });
  await expect(renameTeamWorkspace(token, id, "Other")).rejects.toMatchObject({
    code: "UNAUTHENTICATED",
  });
});

// Hold the row until both requests have reached their locks in the specified order.
async function queueWrites(
  table: "User" | "Workspace",
  id: string,
  first: () => Promise<Response>,
  second: () => Promise<Response>,
) {
  const pending = await db.$transaction(async (tx) => {
    if (table === "User")
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    else await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const wait = (count: number) =>
      expect
        .poll(
          async () => {
            const [row] = await db.$queryRaw<[{ waiting: number }]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock'
          AND query LIKE ${`%"${table}"%FOR NO KEY UPDATE%`}
      `;
            return row.waiting;
          },
          { interval: 20, timeout: 3500 },
        )
        .toBe(count);
    const a = first();
    await wait(1);
    const b = second();
    await wait(2);
    return [a, b] as const;
  });
  return Promise.all(pending);
}

it("keeps the last of two concurrent changes to the same name", async () => {
  const { owner, id } = await fixture();
  for (const table of ["User", "Workspace"] as const) {
    const team = table === "Workspace";
    const write = (name: string) => patch(owner.cookie, { name }, team ? id : undefined);
    const [a, b] = await queueWrites(
      table,
      team ? id : owner.userId,
      () => write("First"),
      () => write("Last"),
    );
    expect((await a.json()).data.name).toBe("First");
    expect((await b.json()).data.name).toBe("Last");
    const saved = team
      ? await db.workspace.findUniqueOrThrow({ where: { id } })
      : await db.user.findUniqueOrThrow({ where: { id: owner.userId } });
    expect(saved.name).toBe("Last");
  }
});

it("rechecks the Owner after a concurrent transfer and rejects later writes by the former Owner", async () => {
  const { owner, member, id, membershipWrite } = await fixture();
  const write = () => patch(owner.cookie, { name: "Forbidden" }, id);
  const [moved, denied] = await queueWrites("Workspace", id, () => membershipWrite("PATCH"), write);
  expect(moved.status).toBe(200);
  expect(denied.status).toBe(404);
  expect((await denied.json()).error.code).toBe("WORKSPACE_NOT_FOUND");
  expect((await write()).status).toBe(403);
  expect(await db.workspace.findUniqueOrThrow({ where: { id } })).toMatchObject({
    name: "Team",
    ownerId: member.userId,
  });
  expect((await patch(member.cookie, { name: "Allowed" }, id)).status).toBe(200);
});
