import { randomUUID } from "node:crypto";
import { ErrorResponse } from "@devws/contracts";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as repoItem from "@/app/api/v1/workspaces/[id]/projects/[projectId]/repository-links/[linkId]/route";
import * as repoCollection from "@/app/api/v1/workspaces/[id]/projects/[projectId]/repository-links/route";
import { PATCH as patchProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import * as pullItem from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/pull-request-links/[linkId]/route";
import * as pullCollection from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/pull-request-links/route";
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
  const { id } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  return { userId, cookie, id };
}

async function makeProject(workspaceId: string) {
  return db.project.create({
    data: { workspaceId, name: "Synthetic project", creationKey: randomUUID() },
  });
}

async function makeTask(workspaceId: string, projectId: string) {
  return db.task.create({
    data: {
      workspaceId,
      projectId,
      title: "Synthetic task",
      type: "FEATURE",
      creationKey: randomUUID(),
    },
  });
}

type Handler = Parameters<typeof apiRequest>[0];
type Parent = { id: string; projectId: string; taskId?: string; cookie?: string };
type Link = { id: string; url: string; label: string | null; revision: number };

const kinds = [
  {
    name: "repository",
    collection: repoCollection,
    item: repoItem,
    segment: "repository-links",
    url: (number: number) => `https://github.com/devws/repo-${number}`,
  },
  {
    name: "pull request",
    collection: pullCollection,
    item: pullItem,
    segment: "pull-request-links",
    url: (number: number) => `https://github.com/devws/repo/pull/${number}`,
  },
];

type Kind = (typeof kinds)[number];

async function makeParent(kind: Kind, owner: { id: string; cookie: string }): Promise<Parent> {
  const project = await makeProject(owner.id);
  if (kind.name === "repository") return { ...owner, projectId: project.id };
  const task = await makeTask(owner.id, project.id);
  return { ...owner, projectId: project.id, taskId: task.id };
}

function request(
  kind: Kind,
  parent: Parent,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  payload?: Record<string, unknown> | string,
  linkId?: string,
  headers = writeHeaders as Record<string, string>,
) {
  const { cookie, ...scope } = parent;
  const { id, projectId, taskId } = scope;
  const path = `/workspaces/${id}/projects/${projectId}${taskId ? `/tasks/${taskId}` : ""}/${kind.segment}`;
  const handler: Handler =
    method === "GET" || method === "POST" ? kind.collection[method] : kind.item[method];
  return apiRequest(handler, linkId ? `${path}/${linkId}` : path, {
    method,
    cookie,
    headers,
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
    params: { id, projectId, ...(taskId ? { taskId } : {}), ...(linkId ? { linkId } : {}) },
  });
}

function create(kind: Kind, parent: Parent, number = 1, extra: Record<string, unknown> = {}) {
  return request(kind, parent, "POST", {
    url: kind.url(number),
    creationKey: randomUUID(),
    ...extra,
  });
}

async function read<T>(response: Response, status: number): Promise<T> {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()).data;
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe(code);
  expect(error.requestId).toBe(response.headers.get("x-request-id"));
  return error.details;
}

function archive(parent: Parent) {
  const { id, projectId, cookie } = parent;
  return apiRequest(patchProject, `/workspaces/${id}/projects/${projectId}`, {
    method: "PATCH",
    cookie,
    headers: writeHeaders,
    body: JSON.stringify({ revision: 0, archive: true }),
    params: { id, projectId },
  });
}

