import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { GET as personal, HEAD as personalHead } from "@/app/api/v1/account/export.zip/route";
import {
  GET as workspace,
  HEAD as workspaceHead,
} from "@/app/api/v1/workspaces/[id]/export.zip/route";
import { getDb } from "@/lib/db";
import { writePersonalRows } from "@/modules/data-export/personal";
import { ExportRows } from "@/modules/data-export/rows";
import { writeWorkspaceRows } from "@/modules/data-export/workspace";
import { ExportZip } from "@/modules/data-export/zip";
import { enrollHerdrDevice } from "@/modules/herdr/devices";
import { authenticateTerminalToken, issueProjectTerminalToken } from "@/modules/terminal-tokens";
import { savedConnection, sharingConfirmation } from "../fixtures/github-connection";
import { apiRequest } from "../setup/api-request";
import { expectExportFields } from "../setup/export-fields";
import { populateExport } from "../setup/export-fixture";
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

it("keeps Owner notes on legacy Team entries out of current and former Members' exports", async () => {
  const owner = await createSignedInUser(db, "entry-owner@example.test");
  const member = await createSignedInUser(db, "entry-member@example.test");
  const workspaceId = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const { id: projectId } = await project(workspaceId, "Shared work");
  const { id: taskId } = await db.task.create({
    data: {
      workspaceId,
      projectId,
      title: "Owner task",
      type: "FEATURE",
      creationKey: randomUUID(),
    },
  });
  // Timer entries recorded before session links have a recorder but no session.
  const legacyEntry = (timerUserId: string) =>
    db.timeEntry.create({
      data: {
        workspaceId,
        projectId,
        timerUserId,
        creationKey: randomUUID(),
        startsAt: new Date("2025-01-02T00:00:00Z"),
        endsAt: new Date("2025-01-02T00:01:00Z"),
        billable: false,
        taskId,
        description: "Owner note",
      },
    });
  const entry = await legacyEntry(member.userId);
  const own = await legacyEntry(owner.userId);
  const checkMember = async () => {
    const files = await exportFiles(await accountExport(member.cookie));
    const entries = JSON.parse(files["timeEntries.json"]!);
    expect(entries).toMatchObject([{ id: entry.id, projectId, timerUserId: member.userId }]);
    for (const field of ["billable", "taskId", "description"]) {
      expect(entries[0]).not.toHaveProperty(field);
    }
    const contents = Object.values(files).join("");
    expect(contents).not.toContain(taskId);
    expect(contents).not.toContain("Owner note");
    expect(files["timeEntries.csv"]).toContain(",2025-01-02,60,\r\n");
  };
  await checkMember();
  await db.workspaceMember.delete({
    where: { workspaceId_userId: { workspaceId, userId: member.userId } },
  });
  await db.timeEntry.update({
    where: { id: entry.id },
    data: { description: "Owner note after removal" },
  });
  await checkMember();
  const personal = await exportFiles(await accountExport(owner.cookie));
  expect(JSON.parse(personal["timeEntries.json"]!)).toMatchObject([
    { id: own.id, taskId, description: "Owner note", billable: false },
  ]);
  const team = await exportFiles(await workspaceExport(workspaceId, owner.cookie));
  expect(JSON.parse(team["timeEntries.json"]!)).toContainEqual(
    expect.objectContaining({
      id: entry.id,
      taskId,
      description: "Owner note after removal",
      billable: false,
    }),
  );
});

