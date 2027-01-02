import timers from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { Client, type QueryConfig } from "pg";
import { expect, it, beforeEach, vi } from "vitest";
import { HerdrMonitoringDetailResponse } from "@devws/contracts/herdr-monitoring";
import type { HerdrProfileSession } from "@devws/contracts/herdr-profiles";
import { getAgentDetails } from "@/modules/herdr/monitoring";
import { getDb } from "@/lib/db";
import {
  changeAssignments,
  createProfile,
  openProfileSessions,
  updateProfile,
} from "@/modules/herdr/profiles";
import { herdrBaseline } from "../fixtures/herdr-monitoring";
import { operationRequest, writeHeaders, enrollDevice } from "../setup/authorization-fixtures";
import { createSignedInUser, createTeamWorkspace, type TestUser } from "../setup/users";
import { resetTestDatabase } from "../setup/reset-db";
import { exportFiles } from "../setup/export-zip";

const db = getDb();
let owner: TestUser, id: string, clock: number;
beforeEach(async () => {
  await resetTestDatabase(db);
  owner = await createSignedInUser(db, "profiles@example.com");
  id = (await db.workspace.findFirstOrThrow({ where: { ownerId: owner.userId } })).id;
  clock = Date.now() - 20000;
});

function call(op: string, body?: object, profileId?: string, query?: string) {
  return operationRequest(
    op,
    {
      params: { id, ...(profileId ? { profileId } : {}) },
      headers: writeHeaders,
      cookie: owner.cookie,
      query,
      body: body && JSON.stringify(body),
    },
    false,
  );
}
async function result(response: Promise<Response>, status = 200) {
  const r = await response;
  expect(r.status).toBe(status);
  const json = await r.json();
  return status >= 400 ? json.error.details[0] : json.data;
}
const create = (name = "Sol") => result(call("createHerdrProfile", { name }), 201);
const patch = (profileId: string, body: object, status = 200) =>
  result(call("updateHerdrProfile", body, profileId), status);
const change = (body: object, status = 200) => result(call("changeHerdrAssignments", body), status);
async function page(response: Promise<Response>) {
  const r = await response;
  expect(r.status).toBe(200);
  const { data, pagination } = await r.json();
  expect(pagination.nextCursor === null || typeof pagination.nextCursor === "string").toBe(true);
  return { items: data, nextCursor: pagination.nextCursor };
}
const history = (profileId: string, cursor?: string) =>
  page(call("listHerdrProfileSessions", undefined, profileId, cursor && "?cursor=" + cursor));
async function list(query = "") {
  const result = await page(call("listHerdrProfiles", undefined, undefined, query));
  expect(result.nextCursor).toBeNull();
  return result;
}
type Device = Awaited<ReturnType<typeof enrollDevice>>;
type Run = {
  deviceId: string;
  firstStreamId: string;
  agentSessionId: string;
  assignmentRevision: number;
};
const assign = (
  run: Run,
  profileId: string,
  moveFrom?: Pick<Run, "deviceId" | "agentSessionId">,
) => ({ action: "assign", ...run, profileId, moveFrom });
const identity = ({ deviceId, agentSessionId }: Run) => ({ deviceId, agentSessionId });
const confirmation = (run: Run, profileId: string, previous: Pick<Run, "agentSessionId">) => ({
  ...run,
  profileId,
  profileRevision: 1,
  previousSessionId: previous.agentSessionId,
});
async function start(
  device: Device,
  slots: number[],
  options: {
    legacy?: boolean;
    gap?: boolean;
    ids?: string[];
    core?: boolean;
    claude?: boolean;
    end?: Run[];
  } = {},
) {
  const base = herdrBaseline(
    options.ids ?? slots.map(() => randomUUID()),
    new Date(++clock).toISOString(),
  );
  if (!options.legacy) {
    base.durableSessions = true;
    base.gapBeforeBaseline = options.gap ?? false;
    base.endedSessionIds = options.end?.map((r) => r.agentSessionId);
    for (const [index, row] of base.observations.entries()) {
      row.slotId = slots[index]!.toString(16).padStart(64, "0");
      if (options.core) row.provider = "herdr-core";
      if (options.claude) row.agentType = "claude";
    }
  }
  const response = await operationRequest(
    "receiveHerdrSubmission",
    {
      headers: { ...writeHeaders, authorization: "Bearer " + device.credential },
      body: JSON.stringify(base),
    },
    false,
  );
  expect(response.status).toBe(204);
  return base.observations.map((row) => ({
    deviceId: device.id,
    firstStreamId: base.streamId,
    agentSessionId: row.agentSessionId,
    assignmentRevision: 0,
  }));
}
async function current(run: Run) {
  const devices = await result(call("listHerdrDevices"));
  const sessions: HerdrProfileSession[] =
    devices.find((d: Device) => d.id === run.deviceId).profileSessions ?? [];
  return sessions.find((s) => s.agentSessionId === run.agentSessionId)!;
}

it.each([
  ["E\u0301", "é"],
  ["Ｆoo", "foo"],
  ["ﬀ", "FF"],
])("compares %s and %s on create, rename and restore", async (name, equivalent) => {
  const p = await create(name);
  expect(p.name).toBe(name.normalize("NFC"));
  expect((await result(call("createHerdrProfile", { name: equivalent }), 409)).code).toBe(
    "profile_name_taken",
  );
  const other = await create("Spare");
  expect((await patch(other.id, { revision: 1, name: equivalent }, 409)).code).toBe(
    "profile_name_taken",
  );
  await patch(p.id, { revision: 1, archived: true });
  await patch(other.id, { revision: 1, name: equivalent });
  expect((await patch(p.id, { revision: 2, archived: false }, 409)).code).toBe(
    "profile_name_taken",
  );
  await expect(
    db.herdrAgentProfile.updateMany({ where: { id: p.id }, data: { archivedAt: null } }),
  ).rejects.toMatchObject({ code: "P2002" });
});

it("identifies missing fields in a batch and a partial dismissal", async () => {
  const item = confirmation(
    {
      deviceId: randomUUID(),
      agentSessionId: randomUUID(),
      firstStreamId: randomUUID(),
      assignmentRevision: 0,
    },
    randomUUID(),
    { agentSessionId: randomUUID() },
  );
  const items = Array(10).fill(item);
  items[6] = { ...item, previousSessionId: undefined };
  expect(await change({ action: "confirm", items }, 400)).toEqual({
    path: ["items", 6, "previousSessionId"],
    code: "invalid_type",
  });
  expect(await change({ action: "dismiss", ...item, profileRevision: undefined }, 400)).toEqual({
    path: ["profileRevision"],
    code: "invalid_type",
  });
});

it("keeps final sigma distinct and saves NFC on rename", async () => {
  const regular = await create("Σ");
  await create("ς");
  expect((await call("createHerdrProfile", { name: "σ" })).status).toBe(409);
  expect((await patch(regular.id, { revision: 1, name: "e\u0301" })).name).toBe("é");
});

