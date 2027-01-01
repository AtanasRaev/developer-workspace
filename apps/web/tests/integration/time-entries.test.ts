import { randomUUID } from "node:crypto";
import { ErrorResponse, TimeEntryItem } from "@devws/contracts";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PATCH as patchProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import {
  GET as getTimeEntry,
  PATCH as patchTimeEntry,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import {
  GET as listTimeEntries,
  POST as createTimeEntry,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { GET as getTimeSummary } from "@/app/api/v1/workspaces/[id]/time-summary/route";
import { encodeCursor } from "@/lib/api/cursor";
import { getDb, poolConfig } from "@/lib/db";
import { assertConnectedToTestDatabase } from "../../prisma/db-target-guard";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const writeHeaders = { origin: BASE_URL, "content-type": "application/json" };

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

async function personalOwner(email = "owner@example.com") {
  const { userId, cookie } = await createSignedInUser(db, email);
  const { id: workspaceId } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  return { userId, cookie, workspaceId };
}

type Owner = Awaited<ReturnType<typeof personalOwner>>;
type Handler = Parameters<typeof apiRequest>[0];
type Interval = { startsAt: string; endsAt: string };

const overnight = { startsAt: "2025-01-01T23:59:30Z", endsAt: "2025-01-02T00:01:00Z" };
const adjacent = { startsAt: overnight.endsAt, endsAt: "2025-01-02T01:00:00Z" };
const separate = { startsAt: "2025-01-03T10:00:00Z", endsAt: "2025-01-03T10:10:00Z" };
const overlapping = { startsAt: "2025-01-02T00:00:00Z", endsAt: "2025-01-02T00:00:01Z" };

function entryRequest(
  handler: Handler,
  owner: { workspaceId: string; cookie?: string },
  projectId: string,
  options: Parameters<typeof apiRequest>[2] & { entryId?: string; query?: string } = {},
) {
  const { entryId, query = "", method, body, headers = writeHeaders } = options;
  return apiRequest(
    handler,
    `/workspaces/${owner.workspaceId}/projects/${projectId}/time-entries${entryId ? `/${entryId}` : ""}${query}`,
    {
      method,
      cookie: owner.cookie,
      params: { id: owner.workspaceId, projectId, ...(entryId ? { entryId } : {}) },
      headers,
      body,
    },
  );
}

function create(
  owner: Owner,
  projectId: string,
  interval: Interval,
  creationKey: string = randomUUID(),
) {
  return entryRequest(createTimeEntry, owner, projectId, {
    method: "POST",
    body: JSON.stringify({ ...interval, creationKey }),
  });
}

function update(
  owner: Owner,
  projectId: string,
  entryId: string,
  revision: number,
  interval: Interval,
) {
  return entryRequest(patchTimeEntry, owner, projectId, {
    method: "PATCH",
    entryId,
    body: JSON.stringify({ revision, ...interval }),
  });
}

function makeProject(owner: Owner) {
  return db.project.create({
    data: { workspaceId: owner.workspaceId, creationKey: randomUUID(), name: "Synthetic project" },
  });
}

function archive(owner: Owner, project: { id: string; revision: number }) {
  return apiRequest(patchProject, `/workspaces/${owner.workspaceId}/projects/${project.id}`, {
    method: "PATCH",
    cookie: owner.cookie,
    params: { id: owner.workspaceId, projectId: project.id },
    headers: writeHeaders,
    body: JSON.stringify({ revision: project.revision, archive: true }),
  });
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe(code);
  expect(error.requestId).toBe(response.headers.get("x-request-id"));
  return error.details;
}

async function expectEntry(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  const { data } = await response.json();
  expect(data).not.toHaveProperty("creationKey");
  if (status === 201) expect(data).not.toHaveProperty("sessionId");
  else expect(data).toHaveProperty("sessionId", null);
  return TimeEntryItem.parse(data);
}

async function expectOverlap(response: Response) {
  expect(await expectError(response, 409, "CONFLICT")).toEqual([{ path: [], code: "overlap" }]);
}

describe("manual time entries", () => {
  it("calculates elapsed seconds across midnight and allows adjacent intervals across projects", async () => {
    const owner = await personalOwner();
    const [first, second] = await Promise.all([makeProject(owner), makeProject(owner)]);
    const entry = await expectEntry(await create(owner, first.id, overnight), 201);
    expect(entry).toMatchObject({ ...overnight, durationSeconds: 90, revision: 0 });
    const touching = await expectEntry(await create(owner, second.id, adjacent), 201);
    expect(touching).toMatchObject({ ...adjacent, durationSeconds: 3540 });
    await expectOverlap(await create(owner, second.id, overlapping));
    expect(await db.timeEntry.count()).toBe(2);

    const otherOwner = await personalOwner("another@example.com");
    const otherProject = await makeProject(otherOwner);
    expect(
      await expectEntry(await create(otherOwner, otherProject.id, overlapping), 201),
    ).toMatchObject({
      durationSeconds: 1,
    });
  });

  it("uses the database clock to reject future time and accepts a completed interval near now", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const [clock] = await db.$queryRaw<{ now: Date }[]>`
      SELECT date_trunc('second', clock_timestamp()) AS "now"
    `;
    const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
    const now = clock!.now.getTime();
    const future = { startsAt: iso(now), endsAt: iso(now + 60_000) };
    expect(
      await expectError(await create(owner, project.id, future), 400, "VALIDATION_ERROR"),
    ).toEqual([{ path: ["endsAt"], code: "future_timestamp" }]);
    const valid = await expectEntry(
      await create(owner, project.id, { startsAt: iso(now - 1000), endsAt: iso(now) }),
      201,
    );
    expect(valid.durationSeconds).toBe(1);
    expect(await db.timeEntry.count()).toBe(1);
  });

  it("keeps a creation key on retry, validates revisions, and leaves failed corrections unchanged", async () => {
    const owner = await personalOwner();
    const [first, second] = await Promise.all([makeProject(owner), makeProject(owner)]);
    const creationKey = randomUUID();
    const entry = await expectEntry(await create(owner, first.id, overnight, creationKey), 201);
    expect(
      await expectError(await create(owner, first.id, overnight, creationKey), 409, "CONFLICT"),
    ).toBeUndefined();
    await expectEntry(await create(owner, second.id, adjacent, creationKey), 201);
    expect(await expectEntry(await update(owner, first.id, entry.id, 0, overnight), 200)).toEqual(
      entry,
    );

    await expectOverlap(await update(owner, first.id, entry.id, 0, adjacent));
    expect(
      await expectEntry(
        await entryRequest(getTimeEntry, owner, first.id, { entryId: entry.id }),
        200,
      ),
    ).toEqual({ ...entry, invoice: null });

    const correction = await expectEntry(await update(owner, first.id, entry.id, 0, separate), 200);
    expect(correction).toMatchObject({ ...separate, revision: 1, durationSeconds: 600 });
    await expectError(await update(owner, first.id, entry.id, 0, overnight), 409, "CONFLICT");
    expect(
      await expectEntry(
        await entryRequest(getTimeEntry, owner, first.id, { entryId: entry.id }),
        200,
      ),
    ).toEqual({ ...correction, invoice: null });
    expect(await db.timeEntry.count()).toBe(2);
    expect(await db.project.findUniqueOrThrow({ where: { id: first.id } })).toEqual(first);
  });

  it("rejects a session link on manual creation and correction", async () => {
    const owner = await personalOwner();
    const { id } = await makeProject(owner);
    const forged = { ...overnight, completedSessionId: randomUUID() };
    await expectError(await create(owner, id, forged), 400, "VALIDATION_ERROR");
    const entry = await expectEntry(await create(owner, id, overnight), 201);
    await expectError(await update(owner, id, entry.id, 0, forged), 400, "VALIDATION_ERROR");
    expect(await db.timeEntry.findUniqueOrThrow({ where: { id: entry.id } })).toMatchObject({
      completedSessionId: null,
      revision: 0,
    });
  });

  it("lists by start time and scopes all project, entry, and cursor IDs", async () => {
    const owner = await personalOwner();
    const another = await personalOwner("another@example.com");
    const [project, sibling, foreign] = await Promise.all([
      makeProject(owner),
      makeProject(owner),
      makeProject(another),
    ]);
    const newer = await expectEntry(await create(owner, project.id, adjacent), 201);
    const older = await expectEntry(await create(owner, project.id, overnight), 201);
    const page = await entryRequest(listTimeEntries, owner, project.id, { query: "?limit=1" });
    expect(page.status).toBe(200);
    expect((await page.clone().json()).data[0]).not.toHaveProperty("sessionId");
    const cursor = encodeCursor(newer.id);
    expect(await page.json()).toEqual({
      data: [{ ...newer, invoice: null }],
      pagination: { nextCursor: cursor },
    });
    const next = await entryRequest(listTimeEntries, owner, project.id, {
      query: `?cursor=${cursor}`,
    });
    expect(await next.json()).toEqual({
      data: [{ ...older, invoice: null }],
      pagination: { nextCursor: null },
    });

    for (const [member, otherProject] of [
      [owner, sibling],
      [another, foreign],
    ] as const) {
      expect(
        await expectError(
          await entryRequest(listTimeEntries, member, otherProject.id, {
            query: `?cursor=${cursor}`,
          }),
          400,
          "VALIDATION_ERROR",
        ),
      ).toEqual([{ path: ["cursor"], code: "invalid_cursor" }]);
      await expectError(
        await entryRequest(getTimeEntry, member, otherProject.id, { entryId: newer.id }),
        404,
        "NOT_FOUND",
      );
      await expectError(
        await update(member, otherProject.id, newer.id, 0, separate),
        404,
        "NOT_FOUND",
      );
    }
    await expectError(await create(owner, foreign.id, separate), 404, "NOT_FOUND");
    const masquerade = { ...another, workspaceId: owner.workspaceId };
    await expectError(
      await entryRequest(listTimeEntries, masquerade, project.id),
      404,
      "WORKSPACE_NOT_FOUND",
    );

    await db.workspaceMember.create({
      data: { workspaceId: owner.workspaceId, userId: another.userId, role: "VIEWER" },
    });
    await expectError(await create(masquerade, project.id, separate), 403, "FORBIDDEN");
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: owner.workspaceId, userId: another.userId } },
      data: { role: "OWNER" },
    });
    await expectError(await create(masquerade, project.id, separate), 404, "WORKSPACE_NOT_FOUND");

    expect(await db.timeEntry.count()).toBe(2);
  });

  it("restricts Team time entries and earnings to the current Team Owner", async () => {
    const personal = await personalOwner();
    const guest = await personalOwner("member@example.com");
    const workspaceId = await createTeamWorkspace(db, personal.userId, [
      { userId: guest.userId, role: "MEMBER" },
    ]);
    const owner = { ...personal, workspaceId };
    const member = { ...guest, workspaceId };
    const project = await makeProject(owner);
    const personalProject = await makeProject(personal);
    const otherTeam = { ...personal, workspaceId: await createTeamWorkspace(db, personal.userId) };
    const otherProject = await makeProject(otherTeam);
    const entry = await expectEntry(
      await entryRequest(createTimeEntry, owner, project.id, {
        method: "POST",
        body: JSON.stringify({ ...overnight, creationKey: randomUUID(), billable: true }),
      }),
      201,
    );
    expect(entry.billable).toBe(true);
    expect(
      await expectEntry(
        await entryRequest(getTimeEntry, owner, project.id, { entryId: entry.id }),
        200,
      ),
    ).toEqual({ ...entry, invoice: null });
    expect((await entryRequest(listTimeEntries, owner, project.id)).status).toBe(200);
    expect(
      (await expectEntry(await update(owner, project.id, entry.id, entry.revision, separate), 200))
        .revision,
    ).toBe(1);

    await expectError(await entryRequest(listTimeEntries, member, project.id), 403, "FORBIDDEN");
    await expectError(
      await entryRequest(getTimeEntry, member, project.id, { entryId: entry.id }),
      403,
      "FORBIDDEN",
    );
    await expectError(await create(member, project.id, adjacent), 403, "FORBIDDEN");
    await expectError(await update(member, project.id, entry.id, 1, adjacent), 403, "FORBIDDEN");
    await expectError(
      await entryRequest(getTimeEntry, otherTeam, otherProject.id, { entryId: entry.id }),
      404,
      "NOT_FOUND",
    );
    await expectError(
      await entryRequest(
        listTimeEntries,
        { ...guest, workspaceId: personal.workspaceId },
        personalProject.id,
      ),
      404,
      "WORKSPACE_NOT_FOUND",
    );

    const summary = (caller: Owner) =>
      apiRequest(getTimeSummary, `/workspaces/${caller.workspaceId}/time-summary?date=2025-01-03`, {
        cookie: caller.cookie,
        params: { id: caller.workspaceId },
      });
    const report = await summary(owner);
    expect(report.status).toBe(200);
    expect(JSON.stringify(await report.json())).toContain(project.id);
    await expectError(await summary(member), 403, "FORBIDDEN");
    await expectError(
      await summary({ ...guest, workspaceId: personal.workspaceId }),
      404,
      "WORKSPACE_NOT_FOUND",
    );

    const archived = await apiRequest(
      patchProject,
      `/workspaces/${workspaceId}/projects/${project.id}`,
      {
        method: "PATCH",
        cookie: owner.cookie,
        headers: writeHeaders,
        params: { id: workspaceId, projectId: project.id },
        body: JSON.stringify({ revision: 0, archive: true }),
      },
    );
    expect(archived.status).toBe(200);
    expect((await entryRequest(listTimeEntries, owner, project.id)).status).toBe(200);
    await expectError(await update(owner, project.id, entry.id, 1, adjacent), 409, "CONFLICT");
    await expectError(await entryRequest(listTimeEntries, member, project.id), 403, "FORBIDDEN");
  });

  it("checks the session first and refuses invalid Origin, UTF-8, and interval fields", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const payload = { creationKey: randomUUID(), ...overnight };
    await expectError(
      await entryRequest(createTimeEntry, { workspaceId: "bad" }, "bad", {
        method: "POST",
        body: "{",
      }),
      401,
      "UNAUTHENTICATED",
    );
    for (const origin of [undefined, "https://foreign.example.com"]) {
      await expectError(
        await entryRequest(createTimeEntry, owner, project.id, {
          method: "POST",
          headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
          body: JSON.stringify(payload),
        }),
        403,
        "FORBIDDEN",
      );
    }
    for (const body of [
      "{",
      new Uint8Array([0xff]),
      JSON.stringify({ ...payload, endsAt: overnight.startsAt }),
      JSON.stringify({ ...payload, startsAt: "2025-01-02T10:00:00Z" }),
      JSON.stringify({ ...payload, startsAt: "2025-01-01T23:59:30.000Z" }),
      JSON.stringify({ ...payload, startsAt: "2025-01-01T23:59:30+00:00" }),
      JSON.stringify({ ...payload, durationSeconds: 90 }),
    ]) {
      await expectError(
        await entryRequest(createTimeEntry, owner, project.id, { method: "POST", body }),
        400,
        "VALIDATION_ERROR",
      );
    }
    await expectError(
      await entryRequest(createTimeEntry, owner, project.id, {
        method: "POST",
        body: JSON.stringify(payload).padStart(4097),
      }),
      413,
      "PAYLOAD_TOO_LARGE",
    );
    expect(await db.timeEntry.count()).toBe(0);
  });

  it("keeps archived entries readable and checks them for overlaps in active projects", async () => {
    const owner = await personalOwner();
    const [project, active] = await Promise.all([makeProject(owner), makeProject(owner)]);
    const entry = await expectEntry(await create(owner, project.id, overnight), 201);
    expect((await archive(owner, project)).status).toBe(200);
    const page = await entryRequest(listTimeEntries, owner, project.id);
    expect(await page.json()).toEqual({
      data: [{ ...entry, invoice: null }],
      pagination: { nextCursor: null },
    });
    expect(await expectError(await create(owner, project.id, separate), 409, "CONFLICT")).toEqual([
      { path: [], code: "project_archived" },
    ]);
    await expectError(await update(owner, project.id, entry.id, 0, separate), 409, "CONFLICT");
    await expectOverlap(await create(owner, active.id, overlapping));
    await expectEntry(await create(owner, active.id, adjacent), 201);
    expect(await db.timeEntry.count()).toBe(2);
  });

  it("enforces the project and workspace pairing in the database", async () => {
    const owner = await personalOwner();
    const another = await personalOwner("another@example.com");
    const project = await makeProject(owner);
    await expect(
      db.timeEntry.create({
        data: {
          workspaceId: another.workspaceId,
          projectId: project.id,
          creationKey: randomUUID(),
          startsAt: new Date(overnight.startsAt),
          endsAt: new Date(overnight.endsAt),
        },
      }),
    ).rejects.toMatchObject({ code: "P2003" });
    expect(await db.timeEntry.count()).toBe(0);
  });
});