it("checks former members, Viewers and bearer credentials on GET and HEAD", async () => {
  const owner = await createSignedInUser(db, "export-credentials@example.test");
  const former = await createSignedInUser(db, "export-former@example.test");
  const viewer = await createSignedInUser(db, "export-viewer@example.test");
  const team = await createTeamWorkspace(db, owner.userId, [
    { userId: former.userId, role: "MEMBER" },
    { userId: viewer.userId, role: "VIEWER" },
  ]);
  const shared = await project(team, "Synthetic Team project");
  const entry = await db.timeEntry.create({
    data: {
      workspaceId: team,
      projectId: shared.id,
      timerUserId: former.userId,
      creationKey: randomUUID(),
      startsAt: new Date("2025-01-02T00:00:00Z"),
      endsAt: new Date("2025-01-02T00:01:00Z"),
    },
  });
  await db.workspaceMember.delete({
    where: { workspaceId_userId: { workspaceId: team, userId: former.userId } },
  });
  const own = await personalWorkspace(owner.userId);
  const ownProject = await project(own.id, "Synthetic Personal project");
  const session = await db.session.findFirstOrThrow({ where: { userId: owner.userId } });
  const principal = { authMethod: "session" as const, userId: owner.userId, sessionId: session.id };
  const terminal = await issueProjectTerminalToken(principal, own.id, ownProject.id, {
    purpose: "TIMER",
    control: false,
  });
  const device = await enrollHerdrDevice(principal, own.id);
  const terminalBearer = `Bearer ${terminal.token}`;
  expect(await authenticateTerminalToken(terminalBearer)).toMatchObject({ userId: owner.userId });

  for (const method of ["GET", "HEAD"]) {
    const accountRoute = method === "GET" ? personal : personalHead;
    const workspaceRoute = method === "GET" ? workspace : workspaceHead;
    for (const [user, status, code] of [
      [former, 404, "WORKSPACE_NOT_FOUND"],
      [viewer, 403, "FORBIDDEN"],
    ] as const) {
      await expectError(
        await apiRequest(workspaceRoute, `/workspaces/${team}/export.zip`, {
          method,
          cookie: user.cookie,
          params: { id: team },
        }),
        status,
        code,
      );
      const response = await apiRequest(accountRoute, "/account/export.zip", {
        method,
        cookie: user.cookie,
      });
      if (method === "HEAD") {
        expect(response.status).toBe(200);
        expect(response.body).toBeNull();
        expect(response.headers.get("content-type")).toBe("application/zip");
      } else {
        const files = await exportFiles(response);
        expect(JSON.parse(files["profile.json"]!)).toMatchObject([{ id: user.userId }]);
        if (user === former) {
          expect(JSON.parse(files["timeEntries.json"]!)).toMatchObject([{ id: entry.id }]);
          expect(JSON.parse(files["timeEntries.json"]!)[0]).not.toHaveProperty("billable");
          expect(files["timeEntries.csv"]).toContain(`"${shared.id}",2025-01-02,60,\r\n`);
          expect(files["timeEntries.csv"]).not.toContain(shared.name);
        }
      }
    }
    for (const authorization of [terminalBearer, `Bearer ${device.credential}`]) {
      const options = { method, headers: { authorization } };
      await expectError(
        await apiRequest(accountRoute, "/account/export.zip", options),
        401,
        "UNAUTHENTICATED",
      );
      await expectError(
        await apiRequest(workspaceRoute, `/workspaces/${own.id}/export.zip`, {
          ...options,
          params: { id: own.id },
        }),
        401,
        "UNAUTHENTICATED",
      );
    }
  }
});