it("checks revisions, unique active names, both limits, roles and name privacy", async () => {
  const log = vi.spyOn(process.stdout, "write");
  const err = vi.spyOn(process.stderr, "write");
  const addresses = vi.spyOn(Request.prototype, "url", "get");
  const marker = "B3_PRIVATE_NAME";
  try {
    const profile = await create("  " + marker + " ");
    expect(profile).toMatchObject({
      name: marker,
      role: "UNSPECIFIED",
      revision: 1,
      liveSession: null,
    });
    expect(
      await result(call("createHerdrProfile", { name: marker.toLowerCase() }), 409),
    ).toMatchObject({ code: "profile_name_taken" });
    expect((await call("createHerdrProfile", { name: marker + "\n" })).status).toBe(400);
    await patch(profile.id, { revision: 1, archived: true });
    expect(await list()).toEqual({ items: [], nextCursor: null });
    expect((await list("?archived=true")).items[0].id).toBe(profile.id);
    const duplicate = await create(marker);
    expect((await patch(profile.id, { revision: 2, archived: false }, 409)).code).toBe(
      "profile_name_taken",
    );
    expect((await patch(profile.id, { revision: 1, name: "Change" }, 409)).code).toBe(
      "stale_profile",
    );
    expect((await call("deleteHerdrProfile", { revision: 1 }, profile.id)).status).toBe(409);
    await result(call("deleteHerdrProfile", { revision: 1 }, duplicate.id));
    await patch(profile.id, { revision: 2, name: "Бета", role: "ORCHESTRATOR", archived: false });
    expect((await call("createHerdrProfile", { name: "бета" })).status).toBe(409);
    const more = await create("Alpha");
    expect((await patch(more.id, { revision: 1, name: "БЕТА" }, 409)).code).toBe(
      "profile_name_taken",
    );
    expect((await list("?role=ORCHESTRATOR")).items).toMatchObject([{ id: profile.id }]);
    expect((await list()).items[0].name).toBe("Alpha");
    await db.herdrAgentProfile.createMany({
      data: Array.from({ length: 97 }, (_, i) => ({
        workspaceId: id,
        userId: owner.userId,
        name: "P" + i,
        role: "WORKER",
      })),
    });
    expect(
      (await Promise.all(["A", "B"].map((name) => call("createHerdrProfile", { name }))))
        .map((r) => r.status)
        .sort(),
    ).toEqual([201, 409]);
    expect((await list()).items).toHaveLength(100);
    expect((await list("?role=WORKER")).items).toHaveLength(97);
    expect((await result(call("createHerdrProfile", { name: "Extra" }), 409)).code).toBe(
      "active_profile_limit",
    );
    await patch(more.id, { revision: 1, archived: true });
    await create("Spare");
    expect((await patch(more.id, { revision: 2, archived: false }, 409)).code).toBe(
      "active_profile_limit",
    );
    await patch(profile.id, { revision: 3, archived: true });
    await db.herdrAgentProfile.createMany({
      data: Array.from({ length: 399 }, (_, i) => ({
        workspaceId: id,
        userId: owner.userId,
        name: "X" + i,
        role: "WORKER",
        archivedAt: new Date(),
      })),
    });
    expect((await result(call("createHerdrProfile", { name: "One more" }), 409)).code).toBe(
      "profile_limit",
    );
    await patch(more.id, { revision: 2, archived: false });
    expect((await list("?archived=all")).items).toHaveLength(500);
    const urls = addresses.mock.results.map((result) => String(result.value));
    expect(urls.some((url) => url.includes("herdr-profiles"))).toBe(true);
    expect(urls.join("").toLowerCase()).not.toContain(marker.toLowerCase());
    expect(
      [...log.mock.calls, ...err.mock.calls]
        .map((c) => String(c[0]))
        .join("")
        .toLowerCase(),
    ).not.toContain(marker.toLowerCase());
  } finally {
    addresses.mockRestore();
    log.mockRestore();
    err.mockRestore();
  }
});

it.each([false, true])(
  "rules 1–4, 6 and 7 keep a proven run, isolate replacements and require consent (core %s)",
  async (core) => {
    const device = await enrollDevice(id, owner);
    const other = await enrollDevice(id, owner);
    const profile = await create();
    const legacyOnly = (await start(device, [1], { legacy: true }))[0]!;
    expect((await change(assign(legacyOnly, profile.id), 409)).code).toBe(
      "durable_session_required",
    );
    const first = (await start(device, [1], { core }))[0]!;
    expect((await change({ action: "dismiss", ...first }, 409)).code).toBe("stale_suggestion");
    expect(await current(first)).toMatchObject({ profile: null, suggestion: null });
    await change(assign(first, profile.id));
    // Neither a conversation reset nor a connector restart changes the proven UUID.
    await start(device, [1], { core, ids: [first.agentSessionId] });
    expect(await current(first)).toMatchObject({
      profile: { id: profile.id },
      firstStreamId: first.firstStreamId,
    });
    // Interleave the same slot on another device. Its unassigned run must
    // neither inherit the suggestion nor hide the real predecessor.
    const shared = randomUUID();
    const elsewhere = (await start(other, [1], { core, ids: [shared] }))[0]!;
    const next = (await start(device, [1], { core, claude: true, ids: [shared] }))[0]!;
    expect(await current(elsewhere)).toMatchObject({ profile: null, suggestion: null });
    expect(await current(next)).toMatchObject({
      profile: null,
      suggestion: {
        profile: { id: profile.id, name: "Sol", role: "UNSPECIFIED" },
        previousAgentType: "codex",
        agentType: "claude",
      },
    });
    expect((await history(profile.id)).items).toMatchObject([
      { agentSessionId: first.agentSessionId, ended: true },
    ]);
    const query = "?deviceId=" + device.id;
    const plain = await result(call("getHerdrMonitoring", undefined, undefined, query));
    expect(HerdrMonitoringDetailResponse.safeParse({ data: plain }).success).toBe(true);
    expect(JSON.stringify(plain)).not.toContain("Sol");
    expect(plain.devices[0].readings[0]).not.toHaveProperty("profile");
    const web = await result(
      call("getHerdrMonitoring", undefined, undefined, query + "&profiles=true"),
    );
    expect(web.devices[0].readings[0]).toMatchObject({
      profile: null,
      suggestion: { profile: { id: profile.id } },
    });
    expect(web.devices[0].history).toContainEqual(
      expect.objectContaining({
        agentSessionId: first.agentSessionId,
        profile: { id: profile.id, name: "Sol", role: "UNSPECIFIED" },
      }),
    );
    await change(assign(elsewhere, profile.id));
    expect(
      (await change({ action: "confirm", items: [confirmation(next, profile.id, first)] }, 409))
        .code,
    ).toBe("stale_suggestion");
    expect((await current(next)).suggestion).toBeNull();
    await change({ action: "remove", ...elsewhere, assignmentRevision: 1 });
    await patch(profile.id, { revision: 1, archived: true });
    expect((await current(next)).suggestion).toBeNull();
    await patch(profile.id, { revision: 2, archived: false });
    await change({ action: "dismiss", ...next });
    await start(device, [1], { core, claude: true, ids: [next.agentSessionId] });
    expect((await current(next)).suggestion).toBeNull();
    await change(
      {
        action: "confirm",
        items: [confirmation({ ...next, assignmentRevision: 1 }, profile.id, first)],
      },
      409,
    );
    const [same, different] = await start(device, [1, 2], { core });
    expect((await current(same!)).suggestion).toBeNull();
    expect((await current(different!)).suggestion).toBeNull();
    await change(assign(same!, profile.id));
    const switched = (await start(device, [1], { core: !core }))[0]!;
    expect((await current(switched)).suggestion).toBeNull();
    const legacy = (await start(device, [1], { legacy: true, ids: [first.agentSessionId] }))[0]!;
    expect((await change(assign(legacy, profile.id), 409)).code).toBe("durable_session_required");
    const legacyMonitor = await result(
      call("getHerdrMonitoring", undefined, undefined, query + "&profiles=true"),
    );
    expect(legacyMonitor.devices[0].readings[0].profile).toBeNull();
    expect(legacyMonitor.devices[0].readings[0]).not.toHaveProperty("firstStreamId");
  },
);

