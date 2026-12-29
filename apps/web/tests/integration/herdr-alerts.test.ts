import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import type { HerdrAlert } from "@devws/contracts/herdr-alerts";
import { GET as preferences, PATCH as change } from "@/app/api/v1/account/herdr-alerts/route";
import { POST as intake } from "@/app/api/v1/herdr/intake/route";
import { POST as enroll } from "@/app/api/v1/workspaces/[id]/herdr-devices/route";
import { PATCH as updateProfile } from "@/app/api/v1/workspaces/[id]/herdr-profiles/[profileId]/route";
import { POST as assign } from "@/app/api/v1/workspaces/[id]/herdr-profiles/assignments/route";
import { GET as list } from "@/app/api/v1/workspaces/[id]/herdr-alerts/route";
import { GET as summary } from "@/app/api/v1/workspaces/[id]/herdr-alerts/summary/route";
import { PUT as read } from "@/app/api/v1/workspaces/[id]/herdr-alerts/read/route";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import * as database from "@/lib/db";
import { listAlerts, alertSummary, alertPage, alertTimeZone } from "@/modules/herdr/alerts";
import { herdrBaseline, herdrObservation, herdrSignal } from "../fixtures/herdr-monitoring";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = database.getDb();
let userId: string, cookie: string, workspaceId: string, deviceId: string, credential: string;
const account = "/account/herdr-alerts";
const headers = { origin: BASE_URL, "content-type": "application/json" };
const path = (id = workspaceId) => "/workspaces/" + id + "/herdr-alerts";
const options = (id = workspaceId) => ({ cookie, params: { id } });
beforeEach(async () => {
  await resetTestDatabase(db);
  ({ userId, cookie } = await createSignedInUser(db, "alert@example.com"));
  ({ id: workspaceId } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } }));
  const response = await apiRequest(enroll, "/workspaces/" + workspaceId + "/herdr-devices", {
    ...options(),
    headers,
    method: "POST",
    body: JSON.stringify({ enroll: true }),
  });
  expect(response.status).toBe(201);
  ({ id: deviceId, credential } = (await response.json()).data);
});

async function submit(input: unknown) {
  const response = await apiRequest(intake, "/herdr/intake", {
    method: "POST",
    headers: { ...headers, authorization: "Bearer " + credential },
    body: JSON.stringify(input),
  });
  expect(response.status).toBe(204);
}
async function page(query = "") {
  const response = await apiRequest(list, path() + query, options());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()) as {
    data: HerdrAlert[];
    pagination: { nextCursor: string | null };
  };
}
async function counts() {
  const response = await apiRequest(summary, path() + "/summary", options());
  expect(response.status).toBe(200);
  return (await response.json()).data;
}
function mark(through: string) {
  return apiRequest(read, path() + "/read", {
    ...options(),
    headers,
    method: "PUT",
    body: JSON.stringify({ through }),
  });
}
function patch(body: unknown) {
  return apiRequest(change, account, {
    cookie,
    headers,
    method: "PATCH",
    body: JSON.stringify(body),
  });
}
async function blocked() {
  const project = await db.project.create({
    data: { workspaceId, name: "Example", creationKey: randomUUID() },
  });
  const base = herdrBaseline([randomUUID()]);
  base.durableSessions = true;
  const source = base.observations[0]!;
  source.slotId = "b".repeat(64);
  await submit({ ...base, observations: [{ ...source, projectId: project.id }] });
  await submit(herdrSignal(base, 1));
  const observation = herdrObservation(
    base,
    source,
    2,
    "blocked",
    new Date(Date.now() - 1500).toISOString(),
  );
  await submit(observation);
  await submit(observation);
  return { base, source, project };
}
function createProfile() {
  return db.herdrAgentProfile.create({
    data: { workspaceId, userId, name: "Example agent", role: "WORKER" },
    select: { id: true, name: true },
  });
}

async function assignProfile(
  base: ReturnType<typeof herdrBaseline>,
  profileId: string,
  previousSession?: string,
) {
  const response = await apiRequest(
    assign,
    "/workspaces/" + workspaceId + "/herdr-profiles/assignments",
    {
      ...options(),
      headers,
      method: "POST",
      body: JSON.stringify({
        action: "assign",
        deviceId,
        agentSessionId: base.observations[0]!.agentSessionId,
        firstStreamId: base.streamId,
        assignmentRevision: 0,
        profileId,
        moveFrom: previousSession && { deviceId, agentSessionId: previousSession },
      }),
    },
  );
  expect(response.status).toBe(200);
}