it("uses the same snapshot after a write commits between the JSON and CSV reads", async () => {
  const owner = await createSignedInUser(db, "export-snapshot@example.test");
  const { id } = await personalWorkspace(owner.userId);
  const { id: projectId } = await project(id, "Snapshot project");
  const entry = await db.timeEntry.create({
    data: {
      workspaceId: id,
      projectId,
      creationKey: randomUUID(),
      billable: false,
      startsAt: new Date("2025-01-02T00:00:00Z"),
      endsAt: new Date("2025-01-02T00:01:00Z"),
    },
  });
  const changedEnd = new Date("2025-01-02T00:02:00Z");
  const csv = ExportRows.prototype.csv;
  const add = ExportZip.prototype.add;
  for (const download of [
    () => accountExport(owner.cookie),
    () => workspaceExport(id, owner.cookie),
  ]) {
    await db.timeEntry.update({ where: { id: entry.id }, data: { endsAt: entry.endsAt } });
    let jsonWritten = false;
    const jsonFile = vi.spyOn(ExportZip.prototype, "add").mockImplementation(async function (
      this: ExportZip,
      ...args: Parameters<typeof add>
    ) {
      await add.apply(this, args);
      if (args[0] === "timeEntries.json") jsonWritten = true;
    });
    const betweenReads = vi.spyOn(ExportRows.prototype, "csv").mockImplementation(async function (
      this: ExportRows,
      ...args: Parameters<typeof csv>
    ) {
      if (args[0] === "timeEntries") {
        expect(jsonWritten).toBe(true);
        await db.timeEntry.update({ where: { id: entry.id }, data: { endsAt: changedEnd } });
      }
      return csv.apply(this, args);
    });
    try {
      const files = await exportFiles(await download());
      expect(JSON.parse(files["timeEntries.json"]!)).toMatchObject([
        { id: entry.id, endsAt: entry.endsAt.toISOString() },
      ]);
      expect(files["timeEntries.csv"]).toContain('"Snapshot project",2025-01-02,60,false\r\n');
      expect(await db.timeEntry.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({
        endsAt: changedEnd,
      });
    } finally {
      betweenReads.mockRestore();
      jsonFile.mockRestore();
    }
  }
});

it("bounds personal task reads by the bytes in multibyte descriptions", async () => {
  const owner = await createSignedInUser(db, "export-descriptions@example.test");
  const workspaceId = await createTeamWorkspace(db, owner.userId);
  const { id: projectId } = await project(workspaceId, "Synthetic Team project");
  const description = "😀".repeat(4_000);
  const tasks = await db.task.createManyAndReturn({
    data: Array.from({ length: 60 }, () => ({
      workspaceId,
      projectId,
      description,
      creationKey: randomUUID(),
      title: "Assigned task",
      type: "FEATURE",
    })),
    select: { id: true },
  });
  await db.teamTaskAssignment.createMany({
    data: tasks.map(({ id }) => ({ workspaceId, projectId, taskId: id, userId: owner.userId })),
  });

  const zip = await ExportZip.create(new AbortController().signal);
  try {
    await db.$transaction(
      async (tx) => {
        const reads = vi.spyOn(tx.task, "findMany");
        try {
          const rows = new ExportRows(zip);
          await writePersonalRows(tx, rows, owner.userId);
          expect(rows.counts.assignedTasks).toBe(tasks.length);
          expect(reads.mock.calls.length).toBeGreaterThan(1);
          for (const [page] of reads.mock.calls) {
            expect(page!.take! * Buffer.byteLength(description)).toBeLessThan(256 * 1024);
          }
        } finally {
          reads.mockRestore();
        }
      },
      { isolationLevel: "RepeatableRead" },
    );
  } finally {
    await zip.close();
  }
});

it("bounds database reads by the size of nested assignee arrays", async () => {
  const owner = await createSignedInUser(db, "export-arrays@example.test");
  const { id } = await personalWorkspace(owner.userId);
  const { id: projectId } = await project(id, "Synthetic project");
  const assignees = Array.from({ length: 100 }, () => ({
    userId: randomUUID(),
    name: "Synthetic name ".repeat(10),
  }));
  const task = { workspaceId: id, projectId, title: "Synthetic task", type: "FEATURE" as const };
  await db.task.createMany({
    data: Array.from({ length: 120 }, () => ({
      ...task,
      creationKey: randomUUID(),
      completedAssignees: assignees,
    })),
  });

  async function checkRead(oversize: boolean) {
    const zip = await ExportZip.create(new AbortController().signal);
    try {
      await db.$transaction(
        async (tx) => {
          const reads = vi.spyOn(tx.task, "findMany");
          try {
            const rows = new ExportRows(zip);
            const result = writeWorkspaceRows(tx, rows, id, owner.userId, true);
            if (oversize) {
              await expect(result).rejects.toMatchObject({ code: "DATA_EXPORT_LIMIT" });
              expect(reads).not.toHaveBeenCalled();
            } else {
              await result;
              expect(rows.counts.tasks).toBe(120);
              expect(reads.mock.calls.length).toBeGreaterThan(1);
              for (const [page] of reads.mock.calls) {
                expect(page!.take! * Buffer.byteLength(JSON.stringify(assignees))).toBeLessThan(
                  256 * 1024,
                );
              }
            }
          } finally {
            reads.mockRestore();
          }
        },
        { isolationLevel: "RepeatableRead" },
      );
    } finally {
      await zip.close();
    }
  }
  await checkRead(false);
  await db.task.deleteMany({ where: { workspaceId: id } });
  await db.task.create({
    data: {
      ...task,
      creationKey: randomUUID(),
      completedAssignees: Array.from(
        { length: 21_000 },
        (_, i) => assignees[i % assignees.length]!,
      ),
    },
  });
  await checkRead(true);
});

it("selects only the caller's account records and only the selected workspace's project records", async () => {
  const owner = await createSignedInUser(db, "export-scope@example.test");
  const member = await createSignedInUser(db, "export-other@example.test");
  const own = await personalWorkspace(owner.userId);
  const team = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const personalProject = await project(own.id, "=Personal project");
  await db.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId: team, userId: member.userId } },
    data: {
      shareWorkStatus: true,
      shareWorkProject: true,
      shareLastActive: true,
      lastActiveHour: new Date("2024-06-07T08:00:00Z"),
    },
  });
  const sharedProject = await project(team, "Shared project");
  const mark = { color: "pink", icon: "grid-2x2" };
  await db.project.update({ where: { id: sharedProject.id }, data: mark });
  await db.projectGitHubRepository.create({
    data: {
      workspaceId: team,
      projectId: sharedProject.id,
      revision: 1,
      binding: "a".repeat(64),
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
  expect(JSON.parse(memberFiles["memberships.json"]!)).toContainEqual(
    expect.objectContaining({
      workspaceId: team,
      shareWorkStatus: true,
      shareWorkProject: true,
      shareLastActive: true,
    }),
  );
  expect(JSON.parse(files["memberships.json"]!)).toContainEqual(
    expect.objectContaining({
      workspaceId: team,
      shareWorkStatus: false,
      shareWorkProject: false,
      shareLastActive: false,
    }),
  );
  expect(JSON.parse(memberFiles["assignedTasks.json"]!)).toMatchObject([{ id: task.id }]);
  expect(JSON.parse(memberFiles["timeEntries.json"]!)).toMatchObject([{ id: teamEntry.id }]);

  const teamFiles = await exportFiles(await workspaceExport(team, owner.cookie));
  expect(JSON.parse(teamFiles["projects.json"]!)).toMatchObject([
    { id: sharedProject.id, ...mark },
  ]);
  expect(JSON.parse(teamFiles["timeEntries.json"]!)).toMatchObject([{ id: teamEntry.id }]);
  expect(Object.values(teamFiles).join("")).not.toContain(personalProject.id);
  expect(JSON.parse(teamFiles["githubRepositories.json"]!)).toMatchObject([
    { projectId: sharedProject.id, name: "sample/project", accessLost: true },
  ]);
  expect(Object.values(teamFiles).join("")).not.toContain("a".repeat(64));
  expect(teamFiles["sessions.json"]).toBeUndefined();
  for (const archive of [files, memberFiles, teamFiles]) {
    expect(Object.values(archive).join("")).not.toMatch(/lastActiveHour|2024-06-07T08/);
  }
  expect(Object.values(teamFiles).join("")).not.toContain("shareLastActive");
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

it("exports exactly the approved files and fields in both scopes", async () => {
  const owner = await createSignedInUser(db, "export-fields@example.test");
  const { personalId, workspaceId } = await populateExport(db, owner.userId);
  await db.feedback.create({
    data: { userId: owner.userId, category: "IDEA", message: "Export fixture" },
  });
  expectExportFields("personal", [await exportFiles(await accountExport(owner.cookie))]);
  const team = await exportFiles(await workspaceExport(workspaceId, owner.cookie));
  expect(JSON.parse(team["projects.json"]!)).toMatchObject([{ color: null, icon: null }]);
  expect(JSON.parse(team["invoiceLines.json"]!)).toMatchObject([{ text: null }]);
  const admin = await createSignedInUser(db, "export-admin-lines@example.test");
  await db.workspaceMember.create({ data: { workspaceId, userId: admin.userId, role: "ADMIN" } });
  const limited = await exportFiles(await workspaceExport(workspaceId, admin.cookie));
  expect(JSON.parse(limited["invoiceLines.json"]!)[0]).not.toHaveProperty("text");
  expect(JSON.parse(team["invoices.json"]!)).toMatchObject([{ dueDate: "2025-02-01" }]);
  expect(team["invoices.csv"]!.split("\r\n")[1]?.split(",").slice(-2)).toEqual([
    "2025-01-02T01:00:00.000Z",
    "2025-02-01",
  ]);
  expectExportFields("workspace", [
    team,
    await exportFiles(await workspaceExport(personalId, owner.cookie)),
  ]);
});

it("exports the connector identity and Team confirmation only to the connector", async () => {
  const owner = await createSignedInUser(db, "connector@example.com");
  const admin = await createSignedInUser(db, "admin@example.com");
  const workspaceId = await createTeamWorkspace(db, owner.userId, [
    { userId: admin.userId, role: "ADMIN" },
  ]);
  const { id: projectId } = await project(workspaceId, "Shared");
  const connection = savedConnection(workspaceId, projectId, owner.userId);
  const confirmation = sharingConfirmation(owner.userId);
  await db.projectGitHubRepository.create({ data: { ...connection, ...confirmation } });
  const own = await exportFiles(await accountExport(owner.cookie));
  expect(JSON.parse(own["githubConnections.json"]!)).toEqual([
    {
      workspaceId,
      projectId,
      connectedBy: owner.userId,
      githubUserId: connection.githubUserId,
      githubLogin: connection.githubLogin,
      repositoryRole: "admin",
      verifiedAt: connection.verifiedAt.toISOString(),
      ...confirmation,
      sharingConfirmedAt: confirmation.sharingConfirmedAt.toISOString(),
    },
  ]);
  expect(JSON.parse(own["manifest.json"]!).counts.githubConnections).toBe(1);
  for (const archive of [
    await accountExport(admin.cookie),
    await workspaceExport(workspaceId, admin.cookie),
    await workspaceExport(workspaceId, owner.cookie),
  ]) {
    const files = await exportFiles(archive);
    expect(files["githubConnections.json"]).toBeUndefined();
    expect(Object.values(files).join("")).not.toMatch(
      /synthetic-connector|githubUserId|sharingConfirmed|sharingTextVersion/,
    );
  }
});