it("uses server time across devices and the device key when history times tie", async () => {
  const d = await enrollDevice(id, owner),
    other = await enrollDevice(id, owner);
  const p = await create();
  const one = (await start(d, [0]))[0]!;
  await change(assign(one, p.id));
  await start(d, [], { end: [one] });
  clock -= 1000;
  const two = (await start(other, [0]))[0]!;
  await change(assign(two, p.id));
  expect((await history(p.id)).items.map((r: Run) => r.deviceId)).toEqual([other.id, d.id]);
  await db.herdrAgentSession.updateMany({
    where: { workspaceId: id },
    data: { firstAcceptedAt: new Date() },
  });
  expect((await history(p.id)).items.map((r: Run) => r.deviceId)).toEqual(
    [other.id, d.id].sort().reverse(),
  );
});

it("saves server acceptance once and keeps slot order and history without receipts", async () => {
  const d = await enrollDevice(id, owner);
  const p = await create();
  const initial = (await start(d, [0]))[0]!;
  const first = (await start(d, [0]))[0]!;
  const receipt = await db.herdrSubmission.findFirstOrThrow({
    where: { deviceId: d.id, streamId: first.firstStreamId },
  });
  expect(receipt.receivedAt.getTime()).toBeGreaterThan(receipt.sentAt.getTime());
  await change(assign(first, p.id));
  await start(d, [0], { ids: [first.agentSessionId] });
  expect(await current(first)).toMatchObject({
    startedAt: receipt.sentAt.toISOString(),
    firstAcceptedAt: receipt.receivedAt.toISOString(),
  });
  const next = (await start(d, [0]))[0]!;
  // Force equal receipt times on the same slot. Device time breaks the tie.
  await db.herdrAgentSession.updateMany({
    where: identity(initial),
    data: { firstAcceptedAt: receipt.receivedAt },
  });
  await db.herdrSubmission.deleteMany({
    where: { deviceId: d.id, streamId: { not: next.firstStreamId } },
  });
  const principal = {
    userId: owner.userId,
    authMethod: "session" as const,
    sessionId: randomUUID(),
  };
  expect(await getAgentDetails(principal, id, d.id, first.agentSessionId)).toMatchObject({
    reading: { observedAt: null, status: "unknown" },
    run: { ended: true, profile: { id: p.id } },
  });
  expect((await current(next)).suggestion?.previousSessionId).toBe(first.agentSessionId);
  expect((await history(p.id)).items).toMatchObject([
    {
      agentSessionId: first.agentSessionId,
      firstAcceptedAt: receipt.receivedAt.toISOString(),
      suggestion: null,
    },
  ]);
});

it.each([false, true])("saves both first times on durable inserts with gap=%s", async (gap) => {
  const d = await enrollDevice(id, owner);
  const first = await start(d, [0, 1, 2], { gap });
  async function checkTimes(run: Run) {
    const receipt = await db.herdrSubmission.findFirstOrThrow({
      where: { deviceId: run.deviceId, streamId: run.firstStreamId, sequence: 0 },
    });
    expect(receipt.receivedAt.getTime()).toBeGreaterThan(receipt.sentAt.getTime());
    expect(await db.herdrAgentSession.findFirstOrThrow({ where: identity(run) })).toMatchObject({
      firstStreamId: run.firstStreamId,
      firstAcceptedAt: receipt.receivedAt,
      firstBaselineAt: receipt.sentAt,
    });
  }
  for (const run of first) await checkTimes(run);
  // Keep one session, replace a slot, end another session and add a new slot.
  const mixed = await start(d, [0, 1, 3], {
    ids: [first[0]!.agentSessionId, randomUUID(), randomUUID()],
    gap,
    end: [first[2]!],
  });
  for (const run of [...first, ...mixed.slice(1)]) await checkTimes(run);
  const afterEnd = await start(d, [2], { gap, core: true });
  await checkTimes(afterEnd[0]!);
});

it("releases all device locks before a retry and bounds session waits", async () => {
  const [a, b] = [await enrollDevice(id, owner), await enrollDevice(id, owner)].sort((x, y) =>
    x.id.localeCompare(y.id),
  );
  const source = (await start(a!, [0]))[0]!;
  const target = (await start(b!, [0]))[0]!;
  const profile = await create();
  await change(assign(source, profile.id));
  const move = assign(target, profile.id, identity(source));
  const pause = vi.spyOn(timers, "setTimeout");
  try {
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "HerdrDevice" WHERE id=${b!.id}::uuid FOR UPDATE`;
      // Keep B locked. At the first retry, intake must be able to lock A.
      pause.mockImplementationOnce(async () => {
        await start(a!, [0], { ids: [source.agentSessionId] });
      });
      expect((await change(move, 409)).code).toBe("profile_busy_try_again");
      expect(pause).toHaveBeenCalledTimes(3);
      await tx.$queryRaw`SELECT id FROM "HerdrDevice" WHERE id=${a!.id}::uuid FOR UPDATE NOWAIT`;
      expect((await change(move, 409)).code).toBe("profile_busy_try_again");
    });
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "HerdrDevice" WHERE id=${a!.id}::uuid FOR UPDATE`;
      expect((await change(move, 409)).code).toBe("profile_busy_try_again");
      expect((await patch(profile.id, { revision: 1, archived: true }, 409)).code).toBe(
        "profile_busy_try_again",
      );
    });
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT ended FROM "HerdrAgentSession" WHERE "deviceId"=${b!.id}::uuid FOR UPDATE`;
      expect((await change(move, 409)).code).toBe("profile_busy_try_again");
    });
    expect((await current(source)).assignmentRevision).toBe(1);
    expect((await current(target)).profile).toBeNull();
    let signalPause!: () => void;
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      signalPause = resolve;
    });
    const resumed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let pending: Promise<Response> | undefined;
    try {
      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "HerdrDevice" WHERE id=${b!.id}::uuid FOR UPDATE`;
        pause.mockImplementationOnce(async () => {
          signalPause();
          await resumed;
        });
        pending = call("changeHerdrAssignments", move);
        await Promise.race([
          paused,
          pending.then(() => {
            throw Error("Expected a retry");
          }),
        ]);
      });
    } finally {
      resume();
    }
    await result(pending!);
    expect((await current(target)).profile?.id).toBe(profile.id);
  } finally {
    pause.mockRestore();
  }
});

