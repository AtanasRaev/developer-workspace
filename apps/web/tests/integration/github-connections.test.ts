import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { savedConnection, sharingConfirmation } from "../fixtures/github-connection";
import { resetTestDatabase } from "../setup/reset-db";
import { createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

function user() {
  return db.user.create({ data: { name: "Synthetic", email: `${randomUUID()}@example.com` } });
}
function project(workspaceId: string) {
  return db.project.create({ data: { workspaceId, name: "Fixture", creationKey: randomUUID() } });
}
async function team() {
  const { id: userId } = await user();
  const workspaceId = await createTeamWorkspace(db, userId);
  const { id: projectId } = await project(workspaceId);
  return { ...savedConnection(workspaceId, projectId, userId), ...sharingConfirmation(userId) };
}

it("isolates both composite foreign keys and limits repository reuse to different workspaces", async () => {
  const a = await team();
  const b = await team();
  const slots = db.projectGitHubRepository;
  await expect(slots.create({ data: { ...a, projectId: b.projectId } })).rejects.toMatchObject({
    code: "P2003",
  });
  await expect(
    slots.create({
      data: { ...a, connectedBy: b.connectedBy, ...sharingConfirmation(b.connectedBy) },
    }),
  ).rejects.toMatchObject({ code: "P2003" });
  await slots.create({ data: a });
  const other = await slots.create({ data: b });
  await expect(slots.create({ data: { ...a, repositoryId: "66" } })).rejects.toMatchObject({
    code: "P2002",
  });
  await expect(
    slots.create({ data: { ...a, projectId: (await project(a.workspaceId)).id } }),
  ).rejects.toMatchObject({ code: "P2002" });
  await slots.updateMany({
    where: { workspaceId: a.workspaceId },
    data: { accessLost: true, url: null, lossReason: "role_lost" },
  });
  expect(await slots.findFirstOrThrow({ where: { workspaceId: b.workspaceId } })).toEqual(other);
  await db.workspace.delete({ where: { id: a.workspaceId } });
  expect(await slots.findMany()).toEqual([other]);
  await db.project.delete({ where: { id: b.projectId } });
  expect(await slots.count()).toBe(0);
});

it("rejects incomplete or mixed rows, invalid IDs and unconfirmed Team sharing", async () => {
  const valid = await team();
  const slots = db.projectGitHubRepository;
  for (const change of [
    { binding: "a".repeat(64) },
    { binding: null, repositoryId: null, name: null, url: null, verifiedAt: null },
    { appId: null },
    { installationId: null },
    { accountId: null },
    { connectedBy: null },
    { githubUserId: null },
    { repositoryId: "0" },
    { appId: "01" },
    { installationId: "-2" },
    { accountId: "9007199254740992" },
    { githubUserId: "3.5" },
    { accountType: "Group" },
    { visibility: "unknown" },
    { repositoryRole: "root" },
    { verifiedAt: null },
    { accessLost: true, url: null },
    { accessLost: true, url: null, lossReason: "free text" },
    { lossReason: "role_lost" },
    { sharingConfirmedBy: null },
    { sharingConfirmedBy: randomUUID() },
    { sharingConfirmedAt: null },
    { sharingTextVersion: 0 },
    { sharingTextVersion: null },
    { sharingConfirmedBy: null, sharingConfirmedAt: null, sharingTextVersion: null },
  ]) {
    await expect(
      slots.create({ data: { ...valid, ...change } }),
      JSON.stringify(change),
    ).rejects.toThrow();
  }
  const scope = { workspaceId: valid.workspaceId, projectId: valid.projectId, revision: 1 };
  await expect(slots.create({ data: { ...scope, githubLogin: "synthetic" } })).rejects.toThrow();
  await expect(
    slots.create({
      data: {
        ...scope,
        binding: "app",
        repositoryId: "44",
        name: valid.name,
        url: valid.url,
        verifiedAt: valid.verifiedAt,
      },
    }),
  ).rejects.toThrow();
  await slots.create({ data: valid });
});

it("accepts GitHub display logins and rejects invalid characters and lengths", async () => {
  const data = await team();
  const slots = db.projectGitHubRepository;
  const { workspaceId, projectId } = data;
  const where = { workspaceId_projectId: { workspaceId, projectId } };
  await slots.create({ data: { ...data, githubLogin: "name_company" } });
  for (const githubLogin of ["abc-", "ab--c", "-A1", "_", "a".repeat(39)]) {
    expect((await slots.update({ where, data: { githubLogin } })).githubLogin).toBe(githubLogin);
  }
  for (const githubLogin of [
    "",
    "a".repeat(40),
    "a".repeat(39) + " ",
    "a b",
    "a\tb",
    "a\n",
    "a\u0001b",
    "a@b",
    "a.b",
    "a/b",
    "a\\b",
  ]) {
    await expect(
      slots.update({ where, data: { githubLogin } }),
      JSON.stringify(githubLogin),
    ).rejects.toMatchObject({ meta: { driverAdapterError: { cause: { code: "23514" } } } });
  }
});

it("keeps the GitHub identity and target fixed across rechecks, loss and recovery", async () => {
  const data = await team();
  const { workspaceId, projectId } = data;
  const where = { workspaceId_projectId: { workspaceId, projectId } };
  const slots = db.projectGitHubRepository;
  await slots.create({ data });
  for (const field of ["githubUserId", "appId", "installationId", "accountId", "repositoryId"]) {
    await expect(slots.update({ where, data: { [field]: "99" } }), field).rejects.toMatchObject({
      meta: { driverAdapterError: { cause: { code: "23514" } } },
    });
  }
  const recheck = {
    githubLogin: "renamed_user",
    repositoryRole: "write",
    visibility: "public",
    name: "Synthetic/Renamed",
    url: "https://github.com/Synthetic/Renamed",
    verifiedAt: new Date("2026-02-01T00:00:00Z"),
  };
  const verified = await slots.update({ where, data: recheck });
  expect(verified).toMatchObject({ ...data, ...recheck });
  const loss = { accessLost: true, lossReason: "role_lost", url: null };
  expect(await slots.update({ where, data: loss })).toEqual({ ...verified, ...loss });
  await expect(slots.update({ where, data: { githubUserId: "99" } })).rejects.toThrow();
  const recovery = { accessLost: false, lossReason: null, url: recheck.url };
  expect(await slots.update({ where, data: recovery })).toEqual(verified);
});

async function transferOwnership() {
  const data = await team();
  const { workspaceId, projectId, connectedBy } = data;
  await db.projectGitHubRepository.create({ data });
  const next = await user();
  await db.workspaceMember.create({ data: { workspaceId, userId: next.id, role: "OWNER" } });
  await db.workspace.update({ where: { id: workspaceId }, data: { ownerId: next.id } });
  await db.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId, userId: connectedBy } },
    data: { role: "MEMBER" },
  });
  return { data, next, where: { workspaceId_projectId: { workspaceId, projectId } } };
}

