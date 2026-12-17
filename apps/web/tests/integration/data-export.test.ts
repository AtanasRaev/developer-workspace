import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { GET as personal, HEAD as personalHead } from "@/app/api/v1/account/export.zip/route";
import { GET as workspace } from "@/app/api/v1/workspaces/[id]/export.zip/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { exportFiles } from "../setup/export-zip";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

function accountExport(cookie?: string) {
  return apiRequest(personal, "/account/export.zip", { cookie });
}

function workspaceExport(id: string, cookie?: string) {
  return apiRequest(workspace, `/workspaces/${id}/export.zip`, { cookie, params: { id } });
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-disposition")).toBeNull();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ error: { code } });
}

async function personalWorkspace(userId: string) {
  return db.workspace.findFirstOrThrow({ where: { ownerId: userId, type: "PERSONAL" } });
}

function project(workspaceId: string, name: string) {
  return db.project.create({ data: { workspaceId, name, creationKey: randomUUID() } });
}

it("enforces verified sessions and current workspace roles", async () => {
  const owner = await createSignedInUser(db, "export-owner@example.test");
  const member = await createSignedInUser(db, "export-member@example.test");
  const admin = await createSignedInUser(db, "export-admin@example.test");
  const outside = await createSignedInUser(db, "export-outside@example.test");
  const team = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
    { userId: admin.userId, role: "ADMIN" },
  ]);
  const other = await personalWorkspace(outside.userId);

  await expectError(await accountExport(), 401, "UNAUTHENTICATED");
  await expectError(await workspaceExport(team), 401, "UNAUTHENTICATED");
  await expectError(await workspaceExport(team, outside.cookie), 404, "WORKSPACE_NOT_FOUND");
  await expectError(await workspaceExport(other.id, owner.cookie), 404, "WORKSPACE_NOT_FOUND");
  await expectError(await workspaceExport(team, member.cookie), 403, "FORBIDDEN");
  expect(
    JSON.parse((await exportFiles(await accountExport(member.cookie)))["profile.json"]!),
  ).toMatchObject([{ id: member.userId }]);
  for (const user of [owner, admin]) {
    const files = await exportFiles(await workspaceExport(team, user.cookie));
    expect(JSON.parse(files["workspace.json"]!)).toMatchObject([{ id: team }]);
    expect(JSON.parse(files["members.json"]!)).toMatchObject(
      expect.arrayContaining([
        {
          workspaceId: team,
          userId: member.userId,
          role: "MEMBER",
          user: { name: "Test User" },
        },
      ]),
    );
    expect(Object.values(files).join("")).not.toContain(member.email);
  }

  await db.user.update({ where: { id: owner.userId }, data: { emailVerified: false } });
  await expectError(await accountExport(owner.cookie), 401, "UNAUTHENTICATED");
  await expectError(await workspaceExport(team, owner.cookie), 401, "UNAUTHENTICATED");
});

it("selects only the caller's account records and only the selected workspace's project records", async () => {
  const owner = await createSignedInUser(db, "export-scope@example.test");
  const member = await createSignedInUser(db, "export-other@example.test");
  const own = await personalWorkspace(owner.userId);
  const team = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const personalProject = await project(own.id, "=Personal project");
  const sharedProject = await project(team, "Shared project");
  await db.projectGitHubRepository.create({
    data: {
      workspaceId: team,
      projectId: sharedProject.id,
      revision: 1,
      binding: "synthetic-binding",
      repositoryId: "123",
      name: "sample/project",
      verifiedAt: new Date("2025-01-02T00:00:00Z"),
      accessLost: true,
    },
  });
  const tokenCreatedAt = new Date("2025-01-02T00:00:00Z");
  const token = await db.projectTerminalToken.create({
    data: {
      workspaceId: own.id,
      projectId: personalProject.id,
      userId: owner.userId,
      digest: Buffer.alloc(32, 63),
      createdAt: tokenCreatedAt,
      expiresAt: new Date("2025-02-01T00:00:00Z"),
    },
  });
  const device = await db.herdrDevice.create({
    data: {
      workspaceId: own.id,
      userId: owner.userId,
      credentialDigest: Buffer.alloc(32, 64),
    },
  });
  const task = await db.task.create({
    data: {
      workspaceId: team,
      projectId: sharedProject.id,
      creationKey: randomUUID(),
      title: "Assigned task",
      type: "FEATURE",
      assignment: { create: { userId: member.userId } },
    },
  });
  const startsAt = new Date("2025-01-02T00:00:00Z");
  const endsAt = new Date("2025-01-02T00:01:00Z");
  const [personalEntry, teamEntry] = await Promise.all([
    db.timeEntry.create({
      data: {
        workspaceId: own.id,
        projectId: personalProject.id,
        startsAt,
        endsAt,
        creationKey: randomUUID(),
      },
    }),
    db.timeEntry.create({
      data: {
        workspaceId: team,
        projectId: sharedProject.id,
        startsAt,
        endsAt,
        creationKey: randomUUID(),
        timerUserId: member.userId,
      },
    }),
  ]);
  const response = await accountExport(owner.cookie);
  expect(response.headers.get("content-disposition")).toBe(
    'attachment; filename="devws-personal-export.zip"',
  );
  const files = await exportFiles(response);
  expect(JSON.parse(files["manifest.json"]!)).toMatchObject({
    schemaVersion: 1,
    scope: "personal",
    exportedAt: expect.stringMatching(/Z$/),
    appVersion: expect.any(String),
    counts: { profile: 1, timeEntries: 1, assignedTasks: 0 },
  });
  expect(JSON.parse(files["timeEntries.json"]!)).toMatchObject([{ id: personalEntry.id }]);
  expect(files["timeEntries.csv"]).toContain(`"'=Personal project",2025-01-02,60,false\r\n`);
  expect(JSON.parse(files["cliTokens.json"]!)).toMatchObject([{ id: token.id }]);
  expect(JSON.parse(files["herdrDevices.json"]!)).toMatchObject([{ id: device.id }]);
  expect(JSON.parse(files["sessions.json"]!)).not.toHaveLength(0);
  expect(Object.values(files).join("")).not.toMatch(
    /"(token|digest|credentialDigest|password)"\s*:/,
  );
  expect(Object.values(files).join("")).not.toContain(teamEntry.id);
  const memberFiles = await exportFiles(await accountExport(member.cookie));
  expect(JSON.parse(memberFiles["assignedTasks.json"]!)).toMatchObject([{ id: task.id }]);
  expect(JSON.parse(memberFiles["timeEntries.json"]!)).toMatchObject([{ id: teamEntry.id }]);

  const teamFiles = await exportFiles(await workspaceExport(team, owner.cookie));
  expect(JSON.parse(teamFiles["projects.json"]!)).toMatchObject([{ id: sharedProject.id }]);
  expect(JSON.parse(teamFiles["timeEntries.json"]!)).toMatchObject([{ id: teamEntry.id }]);
  expect(Object.values(teamFiles).join("")).not.toContain(personalProject.id);
  expect(JSON.parse(teamFiles["githubRepositories.json"]!)).toMatchObject([
    { projectId: sharedProject.id, name: "sample/project", accessLost: true },
  ]);
  expect(Object.values(teamFiles).join("")).not.toContain("synthetic-binding");
  expect(teamFiles["sessions.json"]).toBeUndefined();
});