it("rule 5 serializes competing assignments and permits a checked move even from a revoked device", async () => {
  const devices = [await enrollDevice(id, owner), await enrollDevice(id, owner)];
  const profile = await create();
  const runs = await Promise.all(devices.map(async (d) => (await start(d, [0]))[0]!));
  const responses = await Promise.all(
    runs.map((run) => call("changeHerdrAssignments", assign(run, profile.id))),
  );
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
  const winner = responses.findIndex((r) => r.ok);
  const live = runs[winner]!,
    next = runs[1 - winner]!;
  const detail = (await responses[1 - winner]!.json()).error.details[0];
  expect(detail).toEqual({
    code: "profile_in_use",
    path: ["moveFrom", live.deviceId, live.agentSessionId],
  });
  expect((await list()).items[0].liveSession).toEqual(identity(live));
  await expect(
    db.herdrAgentSession.updateMany({ where: identity(next), data: { profileId: profile.id } }),
  ).rejects.toMatchObject({ code: "P2002" });
  await db.herdrDevice.update({ where: { id: live.deviceId }, data: { revokedAt: new Date() } });
  await change(assign(next, profile.id, identity(next)), 409);
  await change(assign(next, profile.id, identity(live)));
  const released = await current(live);
  expect(released).toMatchObject({
    profile: { id: profile.id },
    releasedAt: expect.any(String),
    assignmentRevision: 2,
    suggestion: null,
  });
  expect((await list()).items).toMatchObject([{ liveSession: identity(next) }]);
  expect((await current(next)).profile?.id).toBe(profile.id);
  expect((await change(assign(live, profile.id), 409)).code).toBe("stale_assignment");
  await change(assign({ ...next, assignmentRevision: 1 }, profile.id, identity(live)), 409);
  const files = await exportFiles(await call("exportWorkspaceData"));
  expect(JSON.parse(files["herdrProfiles.json"]!)).toEqual([
    {
      id: profile.id,
      name: "Sol",
      role: "UNSPECIFIED",
      createdAt: profile.createdAt,
      archivedAt: null,
    },
  ]);
  expect(JSON.parse(files["herdrProfileCounts.json"]!)).toHaveLength(2);
  expect(JSON.parse(files["herdrProfileCounts.json"]!)).toContainEqual({
    deviceId: next.deviceId,
    profileId: profile.id,
    sessions: 1,
    open: 1,
  });
  expect(JSON.parse(files["herdrProfileCounts.json"]!)).toContainEqual({
    deviceId: live.deviceId,
    profileId: profile.id,
    sessions: 1,
    open: 0,
  });
  expect(Object.values(files).join("")).not.toContain(next.agentSessionId);
  await patch(profile.id, { revision: 1, archived: true });
  expect(await current(next)).toMatchObject({
    profile: { id: profile.id },
    releasedAt: expect.any(String),
    assignmentRevision: 2,
  });
  expect(await current(live)).toEqual(released);
  expect((await list("?archived=true")).items).toMatchObject([{ liveSession: null }]);
  expect((await change(assign({ ...next, assignmentRevision: 2 }, profile.id), 409)).code).toBe(
    "profile_archived",
  );
});

it("retains a release across intake and restore until the owner explicitly replaces or removes it", async () => {
  const d = await enrollDevice(id, owner);
  const [source, target, spare] = await start(d, [0, 1, 2]);
  const p = await create(),
    q = await create("Two");
  await change(assign(source!, p.id));
  await change(assign(target!, p.id, identity(source!)));
  const old = await current(source!);
  expect(old.releasedAt).toEqual(expect.any(String));
  await start(d, [0], { ids: [source!.agentSessionId] });
  expect(await current(source!)).toEqual(old);
  const query = "?deviceId=" + d.id;
  const plain = await result(call("getHerdrMonitoring", undefined, undefined, query));
  expect(plain.devices[0].readings[0]).not.toHaveProperty("releasedAt");
  const web = await result(
    call("getHerdrMonitoring", undefined, undefined, query + "&profiles=true"),
  );
  for (const rows of [web.devices[0].readings, web.devices[0].history]) {
    expect(rows).toContainEqual(
      expect.objectContaining({
        agentSessionId: source!.agentSessionId,
        profile: old.profile,
        releasedAt: old.releasedAt,
      }),
    );
  }
  const replacement = assign({ ...source!, assignmentRevision: 2 }, q.id);
  expect(await change(replacement, 409)).toEqual({
    path: ["replaceHistory"],
    code: "confirm_replace_history",
  });
  expect(await current(source!)).toEqual(old);
  await change({ ...replacement, replaceHistory: true });
  expect(await current(source!)).toMatchObject({
    profile: { id: q.id },
    releasedAt: null,
    assignmentRevision: 3,
  });
  expect((await history(p.id)).items).toMatchObject([{ agentSessionId: target!.agentSessionId }]);
  await patch(q.id, { revision: 1, archived: true });
  const archived = await current(source!);
  expect(archived.releasedAt).toEqual(expect.any(String));
  expect((await result(call("deleteHerdrProfile", { revision: 2 }, q.id), 409)).code).toBe(
    "profile_has_sessions",
  );
  expect((await patch(q.id, { revision: 2, archived: false })).liveSession).toBeNull();
  expect(await current(source!)).toEqual(archived);
  expect((await change(assign({ ...source!, assignmentRevision: 4 }, q.id), 409)).code).toBe(
    "confirm_replace_history",
  );
  await change(assign(spare!, q.id));
  await change({ action: "remove", ...source!, assignmentRevision: 4 });
  expect(await current(source!)).toMatchObject({
    profile: null,
    releasedAt: null,
    assignmentRevision: 5,
  });
  expect((await history(q.id)).items).toMatchObject([{ agentSessionId: spare!.agentSessionId }]);
  const files = await exportFiles(await call("exportWorkspaceData"));
  expect(JSON.parse(files["herdrProfileCounts.json"]!)).toContainEqual({
    deviceId: d.id,
    profileId: null,
    sessions: 1,
    open: 1,
  });
});

it("dismisses only the displayed suggestion and still accepts a session alone", async () => {
  const d = await enrollDevice(id, owner);
  const [first, other] = await start(d, [0, 1]);
  const alpha = await create("Alpha");
  const beta = await create("Beta");
  await change(assign(first!, alpha.id));
  await change(assign(other!, beta.id));
  const [next, last] = await start(d, [0, 1], { end: [first!, other!] });
  const dismiss = { action: "dismiss", ...confirmation(next!, alpha.id, first!) };
  const before = await current(next!);
  expect(before.suggestion?.profile.id).toBe(alpha.id);
  for (const mismatch of [
    { profileId: beta.id },
    { profileRevision: 2 },
    { previousSessionId: other!.agentSessionId },
  ]) {
    expect((await change({ ...dismiss, ...mismatch }, 409)).code).toBe("stale_suggestion");
    expect(await current(next!)).toEqual(before);
  }
  expect((await change(dismiss)).items).toEqual([
    { ...next, assignmentRevision: 1, profileId: null },
  ]);
  await change({ action: "dismiss", ...last });
  for (const run of [next!, last!])
    expect(await current(run)).toMatchObject({
      suggestion: null,
      profile: null,
      assignmentRevision: 1,
    });
});