async function startRun(slotId: string) {
  const base = herdrBaseline([randomUUID()], new Date().toISOString());
  base.durableSessions = true;
  base.observations[0]!.slotId = slotId;
  await submit(base);
  return base;
}

it("uses the assigned profile, accessible link and exact receipt proof independently of the short list", async () => {
  expect(await counts()).toEqual({ current: 0, unread: 0, newestId: null });
  const { source, project } = await blocked();
  const profile = await createProfile();
  await db.herdrAgentSession.updateMany({ where: { deviceId }, data: { profileId: profile.id } });
  const old = new Date(Date.now() - 120000);
  const alert = await db.herdrAlert.findFirstOrThrow();
  await db.herdrAlert.updateMany({ data: { receivedAt: old, observedAt: old } });
  await db.herdrAgentState.updateMany({ data: { attentionAt: null } });
  const id = String(alert.id);
  const expected = {
    id,
    read: false,
    state: "current",
    kind: "attention",
    resolvedAt: null,
    observedAt: old.toISOString(),
    receivedAt: old.toISOString(),
    profile: { id: profile.id, name: profile.name },
    project: { id: project.id, color: null, icon: null, name: project.name },
    agent: { session: source.agentSessionId, type: "codex", provider: "herdr" },
    device: { id: deviceId, name: null, revoked: false },
  };
  expect(
    (
      await page(
        "?state=current&from=" +
          new Date().toISOString() +
          "&profileId=" +
          profile.id +
          "&deviceId=" +
          deviceId +
          "&agentSessionId=" +
          source.agentSessionId +
          "&kind=attention",
      )
    ).data,
  ).toEqual([expected]);
  await db.project.update({ where: { id: project.id }, data: { color: "mint", icon: "orbit" } });
  expect((await page()).data[0]?.project).toEqual({
    ...expected.project,
    color: "mint",
    icon: "orbit",
  });
  expect(await counts()).toEqual({ current: 1, unread: 1, newestId: id });
  for (const filter of [
    "profileId=" + randomUUID(),
    "deviceId=" + randomUUID(),
    "agentSessionId=" + randomUUID(),
    "state=resolved",
    "kind=error",
    "kind=finished",
  ])
    expect((await page("?" + filter)).data).toEqual([]);
  await db.herdrAgentSession.updateMany({ data: { profileId: null } });
  expect((await page("?profileId=" + profile.id)).data).toEqual([]);
  await db.herdrAssociation.deleteMany({ where: { deviceId } });
  expect((await page()).data).toEqual([{ ...expected, profile: null, project: null }]);
  for (const data of [
    { attentionPosition: 2 },
    { attentionPosition: 1, attentionReceiptId: randomUUID() },
  ]) {
    await db.herdrAgentState.updateMany({ data });
    expect((await page()).data[0]?.state).toBe("historical");
  }
  await db.herdrAgentState.updateMany({ data: { attentionReceiptId: alert.receiptId } });
  const coverage = await db.herdrCoverage.findFirstOrThrow();
  await db.herdrCoverage.updateMany({ data: { heartbeatReceivedAt: old } });
  expect(await counts()).toEqual({ current: 0, unread: 1, newestId: id });
  await db.herdrCoverage.updateMany({
    data: { heartbeatReceivedAt: coverage.heartbeatReceivedAt },
  });
  await db.herdrDevice.update({ where: { id: deviceId }, data: { revokedAt: new Date() } });
  expect((await page("?state=historical")).data).toMatchObject([
    { device: { revoked: true }, resolvedAt: null },
  ]);
  expect((await counts()).current).toBe(0);
});