it("requires a disconnect and a new identity and confirmation after a Team transfer", async () => {
  const { data, next, where } = await transferOwnership();
  const slots = db.projectGitHubRepository;
  const change = { connectedBy: next.id, sharingConfirmedBy: next.id };
  await expect(slots.update({ where, data: change })).rejects.toMatchObject({
    meta: { driverAdapterError: { cause: { code: "23514" } } },
  });
  expect(await slots.findUniqueOrThrow({ where })).toMatchObject(data);
  const disconnect = {
    revision: 2,
    binding: null,
    repositoryId: null,
    name: null,
    url: null,
    verifiedAt: null,
  };
  expect(await slots.update({ where, data: disconnect })).toMatchObject({
    connectedBy: null,
    githubUserId: null,
    githubLogin: null,
    sharingConfirmedBy: null,
    sharingConfirmedAt: null,
    sharingTextVersion: null,
  });
  const reconnect = {
    ...data,
    ...change,
    revision: 3,
    githubUserId: "66",
    githubLogin: "next_owner",
    sharingConfirmedAt: new Date("2026-02-01T00:00:00Z"),
  };
  await expect(
    slots.update({ where, data: { ...reconnect, githubUserId: null } }),
  ).rejects.toThrow();
  await expect(
    slots.update({ where, data: { ...reconnect, sharingConfirmedAt: null } }),
  ).rejects.toThrow();
  expect(await slots.update({ where, data: reconnect })).toMatchObject(reconnect);
});

it("disconnects on connector deletion after ownership transfer and clears personal data", async () => {
  const {
    data: { connectedBy },
    where,
  } = await transferOwnership();
  await db.user.delete({ where: { id: connectedBy } });
  const slot = await db.projectGitHubRepository.findUniqueOrThrow({ where });
  expect(slot).toMatchObject({ revision: 2, accessLost: false });
  for (const [key, value] of Object.entries(slot)) {
    if (!["workspaceId", "projectId", "revision", "accessLost"].includes(key))
      expect(value, key).toBeNull();
  }
});