it("checks the selected profile revision before a move and accepts an omitted revision", async () => {
  const d = await enrollDevice(id, owner);
  const [first, next] = await start(d, [0, 1]);
  const p = await create("Nova");
  await change(assign(first!, p.id));
  const move = assign(next!, p.id, identity(first!));
  const renamed = await patch(p.id, { revision: p.revision, name: "Vega" });
  const source = await current(first!);
  const target = await current(next!);
  expect((await change({ ...move, profileRevision: p.revision }, 409)).code).toBe("stale_profile");
  expect(await current(first!)).toEqual(source);
  expect(await current(next!)).toEqual(target);
  await change({ ...move, profileRevision: renamed.revision });
  expect((await current(next!)).profile?.name).toBe("Vega");
  expect((await current(first!)).releasedAt).not.toBeNull();
});

it("suggests the direct released predecessor only when active and free", async () => {
  const d = await enrollDevice(id, owner);
  const [run, other] = await start(d, [0, 1]);
  const p = await create();
  await change(assign(run!, p.id));
  await patch(p.id, { revision: 1, archived: true });
  const next = (await start(d, [0]))[0]!;
  expect((await current(next)).suggestion).toBeNull();
  await patch(p.id, { revision: 2, archived: false });
  expect((await current(next)).suggestion).toMatchObject({
    profile: { id: p.id },
    previousSessionId: run!.agentSessionId,
  });
  await change(assign(other!, p.id));
  expect((await current(next)).suggestion).toBeNull();
  await patch(p.id, { revision: 3, archived: true });
  await patch(p.id, { revision: 4, archived: false });
  await change({
    action: "confirm",
    items: [{ ...confirmation(next, p.id, run!), profileRevision: 5 }],
  });
  expect((await history(p.id)).items).toMatchObject([
    { agentSessionId: next.agentSessionId, releasedAt: null, suggestion: null },
    ...[other!, run!]
      .sort((a, b) => b.agentSessionId.localeCompare(a.agentSessionId))
      .map((r) => ({
        agentSessionId: r.agentSessionId,
        releasedAt: expect.any(String),
        suggestion: null,
      })),
  ]);
  const correction = assign({ ...run!, assignmentRevision: 2 }, p.id);
  expect((await change(correction, 409)).code).toBe("confirm_replace_history");
  await change({ ...correction, replaceHistory: true });
  expect(
    (await history(p.id)).items.find((r: Run) => r.agentSessionId === run!.agentSessionId),
  ).toMatchObject({ releasedAt: null, ended: true });
});

it.each(["source", "target"])("keeps history when a move races the %s exit", async (side) => {
  const d = await enrollDevice(id, owner),
    other = await enrollDevice(id, owner);
  const a = (await start(d, [0]))[0]!,
    b = (await start(other, [0]))[0]!;
  const p = await create();
  await change(assign(a, p.id));
  // Race the two real requests. If intake wins the device lock, let it
  // commit before the retry. The separate lock test covers retry exhaustion.
  const moving = call("changeHerdrAssignments", assign(b, p.id, identity(a)));
  const exit = side === "source" ? start(d, [], { end: [a] }) : start(other, [], { end: [b] });
  const pause = vi.spyOn(timers, "setTimeout").mockImplementationOnce(async () => {
    await exit;
  });
  let move: Response;
  try {
    [move] = await Promise.all([moving, exit]);
    if (pause.mock.calls.length) {
      expect(pause).toHaveBeenCalledTimes(1);
      expect(move.ok).toBe(false);
    }
  } finally {
    pause.mockRestore();
  }
  if (!move.ok) {
    expect(move.status).toBe(409);
    expect((await move.json()).error.details[0].code).toBe("stale_move");
  }
  const rows = (await history(p.id)).items;
  expect(rows).toHaveLength(move.ok ? 2 : 1);
  expect(rows.find((r: Run) => r.deviceId === d.id)).toMatchObject({
    ended: side === "source",
    releasedAt: move.ok ? expect.any(String) : null,
    assignmentRevision: move.ok ? 2 : 1,
  });
  if (move.ok)
    expect(rows[0]).toMatchObject({
      agentSessionId: b.agentSessionId,
      ended: side === "target",
      releasedAt: null,
    });
});

it.each(["race", "busy"])(
  "archives against continuing intake without restoring the reservation (%s)",
  async (mode) => {
    const d = await enrollDevice(id, owner);
    const a = (await start(d, [0]))[0]!;
    const p = await create();
    await change(assign(a, p.id));
    const body = { revision: 1, archived: true };
    const archive = () => call("updateHerdrProfile", body, p.id);
    const intake = () => start(d, [0], { ids: [a.agentSessionId] });
    const [response] =
      mode === "busy"
        ? await Promise.all([
            db.$transaction(async (tx) => {
              await tx.$queryRaw`SELECT id FROM "HerdrDevice" WHERE id=${d.id}::uuid FOR UPDATE`;
              const response = await archive();
              expect(response.status).toBe(409);
              return response;
            }),
            intake(),
          ])
        : await Promise.all([archive(), intake()]);
    if (response.status === 409) {
      expect((await response.json()).error.details[0].code).toBe("profile_busy_try_again");
      expect((await list()).items).toMatchObject([
        { id: p.id, revision: 1, archivedAt: null, liveSession: identity(a) },
      ]);
      expect(await current(a)).toMatchObject({
        profile: { id: p.id },
        releasedAt: null,
        ended: false,
        assignmentRevision: 1,
      });
      await patch(p.id, body);
    } else {
      await result(Promise.resolve(response));
    }
    const saved = await current(a);
    expect(saved).toMatchObject({
      profile: { id: p.id },
      releasedAt: expect.any(String),
      ended: false,
      assignmentRevision: 2,
    });
    await start(d, [0], { ids: [a.agentSessionId] });
    expect(await current(a)).toEqual(saved);
  },
);

it("checks every suggestion and rolls back a stale batch even during replacement", async () => {
  const d = await enrollDevice(id, owner);
  const [p, q] = await Promise.all([create(), create("Two")]);
  const previous = await start(d, [0, 1]);
  await change(assign(previous[0]!, p.id));
  await change(assign(previous[1]!, q.id));
  const next = await start(d, [0, 1]);
  const items = next.map((run, i) => confirmation(run, [p, q][i].id, previous[i]!));
  for (const bad of [
    { profileRevision: 2 },
    { previousSessionId: randomUUID() },
    { profileId: p.id },
  ]) {
    expect(
      (await change({ action: "confirm", items: [items[0], { ...items[1], ...bad }] }, 409)).code,
    ).toBe("stale_suggestion");
    expect((await current(next[0]!)).profile).toBeNull();
  }
  expect((await change({ action: "confirm", items })).items).toMatchObject([
    { profileId: p.id },
    { profileId: q.id },
  ]);
  const third = await start(d, [0, 1]);
  const batch = {
    action: "confirm",
    items: third.map((run, i) => confirmation(run, [p, q][i].id, next[i]!)),
  };
  const [response] = await Promise.all([call("changeHerdrAssignments", batch), start(d, [1])]);
  expect([200, 409]).toContain(response.status);
  const rows = await db.herdrAgentSession.findMany({
    where: { agentSessionId: { in: third.map((r) => r.agentSessionId) }, profileId: { not: null } },
  });
  expect(rows.length).toBe(response.ok ? 2 : 0);
  await change(batch, 409);
  const fourth = await start(d, [2, 3]);
  await change(assign(fourth[0]!, p.id, response.ok ? identity(third[0]!) : undefined));
  await change(assign(fourth[1]!, q.id));
  const fifth = await start(d, [2, 3]);
  await start(d, [3]);
  const stale = fifth.map((run, i) => confirmation(run, [p, q][i].id, fourth[i]!));
  await change({ action: "confirm", items: stale }, 409);
  expect((await current(fifth[0]!)).profile).toBeNull();
});