it.each(["before exit", "after exit", "before automatic replacement"])(
  "lists both runs when a profile assigned %s is reused in the same slot",
  async (order) => {
    const { base, source } = await blocked();
    const profile = await createProfile();
    if (order !== "after exit") await assignProfile(base, profile.id);
    const replacement =
      order === "before automatic replacement" ? await startRun(source.slotId!) : null;
    if (!replacement) {
      const exit = herdrBaseline([], new Date().toISOString());
      exit.durableSessions = true;
      exit.endedSessionIds = [source.agentSessionId];
      await submit(exit);
    }
    const where = { deviceId, agentSessionId: source.agentSessionId };
    expect((await db.herdrAgentSession.findFirstOrThrow({ where })).ended).toBe(true);
    if (order === "after exit") await assignProfile(base, profile.id);
    const original = (await page()).data;
    expect(original).toMatchObject([{ state: "historical", profile }]);
    expect((await page("?profileId=" + profile.id)).data).toEqual(original);

    const next = replacement ?? (await startRun(source.slotId!));
    await assignProfile(next, profile.id);
    const second = next.observations[0]!;
    await submit(herdrSignal(next, 1));
    await submit(herdrObservation(next, second, 2, "blocked", new Date().toISOString()));
    const { data } = await page();
    expect(data).toMatchObject([
      { agent: { session: second.agentSessionId }, profile },
      { agent: { session: source.agentSessionId }, profile },
    ]);
    expect((await page("?profileId=" + profile.id)).data).toEqual(data);
  },
);

it.each(["move", "archive"])(
  "keeps the profile only for observations before release on %s",
  async (action) => {
    const { base, source } = await blocked();
    const profile = await createProfile();
    await assignProfile(base, profile.id);
    const agentSessionId = source.agentSessionId;
    if (action === "move") {
      const target = await startRun("c".repeat(64));
      await assignProfile(target, profile.id, agentSessionId);
    } else {
      const response = await apiRequest(
        updateProfile,
        "/workspaces/" + workspaceId + "/herdr-profiles/" + profile.id,
        {
          cookie,
          params: { id: workspaceId, profileId: profile.id },
          headers,
          method: "PATCH",
          body: JSON.stringify({ revision: 1, archived: true }),
        },
      );
      expect(response.status).toBe(200);
    }
    const where = { deviceId, agentSessionId };
    const { releasedAt } = await db.herdrAgentSession.findFirstOrThrow({ where });
    expect(releasedAt).toBeInstanceOf(Date);
    // All three receipts arrive after release. Only the observation time selects the profile.
    const at = releasedAt!.getTime();
    const receivedAt = new Date(at + 2);
    await db.herdrAlert.updateMany({ where, data: { receivedAt, observedAt: new Date(at - 1) } });
    await db.herdrAlert.createMany({
      data: [at, at + 1].map((time) => ({
        ...sample(receivedAt),
        agentSessionId,
        observedAt: new Date(time),
      })),
    });
    const { data } = await page();
    expect(data).toMatchObject([
      { observedAt: new Date(at + 1).toISOString(), profile: null },
      { observedAt: releasedAt!.toISOString(), profile: null },
      { observedAt: new Date(at - 1).toISOString(), profile },
    ]);
    expect((await page("?profileId=" + profile.id)).data).toEqual([data[2]]);
  },
);

it("uses the defaults until the owner saves missing preferences", async () => {
  await blocked();
  const finished = { ...sample(new Date()), kind: "finished" };
  await db.herdrAlert.createMany({ data: [finished, { ...finished, position: 2 }] });
  const where = { userId };
  await db.userPreferences.delete({ where });
  expect((await (await apiRequest(preferences, account, { cookie })).json()).data).toEqual({
    attention: true,
    errors: true,
    finished: false,
  });
  expect(await counts()).toMatchObject({ unread: 1, current: 1 });
  expect(await db.userPreferences.findUnique({ where })).toBeNull();
  expect((await (await patch({ finished: true })).json()).data).toEqual({
    attention: true,
    errors: true,
    finished: true,
  });
  expect(await counts()).toMatchObject({ unread: 3, current: 1 });
});

it("applies switches to unread counts alone and keeps resolved and finished events", async () => {
  const { base, source } = await blocked();
  expect((await (await apiRequest(preferences, account, { cookie })).json()).data).toEqual({
    attention: true,
    errors: true,
    finished: false,
  });
  expect((await patch({})).status).toBe(400);
  expect((await patch({ errors: 1 })).status).toBe(400);
  expect((await (await patch({ attention: false, errors: false })).json()).data).toEqual({
    attention: false,
    errors: false,
    finished: false,
  });
  expect(await counts()).toMatchObject({ unread: 0, current: 1 });
  const resolvedAt = new Date(Date.now() - 500).toISOString();
  await submit(herdrObservation(base, source, 3, "working", resolvedAt));
  await submit(herdrObservation(base, source, 4, "done", new Date().toISOString()));
  const { data } = await page();
  expect(data).toMatchObject([
    { kind: "finished", state: "historical", resolvedAt: null, read: false },
    { kind: "attention", state: "resolved", resolvedAt, read: false },
  ]);
  expect((await page("?state=resolved")).data).toEqual([data[1]]);
  expect((await counts()).unread).toBe(0);
  expect((await (await patch({ finished: true })).json()).data).toEqual({
    attention: false,
    errors: false,
    finished: true,
  });
  expect(await counts()).toEqual({ current: 0, unread: 1, newestId: data[0]!.id });
  await patch({ attention: true });
  expect((await counts()).unread).toBe(2);
  expect((await mark(data[0]!.id)).status).toBe(200);
  expect((await counts()).unread).toBe(0);
});