describe.each(kinds)("manual $name links", (kind) => {
  it("refuses a managed owner on create and edit without changing the list", async () => {
    const parent = await makeParent(kind, await personalOwner());
    const saved = await read<Link>(await create(kind, parent), 201);
    const url = kind.url(2).replace("devws", "dev_ws");
    for (const response of [
      await create(kind, parent, 2, { url }),
      await request(kind, parent, "PATCH", { revision: 0, url }, saved.id),
    ]) {
      expect(await expectError(response, 409, "CONFLICT")).toEqual([
        { path: [], code: "github_owner_unsupported" },
      ]);
    }
    expect(await read(await request(kind, parent, "GET"), 200)).toEqual([saved]);
  });

  it("uses canonical addresses, keeps list order after editing, and rejects duplicate or stale writes", async () => {
    const owner = await personalOwner();
    const parent = await makeParent(kind, owner);
    const raw = "  " + kind.url(1).replace("devws/repo", "DevWS/Repo") + "/  ";
    const first = await read<Link>(
      await create(kind, parent, 1, { url: raw, label: " Source " }),
      201,
    );
    expect(first).toMatchObject({ url: kind.url(1), label: "Source", revision: 0 });
    expect(first).not.toHaveProperty("creationKey");
    await expectError(await create(kind, parent), 409, "CONFLICT");

    const second = await read<Link>(await create(kind, parent, 2), 201);
    await expectError(
      await request(
        kind,
        parent,
        "PATCH",
        { revision: 0, url: raw, label: "Duplicate" },
        second.id,
      ),
      409,
      "CONFLICT",
    );
    const edited = await read<Link>(
      await request(kind, parent, "PATCH", { revision: 0, url: kind.url(3), label: "" }, first.id),
      200,
    );
    expect(edited).toMatchObject({ url: kind.url(3), label: null, revision: 1 });
    for (const method of ["PATCH", "DELETE"] as const) {
      const body = method === "PATCH" ? { revision: 0, url: kind.url(4) } : { revision: 0 };
      await expectError(await request(kind, parent, method, body, first.id), 409, "CONFLICT");
    }
    expect(await read<Link[]>(await request(kind, parent, "GET"), 200)).toEqual([second, edited]);
    expect(await db.project.findUniqueOrThrow({ where: { id: parent.projectId } })).toMatchObject({
      revision: 0,
      archivedAt: null,
    });
    if (parent.taskId) {
      expect(await db.task.findUniqueOrThrow({ where: { id: parent.taskId } })).toMatchObject({
        revision: 0,
      });
    }
  });

  it("uses one receipt across concurrent requests, later edits, and removal", async () => {
    const parent = await makeParent(kind, await personalOwner());
    const creationKey = randomUUID();
    const write = () => create(kind, parent, 1, { creationKey, label: "Initial" });
    const results = await Promise.all([write(), write()]);
    const [created, replay] = await Promise.all(results.map((result) => read<Link>(result, 201)));
    expect(replay).toEqual(created);
    const edited = await read<Link>(
      await request(
        kind,
        parent,
        "PATCH",
        { revision: 0, url: kind.url(2), label: "Edited" },
        created!.id,
      ),
      200,
    );
    expect(await read<Link>(await write(), 201)).toEqual(edited);
    expect(
      await expectError(
        await create(kind, parent, 2, { creationKey, label: "Edited" }),
        409,
        "CONFLICT",
      ),
    ).toEqual([{ path: [], code: "link_creation_key_reused" }]);
    expect(
      await read(await request(kind, parent, "DELETE", { revision: 1 }, edited.id), 200),
    ).toEqual({ id: edited.id, revision: 2 });
    await expectError(
      await request(kind, parent, "DELETE", { revision: 1 }, edited.id),
      404,
      "NOT_FOUND",
    );
    const where = { id: edited.id };
    const receipt = parent.taskId
      ? await db.taskPullRequestLink.findUniqueOrThrow({ where })
      : await db.projectRepositoryLink.findUniqueOrThrow({ where });
    expect(receipt).toMatchObject({
      creationKey,
      creationFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
      url: null,
      label: null,
      removedAt: expect.any(Date),
      revision: 2,
    });
    expect(await expectError(await write(), 409, "CONFLICT")).toEqual([
      { path: [], code: "link_create_removed" },
    ]);
    expect(
      await expectError(await create(kind, parent, 3, { creationKey }), 409, "CONFLICT"),
    ).toEqual([{ path: [], code: "link_creation_key_reused" }]);
    expect(await read<Link[]>(await request(kind, parent, "GET"), 200)).toEqual([]);

    const replacement = await read<Link>(await create(kind, parent), 201);
    expect(replacement.id).not.toBe(edited.id);
    await expectError(await write(), 409, "CONFLICT");
    expect(await read<Link[]>(await request(kind, parent, "GET"), 200)).toEqual([replacement]);
  });

  it(
    "serializes the link cap and does not reserve a failed creation key",
    { timeout: 20_000 },
    async () => {
      const parent = await makeParent(kind, await personalOwner());
      const { id: workspaceId, projectId, taskId } = parent;
      const rows = Array.from({ length: 19 }, (_, index) => ({
        id: randomUUID(),
        workspaceId,
        projectId,
        creationKey: randomUUID(),
        creationFingerprint: "a".repeat(64),
        url: kind.url(index + 1),
      }));
      if (taskId) {
        await db.taskPullRequestLink.createMany({ data: rows.map((row) => ({ ...row, taskId })) });
      } else {
        await db.projectRepositoryLink.createMany({ data: rows });
      }
      const candidates = [20, 21].map((number) => ({ number, creationKey: randomUUID() }));
      const outcomes = await Promise.all(
        candidates.map(({ number, creationKey }) => create(kind, parent, number, { creationKey })),
      );
      expect(outcomes.map(({ status }) => status).sort()).toEqual([201, 409]);
      const failed = candidates[outcomes.findIndex(({ status }) => status === 409)]!;
      await expectError(
        outcomes.find(({ status }) => status === 409)!,
        409,
        "CONFLICT",
      );
      expect(await read<Link[]>(await request(kind, parent, "GET"), 200)).toHaveLength(20);

      expect((await request(kind, parent, "DELETE", { revision: 0 }, rows[0]!.id)).status).toBe(
        200,
      );
      await read<Link>(
        await create(kind, parent, failed.number, { creationKey: failed.creationKey }),
        201,
      );
      expect(await read<Link[]>(await request(kind, parent, "GET"), 200)).toHaveLength(20);
    },
  );

  it("checks the session first and refuses invalid Origin, body or address without consuming a key", async () => {
    const parent = await makeParent(kind, await personalOwner());
    await expectError(
      await request(
        kind,
        { id: "invalid", projectId: "invalid", taskId: parent.taskId },
        "POST",
        "{",
      ),
      401,
      "UNAUTHENTICATED",
    );
    const creationKey = randomUUID();
    const body = { url: kind.url(1), creationKey };
    for (const invalidBody of [
      "{",
      { ...body, url: body.url.replace("github.com", "github.com:443") },
      { ...body, url: body.url + "#main" },
      { ...body, workspaceId: parent.id },
    ]) {
      await expectError(await request(kind, parent, "POST", invalidBody), 400, "VALIDATION_ERROR");
    }

    await expectError(
      await request(kind, parent, "POST", JSON.stringify(body).padStart(4097)),
      413,
      "PAYLOAD_TOO_LARGE",
    );

    for (const origin of [undefined, "https://foreign.example.com"]) {
      const headers = { "content-type": "application/json", ...(origin ? { origin } : {}) };
      await expectError(
        await request(kind, parent, "POST", body, undefined, headers),
        403,
        "FORBIDDEN",
      );
    }
    expect(await read<Link[]>(await request(kind, parent, "GET"), 200)).toEqual([]);
    const saved = await read<Link>(await request(kind, parent, "POST", body), 201);

    for (const origin of [undefined, "https://foreign.example.com"]) {
      const headers = { "content-type": "application/json", ...(origin ? { origin } : {}) };
      await expectError(
        await request(kind, parent, "PATCH", { revision: 0, url: kind.url(2) }, saved.id, headers),
        403,
        "FORBIDDEN",
      );
      await expectError(
        await request(kind, parent, "DELETE", { revision: 0 }, saved.id, headers),
        403,
        "FORBIDDEN",
      );
    }
    await expectError(
      await request(kind, parent, "DELETE", { revision: 0, unexpected: true }, saved.id),
      400,
      "VALIDATION_ERROR",
    );
    expect(await read<Link[]>(await request(kind, parent, "GET"), 200)).toEqual([saved]);
  });

  it("isolates each parent and requires the actual Personal workspace owner", async () => {
    const owner = await personalOwner();
    const stranger = await personalOwner("second@example.com");
    const parent = await makeParent(kind, owner);
    const otherParent = await makeParent(kind, stranger);
    const sibling = await makeParent(kind, owner);
    const saved = await read<Link>(await create(kind, parent), 201);
    const forgedWorkspace = { ...parent, cookie: stranger.cookie };
    await expectError(await request(kind, forgedWorkspace, "GET"), 404, "WORKSPACE_NOT_FOUND");
    await expectError(
      await create(kind, { ...parent, id: stranger.id, cookie: stranger.cookie }),
      404,
      "NOT_FOUND",
    );
    await expectError(
      await request(kind, otherParent, "DELETE", { revision: 0 }, saved.id),
      404,
      "NOT_FOUND",
    );
    await expectError(
      await request(kind, sibling, "PATCH", { revision: 0, url: kind.url(2) }, saved.id),
      404,
      "NOT_FOUND",
    );

    if (parent.taskId) {
      const otherTask = await makeTask(owner.id, parent.projectId);
      await expectError(
        await request(
          kind,
          { ...parent, taskId: otherTask.id },
          "DELETE",
          { revision: 0 },
          saved.id,
        ),
        404,
        "NOT_FOUND",
      );
      await expectError(
        await request(kind, { ...parent, projectId: sibling.projectId }, "GET"),
        404,
        "NOT_FOUND",
      );
    }

    const teamId = await createTeamWorkspace(db, owner.userId);
    const teamParent = await makeParent(kind, { id: teamId, cookie: owner.cookie });
    await expectError(await create(kind, teamParent), 404, "WORKSPACE_NOT_FOUND");

    await db.workspaceMember.create({
      data: { workspaceId: owner.id, userId: stranger.userId, role: "VIEWER" },
    });
    await expectError(await request(kind, forgedWorkspace, "GET"), 403, "FORBIDDEN");
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: owner.id, userId: stranger.userId } },
      data: { role: "OWNER" },
    });
    await expectError(await create(kind, forgedWorkspace, 3), 404, "WORKSPACE_NOT_FOUND");
    expect(await read<Link[]>(await request(kind, parent, "GET"), 200)).toEqual([saved]);
    expect(await read<Link[]>(await request(kind, sibling, "GET"), 200)).toEqual([]);
  });

  it("keeps saved links readable and rejects all writes after archive", async () => {
    const parent = await makeParent(kind, await personalOwner());
    const saved = await read<Link>(await create(kind, parent), 201);
    expect((await archive(parent)).status).toBe(200);
    await expectError(await create(kind, parent, 2), 409, "CONFLICT");
    await expectError(
      await request(kind, parent, "PATCH", { revision: 0, url: kind.url(2) }, saved.id),
      409,
      "CONFLICT",
    );
    await expectError(
      await request(kind, parent, "DELETE", { revision: 0 }, saved.id),
      409,
      "CONFLICT",
    );
    expect(await read<Link[]>(await request(kind, parent, "GET"), 200)).toEqual([saved]);
  });
});