it("returns 500 sorted profiles in one response with a fixed query count", async () => {
  const data = Array.from({ length: 500 }, (_, i) => ({
    workspaceId: id,
    userId: owner.userId,
    role: i % 2 ? "WORKER" : "REVIEWER",
    name: "P" + String(i).padStart(3, "0"),
    archivedAt: i < 100 ? null : new Date(),
  }));
  async function measure() {
    const queries = vi.spyOn(Client.prototype, "query");
    try {
      const started = performance.now();
      const { items } = await list("?archived=all");
      const elapsed = performance.now() - started;
      const statements = queries.mock.calls.map((args) => (args[0] as unknown as QueryConfig).text);
      expect(statements.filter((sql) => sql?.includes('"HerdrAgentProfile"'))).toHaveLength(1);
      return { items, elapsed, count: statements.length };
    } finally {
      queries.mockRestore();
    }
  }
  await db.herdrAgentProfile.create({ data: data[0]! });
  const single = await measure();
  expect(single.items).toHaveLength(1);
  await db.herdrAgentProfile.createMany({ data: data.slice(1).reverse() });
  const full = await measure();
  expect(full.count).toBe(single.count);
  expect(full.elapsed).toBeLessThan(5000);
  expect(full.items.map((row: { name: string }) => row.name)).toEqual(data.map((row) => row.name));
  expect((await list()).items).toHaveLength(100);
  expect((await list("?archived=true&role=WORKER")).items).toHaveLength(200);
  // Bypass the API limit only in the fixture to exercise the SQL limit.
  await db.herdrAgentProfile.create({ data: { ...data[499]!, name: "Z" } });
  expect((await list("?archived=all")).items).toEqual(full.items);
});

it("returns the current sorted profiles after insert, delete and rename and rejects paging", async () => {
  const p = await create("Ｂeta");
  const other = await create("gamma");
  expect((await list()).items.map((r: { id: string }) => r.id)).toEqual([p.id, other.id]);
  const added = await create("Alpha");
  expect((await list()).items.map((r: { id: string }) => r.id)).toEqual([added.id, p.id, other.id]);
  await result(call("deleteHerdrProfile", { revision: 1 }, added.id));
  await patch(p.id, { revision: 1, name: "Z" });
  expect((await list()).items.map((r: { id: string }) => r.id)).toEqual([other.id, p.id]);
  for (const query of [
    "?cursor=abc",
    "?cursor=",
    "?page=1",
    "?limit=1",
    "?role=WORKER&cursor=abc",
    "?archived=all&cursor=abc",
  ]) {
    const response = await call("listHerdrProfiles", undefined, undefined, query);
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("VALIDATION_ERROR");
  }
});

it("orders equal archived name keys by ID in one response", async () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({
    id: randomUUID(),
    workspaceId: id,
    userId: owner.userId,
    role: "WORKER",
    name: i % 2 ? "ＳＯＬ" : "sol",
    archivedAt: new Date(),
  }));
  await db.herdrAgentProfile.createMany({ data: rows });
  const { items } = await list("?archived=true");
  expect(items.map((r: { id: string }) => r.id)).toEqual(rows.map((r) => r.id).sort());
});

it("keeps unchanged history across edits and confines plain cursors to the requested profile", async () => {
  const d = await enrollDevice(id, owner);
  const p = await create(),
    q = await create("Other");
  const runs = await start(
    d,
    Array.from({ length: 22 }, (_, i) => i),
  );
  await start(d, [], { end: runs });
  for (const r of runs) await change(assign(r, p.id));
  const first = await history(p.id);
  const boundary = first.items[19];
  const plain = [boundary.firstAcceptedAt, boundary.deviceId, boundary.agentSessionId].join("|");
  expect(Buffer.from(first.nextCursor, "base64url").toString()).toBe(plain);
  expect(first.nextCursor).toBe(Buffer.from(plain).toString("base64url"));
  const tail = runs
    .map((r) => r.agentSessionId)
    .sort()
    .slice(0, 2)
    .reverse();
  const remaining = async () =>
    (await history(p.id, first.nextCursor)).items.map((r: Run) => r.agentSessionId);
  expect(await remaining()).toEqual(tail);
  const newest = (await start(d, [0]))[0]!;
  await change(assign(newest, p.id));
  expect(await remaining()).toEqual(tail);
  for (const i of [0, 19]) {
    const run = runs.find((r) => r.agentSessionId === first.items[i].agentSessionId)!;
    await change(assign({ ...run, assignmentRevision: 1 }, q.id));
  }
  expect(await remaining()).toEqual(tail);
  await change({ action: "remove", ...newest, assignmentRevision: 1 });
  expect(await remaining()).toEqual(tail);
  await patch(p.id, { revision: 1, name: "Renamed" });
  expect(await remaining()).toEqual(tail);
  expect(await history(q.id, first.nextCursor)).toEqual({ items: [], nextCursor: null });
  const outsider = await createSignedInUser(db, "cursor@example.com");
  const denied = await operationRequest(
    "listHerdrProfileSessions",
    {
      params: { id, profileId: p.id },
      cookie: outsider.cookie,
      query: "?cursor=" + first.nextCursor,
    },
    false,
  );
  expect(denied.status).toBe(404);
  const changed = Buffer.from(
    ["2099-01-01T00:00:00.000Z", randomUUID(), randomUUID()].join("|"),
  ).toString("base64url");
  const alternate = await history(q.id, changed);
  expect(alternate.items.map((r: Run) => r.agentSessionId)).toEqual([
    first.items[0].agentSessionId,
    boundary.agentSessionId,
  ]);
  expect(alternate.items.every((r: HerdrProfileSession) => r.profile?.id === q.id)).toBe(true);
  for (const cursor of [
    "invalid",
    first.nextCursor + "A",
    ...[
      ["-infinity", d.id, boundary.agentSessionId],
      ["0000-01-01T00:00:00.000Z", d.id, boundary.agentSessionId],
      ["2026-02-31T00:00:00.000Z", d.id, boundary.agentSessionId],
      [boundary.firstAcceptedAt, "bad", boundary.agentSessionId],
      [boundary.firstAcceptedAt, d.id, "bad"],
      [boundary.firstAcceptedAt, d.id],
    ].map((parts) => Buffer.from(parts.join("|")).toString("base64url")),
  ]) {
    expect(
      (await call("listHerdrProfileSessions", undefined, p.id, "?cursor=" + cursor)).status,
    ).toBe(400);
  }
  expect(
    (await call("listHerdrProfiles", undefined, undefined, "?cursor=" + first.nextCursor)).status,
  ).toBe(400);
});