function sample(receivedAt: Date) {
  return {
    workspaceId,
    deviceId,
    receivedAt,
    observedAt: receivedAt,
    kind: "attention",
    agentSessionId: randomUUID(),
    receiptId: randomUUID(),
    position: 1,
    agentType: "codex",
    provider: "herdr",
  };
}
it("paginates tied times across an insertion and caps enabled unread counts at 100", async () => {
  const time = new Date(Date.now() - 2000);
  await db.herdrAlert.createMany({ data: Array.from({ length: 100 }, () => sample(time)) });
  expect((await counts()).unread).toBe(100);
  const first = await page("?from=" + time.toISOString() + "&to=" + time.toISOString());
  expect(first.data).toHaveLength(50);
  const latest = await db.herdrAlert.create({ data: sample(time) });
  expect(await counts()).toEqual({ unread: "more", current: 0, newestId: String(latest.id) });
  const second = await page("?cursor=" + first.pagination.nextCursor);
  expect(second.pagination.nextCursor).toBeNull();
  const rows = await db.herdrAlert.findMany({ orderBy: { id: "desc" } });
  expect([...first.data, ...second.data].map((a) => a.id)).toEqual(
    rows.slice(1).map((a) => String(a.id)),
  );
  expect((await page("?to=" + new Date(time.getTime() - 1).toISOString())).data).toEqual([]);
  expect((await page("?from=" + new Date(time.getTime() + 1).toISOString())).data).toEqual([]);
  for (const invalid of [
    "limit=51",
    "cursor=bad",
    "cursor=" + time.toISOString() + "~9999999999999999999",
    "kind=unknown",
    "state=done",
    "deviceId=x",
    "from=" + time.toISOString() + "&to=2020-01-01T00:00:00.000Z",
  ]) {
    expect((await apiRequest(list, path() + "?" + invalid, options())).status).toBe(400);
  }
  for (const item of [first.data[0]!, first.data[0]!, second.data[0]!])
    expect((await mark(item.id)).status).toBe(200);
  expect((await counts()).unread).toBe(1);
  expect((await page()).data.slice(0, 2)).toMatchObject([{ read: false }, { read: true }]);
  expect((await mark(String(latest.id + 1n))).status).toBe(404);
});