it("limits export attempts and logs each prepared archive without its contents", async () => {
  const owner = await createSignedInUser(db, "export-log@example.test", "Synthetic payload");
  const { id } = await personalWorkspace(owner.userId);
  const log = vi.spyOn(process.stdout, "write");
  try {
    const head = await apiRequest(personalHead, "/account/export.zip", {
      method: "HEAD",
      cookie: owner.cookie,
    });
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();

    // A fixed test clock for this counter, even if the request crosses a minute boundary.
    const nextMinute = (BigInt(Math.floor(Date.now() / 60_000)) + 1n) * 60_000n;
    for (const scope of ["personal", "workspace"]) {
      await db.rateLimit.create({
        data: {
          key: `export|${scope}|${owner.userId}`,
          count: 2,
          lastRequest: nextMinute,
        },
      });
    }
    await exportFiles(await accountExport(owner.cookie));
    await expectError(await accountExport(owner.cookie), 429, "RATE_LIMITED");
    await exportFiles(await workspaceExport(id, owner.cookie));
    await expectError(await workspaceExport(id, owner.cookie), 429, "RATE_LIMITED");
    const events = log.mock.calls
      .map(([line]) => String(line))
      .filter((line) => line.includes('"event":"data_export.prepared"'));
    expect(events.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({
        userId: owner.userId,
        scope: "personal",
        exportedAt: expect.stringMatching(/Z$/),
      }),
      expect.objectContaining({ userId: owner.userId, scope: "workspace", workspaceId: id }),
    ]);
    expect(events.join("")).not.toContain(owner.email);
    expect(events.join("")).not.toContain("Synthetic payload");
  } finally {
    log.mockRestore();
  }
});

it("reads across page boundaries and rejects a ZIP that exceeds the byte limit", async () => {
  const owner = await createSignedInUser(db, "export-limit@example.test");
  const { id } = await personalWorkspace(owner.userId);
  const { id: projectId } = await project(id, "Large project");
  const tasks = Array.from({ length: 205 }, (_, index) => ({
    workspaceId: id,
    projectId,
    creationKey: randomUUID(),
    title: `Synthetic task ${index}`,
    type: "FEATURE" as const,
  }));
  await db.task.createMany({ data: tasks });
  const files = await exportFiles(await workspaceExport(id, owner.cookie));
  const rows = JSON.parse(files["tasks.json"]!) as { title: string }[];
  expect(rows).toHaveLength(tasks.length);
  expect(new Set(rows.map(({ title }) => title))).toEqual(new Set(tasks.map(({ title }) => title)));

  await db.task.createMany({
    data: Array.from({ length: 1000 }, (_, index) => ({
      ...tasks[index % tasks.length]!,
      creationKey: randomUUID(),
      description: "x".repeat(4000),
    })),
  });
  await expectError(await workspaceExport(id, owner.cookie), 400, "DATA_EXPORT_LIMIT");
});