it("continues through equal acceptance times with the device and session keys", async () => {
  const d = await enrollDevice(id, owner),
    other = await enrollDevice(id, owner);
  const p = await create();
  // The same IDs on both devices force the page boundary to use the device ID.
  const slots = Array.from({ length: 20 }, (_, i) => i);
  const ids = slots.map(() => randomUUID());
  const runs = [...(await start(d, slots, { ids })), ...(await start(other, slots, { ids }))];
  await start(d, [], { end: runs.slice(0, 20) });
  await start(other, [], { end: runs.slice(20) });
  await db.herdrAgentSession.updateMany({
    where: { workspaceId: id },
    data: { profileId: p.id, firstAcceptedAt: new Date(clock) },
  });
  const first = await history(p.id);
  const last = await history(p.id, first.nextCursor);
  expect(first.items).toHaveLength(20);
  expect(last.nextCursor).toBeNull();
  const key = (r: Run) => r.deviceId + r.agentSessionId;
  expect([...first.items, ...last.items].map(key)).toEqual(runs.map(key).sort().reverse());
  const raw = Buffer.from(first.nextCursor, "base64url").toString();
  expect(raw).toBe(
    [new Date(clock).toISOString(), first.items[19].deviceId, first.items[19].agentSessionId].join(
      "|",
    ),
  );
  // Change only the unused bits in the last base64url digit. The decoded key stays the same.
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const alias =
    first.nextCursor.slice(0, -1) + alphabet[alphabet.indexOf(first.nextCursor.at(-1)) + 1];
  expect(Buffer.from(alias, "base64url").toString()).toBe(raw);
  expect((await call("listHerdrProfileSessions", undefined, p.id, "?cursor=" + alias)).status).toBe(
    400,
  );
  expect(
    (await call("listHerdrProfileSessions", undefined, p.id, "?cursor=" + first.nextCursor + "="))
      .status,
  ).toBe(400);
});

it("orders ended sessions and isolates historical edits, archive and deletion", async () => {
  const d = await enrollDevice(id, owner);
  const p = await create(),
    q = await create("Two");
  const runs: Run[] = [];
  for (let i = 0; i < 21; i++) {
    const run = (await start(d, [0]))[0]!;
    runs.unshift(run);
    await change(assign(run, p.id));
  }
  expect((await history(p.id)).items.map((s: Run) => s.agentSessionId)).toEqual(
    runs.slice(0, 20).map((s) => s.agentSessionId),
  );
  expect((await history(p.id, (await history(p.id)).nextCursor)).items).toMatchObject([
    { agentSessionId: runs[20]!.agentSessionId },
  ]);
  await change(assign({ ...runs[1]!, assignmentRevision: 1 }, q.id));
  await patch(p.id, { archived: true, revision: 1 });
  const archived = (await history(p.id)).items;
  expect(archived).toHaveLength(20);
  expect(archived[0]).toMatchObject({ releasedAt: expect.any(String), ended: false });
  expect(archived.slice(1)).toEqual(
    Array(19).fill(
      expect.objectContaining({ ended: true, releasedAt: null, assignmentRevision: 1 }),
    ),
  );
  expect((await history(q.id)).items).toMatchObject([
    { ended: true, agentSessionId: runs[1]!.agentSessionId },
  ]);
  expect((await result(call("deleteHerdrProfile", { revision: 2 }, p.id), 409)).code).toBe(
    "profile_has_sessions",
  );
  await change({ action: "remove", ...runs[1]!, assignmentRevision: 2 });
  await result(call("deleteHerdrProfile", { revision: 1 }, q.id));
  await db.workspace.delete({ where: { id } });
  await db.user.delete({ where: { id: owner.userId } });
  expect(await db.herdrAgentSession.count()).toBe(0);
  expect(await db.herdrAgentProfile.count()).toBe(0);
});

it("serializes assignment against exit, archive and device deletion", async () => {
  const d = await enrollDevice(id, owner);
  const [a, b, c] = await start(d, [0, 1, 2]);
  const p = await create(),
    q = await create("Two");
  await Promise.all([change(assign(a!, p.id)), start(d, [], { end: [a!] })]);
  expect((await history(p.id)).items).toMatchObject([{ ended: true }]);
  const [response] = await Promise.all([
    call("changeHerdrAssignments", assign(b!, q.id)),
    patch(q.id, { revision: 1, archived: true }),
  ]);
  expect([200, 409]).toContain(response.status);
  expect(await current(b!)).toMatchObject(
    response.ok
      ? { profile: { id: q.id }, releasedAt: expect.any(String) }
      : { profile: null, releasedAt: null },
  );
  const [deleted] = await Promise.all([
    call("changeHerdrAssignments", assign(c!, p.id)),
    db.herdrDevice.delete({ where: { id: d.id } }),
  ]);
  expect([200, 404]).toContain(deleted.status);
  expect((await history(p.id)).items).toEqual([]);
});

it("prevents a foreign profile or Team owner at both boundaries", async () => {
  const other = await createSignedInUser(db, "other-profile@example.com");
  const foreign = (await db.workspace.findFirstOrThrow({ where: { ownerId: other.userId } })).id;
  const team = await createTeamWorkspace(db, owner.userId);
  const data = { name: "Sol", role: "WORKER" };
  await expect(
    db.herdrAgentProfile.create({ data: { ...data, workspaceId: team, userId: owner.userId } }),
  ).rejects.toThrow();
  const p = await db.herdrAgentProfile.create({
    data: { ...data, workspaceId: foreign, userId: other.userId },
  });
  const run = (await start(await enrollDevice(id, owner), [1]))[0]!;
  expect((await call("changeHerdrAssignments", assign(run, p.id))).status).toBe(404);
  await expect(
    db.herdrAgentSession.updateMany({ where: identity(run), data: { profileId: p.id } }),
  ).rejects.toThrow();
  expect((await current(run)).profile).toBeNull();
  const local = await create();
  await expect(
    db.herdrAgentProfile.create({
      data: { ...data, workspaceId: id, userId: owner.userId, name: "SOL" },
    }),
  ).rejects.toMatchObject({ code: "P2002" });
  await change(assign(run, local.id));
  await db.workspace.delete({ where: { id } });
  expect(await db.herdrAgentProfile.count({ where: { workspaceId: id } })).toBe(0);
  expect(await db.herdrAgentSession.count()).toBe(0);
});

// Generate one sequence so that each case can run on its own with the original draws.
function randomHistories() {
  let seed = 637;
  const draw = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  return Array.from({ length: 300 }, (_, trial) => ({
    trial,
    steps: Array.from({ length: 9 }, (_, step) => ({
      slot: draw(2),
      op: step === 0 ? 0 : draw(6),
    })),
  }));
}

const histories = randomHistories();
it.each([0, 100, 200])(
  "matches 100 independent random histories from trial %i (seed 637)",
  checkHistories,
  90000,
);