async function lockTransaction() {
  const connection = new Client(poolConfig(process.env.TEST_DATABASE_URL!));
  await connection.connect();
  try {
    const { rows } = await connection.query<{ database: string; pid: number }>(
      "SELECT current_database() AS database, pg_backend_pid() AS pid",
    );
    assertConnectedToTestDatabase(rows[0]!.database);
    await connection.query("BEGIN");
    return { connection, pid: rows[0]!.pid };
  } catch (error) {
    await connection.end();
    throw error;
  }
}

/** Wait for an observed lock on a separate test connection. */
async function blockedBy(blocker: number): Promise<number> {
  const blocked = async () => {
    const [row] = await db.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity WHERE ${blocker}::integer = ANY(pg_blocking_pids(pid))
    `;
    return row?.pid;
  };
  let pid: number | undefined;
  await expect
    .poll(
      async () => {
        pid = await blocked();
        return pid;
      },
      { interval: 25, timeout: 2_500 },
    )
    .toEqual(expect.any(Number));
  return pid!;
}

describe("time entry write ordering", () => {
  it(
    "serializes concurrent creates across projects and rejects the second interval",
    { timeout: 20_000 },
    async () => {
      const owner = await personalOwner();
      const [first, second] = await Promise.all([makeProject(owner), makeProject(owner)]);
      const { connection, pid } = await lockTransaction();
      let writing: Promise<Response> | undefined;
      let competing: Promise<Response> | undefined;
      try {
        await connection.query('SELECT id FROM "Project" WHERE id = $1 FOR NO KEY UPDATE', [
          first.id,
        ]);
        writing = create(owner, first.id, overnight);
        const writer = await blockedBy(pid);
        competing = create(owner, second.id, overlapping);
        await blockedBy(writer);
        await connection.query("COMMIT");
        await expectEntry(await writing, 201);
        await expectOverlap(await competing);
        expect(await db.timeEntry.count()).toBe(1);
      } finally {
        await connection.end();
        await Promise.allSettled([writing, competing]);
      }
    },
  );

  it(
    "keeps the original when a concurrent correction in another project overlaps",
    { timeout: 20_000 },
    async () => {
      const owner = await personalOwner();
      const [first, second] = await Promise.all([makeProject(owner), makeProject(owner)]);
      const one = await expectEntry(await create(owner, first.id, overnight), 201);
      const two = await expectEntry(await create(owner, second.id, adjacent), 201);
      const { connection, pid } = await lockTransaction();
      let writing: Promise<Response> | undefined;
      let competing: Promise<Response> | undefined;
      try {
        await connection.query('SELECT id FROM "TimeEntry" WHERE id = $1 FOR UPDATE', [one.id]);
        writing = update(owner, first.id, one.id, one.revision, separate);
        const writer = await blockedBy(pid);
        competing = update(owner, second.id, two.id, two.revision, separate);
        await blockedBy(writer);
        await connection.query("COMMIT");
        expect(await expectEntry(await writing, 200)).toMatchObject({ ...separate, revision: 1 });
        await expectOverlap(await competing);
        expect(
          await expectEntry(
            await entryRequest(getTimeEntry, owner, second.id, { entryId: two.id }),
            200,
          ),
        ).toEqual({ ...two, invoice: null });
      } finally {
        await connection.end();
        await Promise.allSettled([writing, competing]);
      }
    },
  );

  it("rejects a write if the archive commits first", { timeout: 20_000 }, async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const { connection, pid } = await lockTransaction();
    let writing: Promise<Response> | undefined;
    try {
      await connection.query(
        'UPDATE "Project" SET "archivedAt" = now(), "revision" = "revision" + 1 WHERE id = $1',
        [project.id],
      );
      writing = create(owner, project.id, overnight);
      await blockedBy(pid);
      await connection.query("COMMIT");
      await expectError(await writing, 409, "CONFLICT");
      expect(await db.timeEntry.count()).toBe(0);
    } finally {
      await connection.end();
      await writing;
    }
  });

  it("retains a correction if the entry write commits first", { timeout: 20_000 }, async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    const entry = await expectEntry(await create(owner, project.id, overnight), 201);
    const { connection, pid } = await lockTransaction();
    let writing: Promise<Response> | undefined;
    let archiving: Promise<Response> | undefined;
    try {
      await connection.query('SELECT id FROM "TimeEntry" WHERE id = $1 FOR UPDATE', [entry.id]);
      writing = update(owner, project.id, entry.id, 0, separate);
      const writer = await blockedBy(pid);
      archiving = archive(owner, project);
      await blockedBy(writer);
      await connection.query("COMMIT");
      const corrected = await expectEntry(await writing, 200);
      expect(corrected).toMatchObject({ ...separate, revision: 1 });
      expect((await archiving).status).toBe(200);
      expect(
        await expectEntry(
          await entryRequest(getTimeEntry, owner, project.id, { entryId: entry.id }),
          200,
        ),
      ).toEqual({ ...corrected, invoice: null });
      await expectError(await update(owner, project.id, entry.id, 1, overnight), 409, "CONFLICT");
    } finally {
      await connection.end();
      await Promise.allSettled([writing, archiving]);
    }
  });
});