it("does not mark an alert that arrives while the update waits", async () => {
  const at = new Date();
  const first = await db.herdrAlert.create({ data: sample(at) });
  let pending: Promise<Response> | undefined;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "HerdrAlert" WHERE id=${first.id} FOR UPDATE`;
    pending = mark(String(first.id));
    await vi.waitFor(
      async () => {
        const [row] = await tx.$queryRaw<
          { waiting: boolean }[]
        >`SELECT EXISTS (SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting`;
        expect(row?.waiting).toBe(true);
      },
      { timeout: 3000 },
    );
    await tx.herdrAlert.create({ data: sample(at) });
  });
  expect((await pending)?.status).toBe(200);
  expect((await page()).data).toMatchObject([{ read: false }, { read: true }]);
});

it("limits links and session filters to durable runs on the page only", async () => {
  const principal = { userId, authMethod: "session" as const, sessionId: randomUUID() };
  const {
    source: { agentSessionId },
  } = await blocked();
  const legacy = await db.herdrAlert.create({
    data: { ...sample(new Date()), agentSessionId, legacyStreamId: randomUUID() },
  });
  const missing = await db.herdrAlert.create({ data: sample(new Date()) });
  const all = await alertPage(principal, workspaceId, {});
  expect(all?.data).toMatchObject([
    { id: String(missing.id), durable: false },
    { id: String(legacy.id), durable: false },
    { durable: true },
  ]);
  const filtered = await alertPage(principal, workspaceId, { deviceId, agentSessionId });
  expect(filtered?.data).toEqual(all?.data.slice(2));
  const api = await page("?deviceId=" + deviceId + "&agentSessionId=" + agentSessionId);
  expect(api.data.map((row) => row.id)).toEqual(all?.data.slice(1).map((row) => row.id));
  for (const row of api.data) expect(row).not.toHaveProperty("durable");
});

it("reads the filtered page and global boundary in one snapshot without repairing preferences", async () => {
  const principal = { userId, authMethod: "session" as const, sessionId: randomUUID() };
  await db.userPreferences.delete({ where: { userId } });
  expect(await alertTimeZone(principal)).toBe("UTC");
  const at = new Date();
  const first = await db.herdrAlert.create({ data: sample(at) });
  const last = await db.herdrAlert.create({ data: { ...sample(at), kind: "finished" } });
  const transactions = vi.spyOn(db, "$transaction");
  try {
    const snapshot = await alertPage(principal, workspaceId, { kind: "attention" });
    expect(transactions).toHaveBeenCalledTimes(1);
    expect(transactions).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: "RepeatableRead",
    });
    expect(snapshot?.data.map((row) => row.id)).toEqual([String(first.id)]);
    expect(snapshot?.summary).toEqual({ newestId: String(last.id), unread: 1, current: 0 });
    expect(await db.userPreferences.findUnique({ where: { userId } })).toBeNull();
  } finally {
    transactions.mockRestore();
  }
});

it("includes exactly 720 hours and rejects older boundaries", async () => {
  const principal = { userId, authMethod: "session" as const, sessionId: randomUUID() };
  await db.$transaction(async (tx) => {
    const [clock] = await tx.$queryRaw<
      { at: Date }[]
    >`SELECT date_trunc('milliseconds',transaction_timestamp()) - interval '720 hours' AS at`;
    const at = clock!.at;
    const expired = await tx.herdrAlert.create({ data: sample(new Date(at.getTime() - 1)) });
    const visible = await tx.herdrAlert.create({ data: sample(at) });
    const client = {
      ...tx,
      $transaction: (fn: (client: Prisma.TransactionClient) => unknown) => fn(tx),
    };
    const spy = vi.spyOn(database, "getDb").mockReturnValue(client as unknown as PrismaClient);
    try {
      expect((await listAlerts(principal, workspaceId, {})).data.map((a) => a.id)).toEqual([
        String(visible.id),
      ]);
      expect(await alertSummary(principal, workspaceId)).toEqual({
        unread: 1,
        current: 0,
        newestId: String(visible.id),
      });
      expect((await mark(String(expired.id))).status).toBe(404);
    } finally {
      spy.mockRestore();
    }
  });
});

it("rejects foreign boundaries, Team access, members, other accounts and device credentials", async () => {
  const alert = await db.herdrAlert.create({ data: sample(new Date()) });
  const other = await createSignedInUser(db, "other-alert@example.com");
  const personal = workspaceId;
  const team = await createTeamWorkspace(db, userId, [{ userId: other.userId, role: "MEMBER" }]);
  for (const [id, session, status] of [
    [team, cookie, 404],
    [team, other.cookie, 403],
    [personal, other.cookie, 404],
  ] as const) {
    expect((await apiRequest(list, path(id), { ...options(id), cookie: session })).status).toBe(
      status,
    );
  }
  for (const [handler, url] of [
    [summary, path() + "/summary"],
    [list, path()],
    [preferences, account],
  ] as const) {
    expect(
      (
        await apiRequest(handler, url, {
          params: { id: personal },
          headers: { authorization: "Bearer " + credential },
        })
      ).status,
    ).toBe(401);
  }
  cookie = other.cookie;
  workspaceId = (await db.workspace.findFirstOrThrow({ where: { ownerId: other.userId } })).id;
  expect((await mark(String(alert.id))).status).toBe(404);
  expect(await counts()).toEqual({ current: 0, unread: 0, newestId: null });
  await db.workspaceMember.updateMany({ where: { workspaceId }, data: { role: "MEMBER" } });
  expect((await patch({ finished: true })).status).toBe(403);
  await db.workspaceMember.deleteMany({ where: { workspaceId } });
  expect((await apiRequest(preferences, account, { cookie })).status).toBe(404);
});