// A small reference with two slots and one profile. The reference derives
// each expectation from the generated operation, never from a query result.
async function checkHistories(first: number) {
  const principal = {
    userId: owner.userId,
    authMethod: "session" as const,
    sessionId: randomUUID(),
  };
  const scope = { workspaceId: id, userId: owner.userId };
  const counts = new Set<string>();
  for (const { trial, steps } of histories.slice(first, first + 100)) {
    const d = await db.herdrDevice.create({
      data: { ...scope, credentialDigest: Buffer.alloc(32) },
    });
    const profile = await createProfile(principal, id, { name: "Model", role: "WORKER" });
    let archived = false,
      revision = 1;
    type Model = Run & {
      assigned: boolean;
      released: boolean;
      dismissed: boolean;
      ended: boolean;
      previous?: Model;
    };
    const slots: Model[][] = [[], []];
    const live = () => slots.flat().find((r) => r.assigned && !r.ended && !r.released);
    function suggested(r: Model) {
      return (
        !r.ended && !r.dismissed && !r.assigned && !archived && !!r.previous?.assigned && !live()
      );
    }
    let time = Date.now() - 10000;
    async function baseline(slot: number, exit = false) {
      const history = slots[slot]!;
      const previous = history.at(-1);
      counts.add(exit ? "end" : previous && !previous.ended ? "replace" : "start");
      const base = herdrBaseline(exit ? [] : [randomUUID()], new Date(++time).toISOString());
      if (previous) previous.ended = true;
      if (!exit) {
        const observation = base.observations[0]!;
        observation.slotId = String(slot).repeat(64);
        history.push({
          deviceId: d.id,
          firstStreamId: base.streamId,
          agentSessionId: observation.agentSessionId,
          assignmentRevision: 0,
          assigned: false,
          released: false,
          dismissed: false,
          ended: false,
          previous,
        });
      }
      // Use the real intake triggers without consuming the shared HTTP quota.
      const saved = await db.$executeRaw`
 INSERT INTO "HerdrSubmission" ("workspaceId","deviceId","submissionId","streamId",sequence,kind,"sentAt",digest,observations,"gapBeforeBaseline","durableSessions","endedSessionIds")
 VALUES (${id}::uuid,${d.id}::uuid,${base.submissionId}::uuid,${base.streamId}::uuid,0,'baseline',${new Date(time)},decode(repeat('00',32),'hex'),${JSON.stringify(base.observations)}::jsonb,false,true,${exit ? [previous!.agentSessionId] : []}::uuid[])`;
      expect(saved).toBe(1);
    }
    await baseline(0);
    await baseline(1);
    for (const [step, { slot, op }] of steps.entries()) {
      const r = slots[slot]!.at(-1)!;
      const key = {
        ...identity(r),
        firstStreamId: r.firstStreamId,
        assignmentRevision: r.assignmentRevision,
      };
      if (op === 4) {
        counts.add(archived ? "restore" : "archive");
        archived = !archived;
        await updateProfile(principal, id, profile.id, { revision: revision++, archived });
        const active = live();
        if (active) {
          active.released = true;
          counts.add("release");
          active.assignmentRevision++;
        }
      } else if (r.ended || op === 1 || op === 2) {
        await baseline(slot, !r.ended && op === 2);
      } else if (op === 3 && suggested(r)) {
        counts.add("dismiss");
        await changeAssignments(principal, id, { action: "dismiss", ...key });
        r.dismissed = true;
        r.assignmentRevision++;
      } else if (op === 5 || archived) {
        counts.add("remove");
        await changeAssignments(principal, id, { action: "remove", ...key });
        r.assigned = false;
        r.released = false;
        r.assignmentRevision++;
      } else {
        const source = live();
        const move = source && source !== r;
        counts.add(move ? "move" : "assign");
        await changeAssignments(principal, id, {
          action: "assign",
          ...key,
          profileId: profile.id,
          replaceHistory: r.released ? true : undefined,
          moveFrom: move ? identity(source) : undefined,
        });
        if (move) {
          source.released = true;
          counts.add("release");
          source.assignmentRevision++;
        }
        if (r.released) counts.add("relabel");
        r.assigned = true;
        r.released = false;
        r.assignmentRevision++;
      }
      const where = "trial " + trial + ", step " + step;
      const active = (await openProfileSessions(db, scope, [d.id])).get(d.id) ?? [];
      const expected = slots.flat().filter((s) => !s.ended);
      expect(active.length, where).toBe(expected.length);
      for (const run of expected) {
        const row = active.find((item) => item.agentSessionId === run.agentSessionId);
        expect(
          [
            row?.assignmentRevision,
            !!row?.releasedAt,
            row?.profile?.id ?? null,
            row?.suggestion?.profile.id ?? null,
          ],
          where,
        ).toEqual([
          run.assignmentRevision,
          run.released,
          run.assigned ? profile.id : null,
          suggested(run) ? profile.id : null,
        ]);
      }
    }
    const saved = await db.herdrAgentSession.findMany({ where: { deviceId: d.id } });
    expect(saved.length).toBe(slots.flat().length);
    for (const run of slots.flat())
      expect(saved.find((row) => row.agentSessionId === run.agentSessionId)).toMatchObject({
        ended: run.ended,
        profileId: run.assigned ? profile.id : null,
        releasedAt: run.released ? expect.any(Date) : null,
        assignmentRevision: run.assignmentRevision,
        suggestionDismissed: run.dismissed,
      });
    await db.herdrDevice.delete({ where: { id: d.id } });
    await db.herdrAgentProfile.deleteMany({ where: { workspaceId: id, id: profile.id } });
  }
  expect([...counts].sort()).toEqual([
    "archive",
    "assign",
    "dismiss",
    "end",
    "move",
    "relabel",
    "release",
    "remove",
    "replace",
    "restore",
    "start",
  ]);
}

it("shows the current link on the device and in profile history without transferring it to a successor", async () => {
  const device = await enrollDevice(id, owner);
  const p = await create();
  const project = await db.project.create({
    data: { workspaceId: id, creationKey: randomUUID(), name: "Visible project" },
  });
  const run = (await start(device, [1]))[0]!;
  await change(assign(run, p.id));
  const target = { type: "project", projectId: project.id };
  const saved = await result(
    call("createHerdrAssociation", {
      agent: { ...identity(run), streamId: run.firstStreamId },
      target,
    }),
    201,
  );
  expect((await current(run)).links).toMatchObject([{ projectColor: null, projectIcon: null }]);
  expect((await history(p.id)).items[0]?.links).toMatchObject([
    { projectColor: null, projectIcon: null },
  ]);
  await db.project.update({ where: { id: project.id }, data: { color: "mint", icon: "orbit" } });
  const links = [
    {
      id: saved.id,
      origin: "manual",
      target,
      label: project.name,
      projectColor: "mint",
      projectIcon: "orbit",
      archived: false,
    },
  ];
  expect((await current(run)).links).toEqual(links);
  const next = (await start(device, [1]))[0]!;
  expect(await current(next)).not.toHaveProperty("links");
  expect((await history(p.id)).items).toMatchObject([{ ended: true, links }]);
  await db.project.delete({ where: { id: project.id } });
  expect((await history(p.id)).items[0]).not.toHaveProperty("links");
});