it("enforces scoped parent relations in the database", async () => {
  const owner = await personalOwner();
  const other = await personalOwner("second@example.com");
  const project = await makeProject(owner.id);
  const sibling = await makeProject(owner.id);
  const task = await makeTask(owner.id, project.id);
  const data = {
    projectId: project.id,
    creationKey: randomUUID(),
    creationFingerprint: "a".repeat(64),
  };

  await expect(
    db.projectRepositoryLink.create({
      data: { ...data, workspaceId: other.id, url: "https://github.com/devws/repo" },
    }),
  ).rejects.toMatchObject({ code: "P2003" });
  for (const [workspaceId, projectId] of [
    [other.id, project.id],
    [owner.id, sibling.id],
  ] as const) {
    await expect(
      db.taskPullRequestLink.create({
        data: {
          ...data,
          workspaceId,
          projectId,
          taskId: task.id,
          url: "https://github.com/devws/repo/pull/1",
        },
      }),
    ).rejects.toMatchObject({ code: "P2003" });
  }
  expect(await db.projectRepositoryLink.count()).toBe(0);
  expect(await db.taskPullRequestLink.count()).toBe(0);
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

async function blockedBy(blocker: number) {
  let waiter: number | undefined;
  await expect
    .poll(
      async () => {
        const [row] = await db.$queryRaw<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity WHERE ${blocker}::integer = ANY(pg_blocking_pids(pid))`;
        waiter = row?.pid;
        return waiter;
      },
      { interval: 25, timeout: 2_500 },
    )
    .toEqual(expect.any(Number));
  return waiter!;
}

it(
  "a link write waits for a concurrent archive and sees its committed status",
  { timeout: 20_000 },
  async () => {
    const kind = kinds[0]!;
    const parent = await makeParent(kind, await personalOwner());
    const { connection, pid } = await lockTransaction();
    let writing: Promise<Response> | undefined;
    try {
      await connection.query(
        'UPDATE "Project" SET "archivedAt" = now(), "revision" = 1 WHERE id = $1 AND "workspaceId" = $2',
        [parent.projectId, parent.id],
      );
      writing = create(kind, parent);
      await blockedBy(pid);
      await connection.query("COMMIT");
      await expectError(await writing, 409, "CONFLICT");
      expect(await read<Link[]>(await request(kind, parent, "GET"), 200)).toEqual([]);
    } finally {
      await connection.end();
      await writing;
    }
  },
);

it(
  "a concurrent archive waits for the link edit and retains its saved result",
  { timeout: 20_000 },
  async () => {
    const kind = kinds[0]!;
    const parent = await makeParent(kind, await personalOwner());
    const saved = await read<Link>(await create(kind, parent), 201);
    const { connection, pid } = await lockTransaction();
    let writing: Promise<Response> | undefined;
    let archiving: Promise<Response> | undefined;
    try {
      await connection.query('SELECT id FROM "ProjectRepositoryLink" WHERE id = $1 FOR UPDATE', [
        saved.id,
      ]);
      writing = request(kind, parent, "PATCH", { revision: 0, url: kind.url(2) }, saved.id);
      const writerPid = await blockedBy(pid);
      archiving = archive(parent);
      await blockedBy(writerPid);
      await connection.query("COMMIT");
      const edited = await read<Link>(await writing, 200);
      expect((await archiving).status).toBe(200);
      expect(await read<Link[]>(await request(kind, parent, "GET"), 200)).toEqual([edited]);
      expect(edited).toMatchObject({ revision: 1, url: kind.url(2) });
    } finally {
      await connection.end();
      await Promise.allSettled([writing, archiving]);
    }
  },
);
