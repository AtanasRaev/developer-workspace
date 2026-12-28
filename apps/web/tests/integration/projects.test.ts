import { randomUUID } from "node:crypto";
import { ErrorResponse, projectColors, projectIcons, type ProjectItem } from "@devws/contracts";
import { Client, type QueryConfig, type QueryResult } from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as getProject,
  PATCH as patchProject,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import {
  GET as getRates,
  POST as saveRate,
} from "@/app/api/v1/workspaces/[id]/projects/[projectId]/rates/route";
import {
  GET as listProjects,
  OPTIONS as projectsOptions,
  POST as createProject,
} from "@/app/api/v1/workspaces/[id]/projects/route";
import { PATCH as transferOwnership } from "@/app/api/v1/workspaces/[id]/members/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

async function personalOwner(email = "owner@example.com") {
  const user = await createSignedInUser(db, email);
  const workspace = await db.workspace.findFirstOrThrow({
    where: { ownerId: user.userId, type: "PERSONAL" },
  });
  return { ...user, workspaceId: workspace.id };
}

type Owner = Awaited<ReturnType<typeof personalOwner>>;
type Handler = Parameters<typeof apiRequest>[0];
type Project = {
  id: string;
  name: string;
  revision: number;
  archivedAt: string | null;
  budget?: { amount: string; currency: string } | null;
};
type Rate = { amount: string; currency: string; revision: number; effectiveAt: string };

function projectsPath(workspaceId: string) {
  return `/workspaces/${workspaceId}/projects`;
}

function projectRequest(
  handler: Handler,
  owner: Owner,
  options: {
    method?: string;
    body?: unknown;
    projectId?: string;
    query?: string;
    rates?: boolean;
  } = {},
) {
  const { method, body, projectId, query = "", rates } = options;
  return apiRequest(
    handler,
    projectsPath(owner.workspaceId) +
      (projectId ? `/${projectId}` : "") +
      (rates ? "/rates" : "") +
      query,
    {
      method,
      cookie: owner.cookie,
      params: { id: owner.workspaceId, ...(projectId ? { projectId } : {}) },
      headers:
        body === undefined ? undefined : { origin: BASE_URL, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
}

function create(owner: Owner, name = "Release tools", creationKey = randomUUID()) {
  return projectRequest(createProject, owner, {
    method: "POST",
    body: { name, creationKey },
  });
}

function update(
  owner: Owner,
  projectId: string,
  revision: number,
  patch:
    | Partial<Pick<ProjectItem, "name" | "color" | "icon">>
    | { archive: boolean }
    | { budget: unknown },
) {
  return projectRequest(patchProject, owner, {
    method: "PATCH",
    projectId,
    body: { revision, ...patch },
  });
}

function rate(owner: Owner, projectId: string, revision: number, amount: string, currency: string) {
  return projectRequest(saveRate, owner, {
    method: "POST",
    projectId,
    rates: true,
    body: { revision, amount, currency },
  });
}

async function expectError(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(res.headers.get("cache-control")).toBe("no-store");
  const { error } = ErrorResponse.parse(await res.json());
  expect(error.code).toBe(code);
  expect(error.requestId).toBe(res.headers.get("x-request-id"));
}

async function expectProject(res: Response, status: number): Promise<Project> {
  expect(res.status).toBe(status);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  const { data } = await res.json();
  expect(data).not.toHaveProperty("creationKey");
  expect(data).not.toHaveProperty("amount");
  expect(data).not.toHaveProperty("currency");
  return data;
}

async function readRates(owner: Owner, projectId: string, query = "") {
  const response = await projectRequest(getRates, owner, { projectId, rates: true, query });
  expect(response.status).toBe(200);
  return (await response.json()) as { data: Rate[]; pagination: { nextCursor: string | null } };
}

async function creationDate(id: string) {
  const { createdAt } = await db.project.findUniqueOrThrow({
    where: { id },
    select: { createdAt: true },
  });
  return createdAt.toISOString();
}

async function listFields(id: string) {
  const { updatedAt } = await db.project.findUniqueOrThrow({
    where: { id },
    select: { updatedAt: true },
  });
  return { repository: null, updatedAt: updatedAt.toISOString() };
}

const zeroCounts = { TODO: 0, IN_PROGRESS: 0, DONE: 0 };

describe("Personal projects and hourly rates", () => {
  it("keeps all exact rate entries after a currency-only change, rename, and archive", async () => {
    const owner = await personalOwner();
    const project = await expectProject(await create(owner), 201);
    expect(project).toMatchObject({ name: "Release tools", revision: 0, archivedAt: null });
    expect((await readRates(owner, project.id)).data).toEqual([]);

    const zero = await expectProject(await rate(owner, project.id, 0, "0", "EUR"), 200);
    expect(zero.revision).toBe(1);
    expect((await readRates(owner, project.id)).data).toMatchObject([
      { amount: "0.0000", currency: "EUR", revision: 1, effectiveAt: expect.any(String) },
    ]);

    // This value cannot survive a round-trip through a JavaScript number.
    const exactAmount = "999999999999999.9999";
    const exact = await expectProject(await rate(owner, project.id, 1, exactAmount, "EUR"), 200);
    expect(exact.revision).toBe(2);
    const previous = (await readRates(owner, project.id)).data;
    expect(previous[0]).toMatchObject({ amount: exactAmount, currency: "EUR", revision: 2 });

    const currencyOnly = await expectProject(
      await rate(owner, project.id, 2, exactAmount, "USD"),
      200,
    );
    expect(currencyOnly.revision).toBe(3);
    const history = (await readRates(owner, project.id)).data;
    expect(history[0]).toMatchObject({ amount: exactAmount, currency: "USD", revision: 3 });
    expect(history.slice(1)).toEqual(previous);

    const latestPage = await readRates(owner, project.id, "?limit=1");
    expect(latestPage.data).toEqual(history.slice(0, 1));
    expect(latestPage.pagination.nextCursor).toEqual(expect.any(String));
    const earlierPage = await readRates(
      owner,
      project.id,
      `?cursor=${encodeURIComponent(latestPage.pagination.nextCursor!)}`,
    );
    expect(earlierPage.data).toEqual(previous);

    const renamed = await expectProject(
      await update(owner, project.id, 3, { name: "Renamed" }),
      200,
    );
    expect(renamed).toMatchObject({ name: "Renamed", revision: 4, archivedAt: null });
    expect((await readRates(owner, project.id)).data).toEqual(history);

    const archived = await expectProject(
      await update(owner, project.id, 4, { archive: true }),
      200,
    );
    expect(archived).toMatchObject({
      name: "Renamed",
      revision: 5,
      archivedAt: expect.any(String),
    });
    expect(
      await expectProject(await projectRequest(getProject, owner, { projectId: project.id }), 200),
    ).toEqual({
      ...archived,
      createdAt: await creationDate(project.id),
      clientId: null,
      budget: null,
    });
    expect((await readRates(owner, project.id)).data).toEqual(history);

    const activeList = await projectRequest(listProjects, owner);
    expect(activeList.status).toBe(200);
    expect((await activeList.json()).data).toEqual([]);
    const archivedList = await projectRequest(listProjects, owner, { query: "?archived=true" });
    expect(archivedList.status).toBe(200);
    expect((await archivedList.json()).data).toEqual([
      {
        ...archived,
        ...(await listFields(project.id)),
        createdAt: await creationDate(project.id),
        taskStatusCounts: zeroCounts,
      },
    ]);

    await expectError(
      await update(owner, project.id, 5, { name: "Forbidden rename" }),
      409,
      "CONFLICT",
    );
    await expectError(await rate(owner, project.id, 5, "12", "EUR"), 409, "CONFLICT");
    expect((await readRates(owner, project.id)).data).toEqual(history);
  });

  it("restores a Personal project once at the current revision for its Owner", async () => {
    const owner = await personalOwner();
    const other = await personalOwner("other@example.com");
    const project = await expectProject(await create(owner), 201);
    const restore = (user: Owner, revision: number) =>
      update(user, project.id, revision, { archive: false });
    await expectProject(await update(owner, project.id, 0, { archive: true }), 200);
    await expectError(await restore({ ...owner, cookie: "" }, 1), 401, "UNAUTHENTICATED");
    await expectError(await restore(other, 1), 404, "NOT_FOUND");
    const guest = { ...other, workspaceId: owner.workspaceId };
    await expectError(await restore(guest, 1), 404, "WORKSPACE_NOT_FOUND");
    await db.workspaceMember.create({
      data: { workspaceId: owner.workspaceId, userId: other.userId, role: "MEMBER" },
    });
    await expectError(await restore(guest, 1), 403, "FORBIDDEN");
    await expectError(await restore(owner, 0), 409, "CONFLICT");
    const results = await Promise.all([restore(owner, 1), restore(owner, 1)]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
    const restored = await expectProject(
      results.find((response) => response.ok)!,
      200,
    );
    expect(restored).toEqual({
      id: project.id,
      name: project.name,
      color: null,
      icon: null,
      archivedAt: null,
      revision: 2,
    });
    await expectError(await restore(owner, 2), 409, "CONFLICT");
    await expectProject(await update(owner, project.id, 2, { archive: true }), 200);
    await db.project.update({ where: { id: project.id }, data: { revision: 2147483647 } });
    await expectError(await restore(owner, 2147483647), 409, "CONFLICT");
  });

  it("treats a create key as workspace-scoped and allows duplicate names", async () => {
    const owner = await personalOwner();
    const another = await personalOwner("second@example.com");
    const creationKey = randomUUID();
    const results = await Promise.all([
      create(owner, "Same", creationKey),
      create(owner, "Same", creationKey),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    await expectError(
      results.find((res) => res.status === 409)!,
      409,
      "CONFLICT",
    );
    const first = await expectProject(
      results.find((res) => res.status === 201)!,
      201,
    );
    await expectError(await create(owner, "Changed payload", creationKey), 409, "CONFLICT");
    await expectProject(await create(owner, "Same"), 201);
    await expectProject(await create(another, "Same", creationKey), 201);
    const res = await projectRequest(listProjects, owner);
    const { data } = await res.json();
    expect(data).toHaveLength(2);
    expect(data.map((item: Project) => item.name)).toEqual(["Same", "Same"]);
    expect(data.map((item: Project) => item.id)).toContain(first.id);
  });

  it("returns conflicts for stale edits and keeps the revision for unchanged values", async () => {
    const owner = await personalOwner();
    const project = await expectProject(await create(owner), 201);
    const noRename = await expectProject(
      await update(owner, project.id, 0, { name: project.name }),
      200,
    );
    expect(noRename.revision).toBe(0);
    await expectProject(await rate(owner, project.id, 0, "1.5", "EUR"), 200);
    await expectError(await rate(owner, project.id, 0, "1.5", "EUR"), 409, "CONFLICT");
    await expectError(await update(owner, project.id, 0, { name: "Stale edit" }), 409, "CONFLICT");
    const noRate = await expectProject(await rate(owner, project.id, 1, "1.5000", "EUR"), 200);
    expect(noRate.revision).toBe(1);
    expect((await readRates(owner, project.id)).data).toMatchObject([
      { amount: "1.5000", currency: "EUR", revision: 1 },
    ]);
  });

  it("serializes competing rate changes and archive against the same project revision", async () => {
    const owner = await personalOwner();
    const project = await expectProject(await create(owner), 201);
    const rates = await Promise.all([
      rate(owner, project.id, 0, "10.0001", "EUR"),
      rate(owner, project.id, 0, "20.0002", "USD"),
    ]);
    expect(rates.map((res) => res.status).sort()).toEqual([200, 409]);
    await expectError(
      rates.find((res) => res.status === 409)!,
      409,
      "CONFLICT",
    );
    const initialHistory = (await readRates(owner, project.id)).data;
    expect(initialHistory).toHaveLength(1);
    expect(initialHistory[0]).toMatchObject(
      rates[0]?.status === 200
        ? { amount: "10.0001", currency: "EUR", revision: 1 }
        : { amount: "20.0002", currency: "USD", revision: 1 },
    );

    const [set, archive] = await Promise.all([
      rate(owner, project.id, 1, "30", "GBP"),
      update(owner, project.id, 1, { archive: true }),
    ]);
    expect([set.status, archive.status].sort()).toEqual([200, 409]);
    await expectError(set.status === 409 ? set : archive, 409, "CONFLICT");
    const final = await expectProject(
      await projectRequest(getProject, owner, { projectId: project.id }),
      200,
    );
    expect(final.revision).toBe(2);
    const finalHistory = (await readRates(owner, project.id)).data;
    if (archive.status === 200) {
      expect(final.archivedAt).toEqual(expect.any(String));
      expect(finalHistory).toEqual(initialHistory);
    } else {
      expect(final.archivedAt).toBeNull();
      expect(finalHistory[0]).toMatchObject({ amount: "30.0000", currency: "GBP", revision: 2 });
      expect(finalHistory.slice(1)).toEqual(initialHistory);
    }
  });

  it("denies another workspace, a mismatched project, and other workspace roles", async () => {
    const owner = await personalOwner();
    const another = await personalOwner("second@example.com");
    const project = await expectProject(await create(owner), 201);
    await expectProject(await rate(owner, project.id, 0, "12", "EUR"), 200);

    const wrongWorkspace = { ...another, workspaceId: owner.workspaceId };
    await expectError(
      await projectRequest(listProjects, wrongWorkspace),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    await expectError(await create(wrongWorkspace), 404, "WORKSPACE_NOT_FOUND");
    await expectError(
      await projectRequest(getRates, wrongWorkspace, { projectId: project.id, rates: true }),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    await expectError(
      await update(wrongWorkspace, project.id, 1, { archive: true }),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    await expectError(
      await rate(wrongWorkspace, project.id, 1, "5", "USD"),
      404,
      "WORKSPACE_NOT_FOUND",
    );

    await expectError(
      await projectRequest(getProject, another, { projectId: project.id }),
      404,
      "NOT_FOUND",
    );
    await expectError(await update(another, project.id, 1, { name: "Denied" }), 404, "NOT_FOUND");
    await expectError(await rate(another, project.id, 1, "5", "USD"), 404, "NOT_FOUND");

    await db.workspaceMember.create({
      data: { workspaceId: owner.workspaceId, userId: another.userId, role: "VIEWER" },
    });
    await expectError(await projectRequest(listProjects, wrongWorkspace), 403, "FORBIDDEN");
    await expectError(await rate(wrongWorkspace, project.id, 1, "5", "USD"), 403, "FORBIDDEN");
    // OWNER membership on its own does not make this member the workspace owner.
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: owner.workspaceId, userId: another.userId } },
      data: { role: "OWNER" },
    });
    expect((await create(wrongWorkspace)).status).toBe(404);

    expect(await db.project.count()).toBe(1);
    expect(await db.projectRate.count()).toBe(1);
    expect(
      (await expectProject(await projectRequest(getProject, owner, { projectId: project.id }), 200))
        .revision,
    ).toBe(1);
  });

  it("rejects signed-out, invalid origin and invalid body requests without domain writes", async () => {
    const owner = await personalOwner();
    const path = projectsPath(owner.workspaceId);
    const params = { id: owner.workspaceId };
    const validBody = JSON.stringify({ name: "Project", creationKey: randomUUID() });
    await expectError(
      await apiRequest(createProject, path, { method: "POST", params, body: "{" }),
      401,
      "UNAUTHENTICATED",
    );
    const options = await apiRequest(projectsOptions, path, { method: "OPTIONS", params });
    expect(options.status).toBe(204);
    expect(options.headers.get("allow")).toBe("GET, HEAD, OPTIONS, POST");

    for (const origin of [undefined, "null", "https://foreign.example.com"]) {
      await expectError(
        await apiRequest(createProject, path, {
          method: "POST",
          params,
          cookie: owner.cookie,
          headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
          body: validBody,
        }),
        403,
        "FORBIDDEN",
      );
    }
    for (const [mediaType, body] of [
      ["text/plain", validBody],
      ["application/json", "{"],
      ["application/json", JSON.stringify({ name: " ", creationKey: randomUUID() })],
    ] as const) {
      await expectError(
        await apiRequest(createProject, path, {
          method: "POST",
          params,
          cookie: owner.cookie,
          headers: { origin: BASE_URL, "content-type": mediaType },
          body,
        }),
        400,
        "VALIDATION_ERROR",
      );
    }
    await expectError(
      await apiRequest(createProject, path, {
        method: "POST",
        params,
        cookie: owner.cookie,
        headers: { origin: BASE_URL, "content-type": "application/json" },
        body: " ".repeat(8192) + validBody,
      }),
      413,
      "PAYLOAD_TOO_LARGE",
    );
    expect(await db.project.count()).toBe(0);

    const project = await expectProject(await create(owner), 201);
    for (const [amount, currency] of [
      ["5", "ZZZ"],
      ["5", "eur"],
      ["-1", "EUR"],
      ["0.00001", "EUR"],
      ["1000000000000000", "EUR"],
      ["1e2", "EUR"],
    ] as const) {
      await expectError(
        await rate(owner, project.id, 0, amount, currency),
        400,
        "VALIDATION_ERROR",
      );
    }
    expect(await db.projectRate.count()).toBe(0);
    expect(
      (await expectProject(await projectRequest(getProject, owner, { projectId: project.id }), 200))
        .revision,
    ).toBe(0);
  });

  it("rejects a project cursor from a different authorized project list", async () => {
    const owner = await personalOwner();
    const another = await personalOwner("second@example.com");
    await expectProject(await create(owner), 201);
    await expectProject(await create(owner), 201);
    await expectProject(await create(another), 201);
    const res = await projectRequest(listProjects, owner, { query: "?limit=1" });
    expect(res.status).toBe(200);
    const { pagination } = await res.json();
    expect(pagination.nextCursor).toEqual(expect.any(String));
    const cursor = encodeURIComponent(pagination.nextCursor);
    await expectError(
      await projectRequest(listProjects, another, { query: `?cursor=${cursor}` }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("orders equal-time rates by revision and confines the rate cursor to one project", async () => {
    const owner = await personalOwner();
    const first = await expectProject(await create(owner), 201);
    const second = await expectProject(await create(owner), 201);
    await expectProject(await rate(owner, first.id, 0, "2", "EUR"), 200);
    await expectProject(await rate(owner, first.id, 1, "3", "EUR"), 200);
    await db.projectRate.updateMany({
      where: { workspaceId: owner.workspaceId, projectId: first.id },
      data: { effectiveAt: new Date("2026-01-01T00:00:00.000Z") },
    });

    const page = await readRates(owner, first.id, "?limit=1");
    expect(page.data.map((item) => item.revision)).toEqual([2]);
    expect(page.pagination.nextCursor).toEqual(expect.any(String));
    const query = `?cursor=${encodeURIComponent(page.pagination.nextCursor!)}`;
    expect((await readRates(owner, first.id, query)).data.map((item) => item.revision)).toEqual([
      1,
    ]);
    await expectError(
      await projectRequest(getRates, owner, { projectId: second.id, rates: true, query }),
      400,
      "VALIDATION_ERROR",
    );
  });

  it("enforces the rate's project and workspace pairing in the database", async () => {
    const owner = await personalOwner();
    const another = await personalOwner("second@example.com");
    const project = await expectProject(await create(owner), 201);
    await expect(
      db.projectRate.create({
        data: {
          workspaceId: another.workspaceId,
          projectId: project.id,
          revision: 1,
          amount: "20.0000",
          currency: "EUR",
          effectiveAt: new Date(),
        },
      }),
    ).rejects.toMatchObject({ code: "P2003" });
    expect(await db.projectRate.count()).toBe(0);
  });
});

it.each(["PERSONAL", "TEAM"] as const)(
  "keeps %s task counts if the project is archived or restored between reads",
  async (type) => {
    const owner = await personalOwner();
    const workspaceId =
      type === "PERSONAL" ? owner.workspaceId : await createTeamWorkspace(db, owner.userId);
    const reader = { ...owner, workspaceId };
    const { id } = await expectProject(await create(reader), 201);
    await db.task.create({
      data: {
        workspaceId,
        projectId: id,
        title: "Work",
        type: "FEATURE",
        creationKey: randomUUID(),
      },
    });
    const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
    const run = client.query;
    for (const archived of [false, true]) {
      const spy = vi.spyOn(client, "query").mockImplementation(async function (
        this: Client,
        config,
        ...rest: unknown[]
      ) {
        if (config.text?.includes('"Task"') && config.text.includes("GROUP BY")) {
          await db.project.update({
            where: { id },
            data: { archivedAt: archived ? null : new Date() },
          });
        }
        return Reflect.apply(run, this, [config, ...rest]);
      });
      try {
        const response = await projectRequest(listProjects, reader, {
          query: `?archived=${archived}`,
        });
        expect((await response.json()).data).toMatchObject([
          { id, taskStatusCounts: { ...zeroCounts, TODO: 1 } },
        ]);
        expect((await db.project.findUniqueOrThrow({ where: { id } })).archivedAt !== null).toBe(
          !archived,
        );
      } finally {
        spy.mockRestore();
      }
    }
  },
);

it.each(["PERSONAL", "TEAM"] as const)(
  "groups non-archived tasks once per active or archived %s project page",
  async (type) => {
    const owner = await personalOwner();
    const guest = await personalOwner("reader@example.com");
    const workspaceId =
      type === "PERSONAL"
        ? owner.workspaceId
        : await createTeamWorkspace(db, owner.userId, [{ userId: guest.userId, role: "MEMBER" }]);
    const reader = type === "PERSONAL" ? owner : { ...guest, workspaceId };
    const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
    async function page(archived: boolean, cursor?: string) {
      const queries = vi.spyOn(client, "query");
      try {
        const query = `?archived=${archived}&limit=2${cursor ? "&cursor=" + cursor : ""}`;
        const response = await projectRequest(listProjects, reader, { query });
        expect(response.status).toBe(200);
        const sql = queries.mock.calls
          .map(([config]) => config.text)
          .filter((text) => text?.includes('"Task"'));
        expect(sql).toHaveLength(1);
        expect(sql[0]).toContain("GROUP BY");
        if (type === "TEAM") expect(sql[0]).toContain('"WorkspaceMember"');
        return await response.json();
      } finally {
        queries.mockRestore();
      }
    }

    for (const archived of [false, true]) {
      const expected = [];
      for (const count of [2, 0, 1]) {
        const { id } = await db.project.create({
          data: { workspaceId, name: "Project", creationKey: randomUUID() },
        });
        if (count) {
          await db.task.createMany({
            data: Array.from({ length: count + 1 }, (_, index) => ({
              workspaceId,
              projectId: id,
              title: "Work",
              type: "FEATURE" as const,
              creationKey: randomUUID(),
              archivedAt: index === count ? new Date() : null,
            })),
          });
        }
        if (archived)
          await expectProject(
            await update({ ...owner, workspaceId }, id, 0, { archive: true }),
            200,
          );
        expected.unshift({ id, taskStatusCounts: { ...zeroCounts, TODO: count } });
      }
      const first = await page(archived);
      expect(first.data).toMatchObject(expected.slice(0, 2));
      expect(first.pagination.nextCursor).toBeTruthy();
      const last = await page(archived, first.pagination.nextCursor);
      expect(last.data).toMatchObject(expected.slice(2));
      expect(last.pagination.nextCursor).toBeNull();
    }
    if (type === "TEAM") {
      await db.workspaceMember.delete({
        where: { workspaceId_userId: { workspaceId, userId: guest.userId } },
      });
      for (const query of ["", "?archived=true"]) {
        await expectError(
          await projectRequest(listProjects, reader, { query }),
          404,
          "WORKSPACE_NOT_FOUND",
        );
      }
    }
  },
);

describe("Team projects", () => {
  it("returns only per-project task counts for current members of the requested Team", async () => {
    const owner = await personalOwner();
    const guest = await personalOwner("guest@example.com");
    const workspaceId = await createTeamWorkspace(db, owner.userId);
    const otherTeamId = await createTeamWorkspace(db, owner.userId);
    const teamOwner = { ...owner, workspaceId };
    const teamGuest = { ...guest, workspaceId };
    const otherTeamGuest = { ...guest, workspaceId: otherTeamId };
    const active = await expectProject(await create(teamOwner, "Active"), 201);
    const empty = await expectProject(await create(teamOwner, "Empty"), 201);
    const archived = await db.project.create({
      data: { workspaceId, name: "Archived", creationKey: randomUUID(), archivedAt: new Date() },
    });
    const other = await expectProject(
      await create({ ...owner, workspaceId: otherTeamId }, "Other Team"),
      201,
    );
    const personal = await expectProject(await create(guest, "Personal"), 201);
    await expectProject(await rate(guest, personal.id, 0, "50", "EUR"), 200);

    await db.task.createMany({
      data: (
        [
          { workspaceId, projectId: active.id, status: "TODO" },
          { workspaceId, projectId: active.id, status: "TODO" },
          { workspaceId, projectId: active.id, status: "IN_PROGRESS" },
          { workspaceId, projectId: active.id, status: "DONE" },
          { workspaceId, projectId: archived.id, status: "DONE" },
          { workspaceId: otherTeamId, projectId: other.id, status: "DONE" },
          { workspaceId: guest.workspaceId, projectId: personal.id, status: "DONE" },
        ] as const
      ).map((task) => ({
        ...task,
        creationKey: randomUUID(),
        title: "Individual task title",
        description: "Individual task description",
        type: "FEATURE",
      })),
    });

    const list = (user: Owner, query?: string) => projectRequest(listProjects, user, { query });
    await expectError(await list(teamGuest), 404, "WORKSPACE_NOT_FOUND");
    const membership = { workspaceId, userId: guest.userId };
    await db.workspaceMember.create({ data: { ...membership, role: "MEMBER" } });
    const task = await db.task.findFirstOrThrow({ where: { workspaceId, projectId: active.id } });
    await db.teamTaskAssignment.create({
      data: { ...membership, projectId: active.id, taskId: task.id },
    });

    await expectError(await list(otherTeamGuest), 404, "WORKSPACE_NOT_FOUND");
    const activeCounts = { TODO: 2, IN_PROGRESS: 1, DONE: 1 };
    const emptyCreatedAt = await creationDate(empty.id);
    const activeCreatedAt = await creationDate(active.id);
    for (const user of [teamGuest, teamOwner]) {
      const response = await list(user);
      expect(response.status).toBe(200);
      expect(await response.json()).toStrictEqual({
        data: [
          {
            ...empty,
            ...(await listFields(empty.id)),
            createdAt: emptyCreatedAt,
            taskStatusCounts: zeroCounts,
          },
          {
            ...active,
            ...(await listFields(active.id)),
            createdAt: activeCreatedAt,
            taskStatusCounts: activeCounts,
          },
        ],
        pagination: { nextCursor: null },
      });
    }

    const page = await list(teamGuest, "?limit=1");
    expect(page.status).toBe(200);
    const { data, pagination } = await page.json();
    expect(data).toEqual([
      {
        ...empty,
        ...(await listFields(empty.id)),
        createdAt: emptyCreatedAt,
        taskStatusCounts: zeroCounts,
      },
    ]);
    const nextPage = await list(teamGuest, `?limit=1&cursor=${pagination.nextCursor}`);
    expect(nextPage.status).toBe(200);
    expect(await nextPage.json()).toStrictEqual({
      data: [
        {
          ...active,
          ...(await listFields(active.id)),
          createdAt: activeCreatedAt,
          taskStatusCounts: activeCounts,
        },
      ],
      pagination: { nextCursor: null },
    });

    const archivedPage = await list(teamGuest, "?archived=true");
    expect(archivedPage.status).toBe(200);
    expect(await archivedPage.json()).toStrictEqual({
      data: [
        {
          id: archived.id,
          name: archived.name,
          color: null,
          icon: null,
          revision: archived.revision,
          archivedAt: archived.archivedAt?.toISOString(),
          createdAt: archived.createdAt.toISOString(),
          repository: null,
          updatedAt: archived.updatedAt.toISOString(),
          taskStatusCounts: { ...zeroCounts, DONE: 1 },
        },
      ],
      pagination: { nextCursor: null },
    });
    const personalPage = await list(guest);
    expect(personalPage.status).toBe(200);
    expect(await personalPage.json()).toStrictEqual({
      data: [
        {
          ...personal,
          revision: 1,
          createdAt: await creationDate(personal.id),
          ...(await listFields(personal.id)),
          taskStatusCounts: { ...zeroCounts, DONE: 1 },
        },
      ],
      pagination: { nextCursor: null },
    });

    await db.workspaceMember.delete({ where: { workspaceId_userId: membership } });
    await expectError(await list(teamGuest), 404, "WORKSPACE_NOT_FOUND");
  });

  it("shares only project metadata with current members and lets only the actual owner create", async () => {
    const owner = await personalOwner();
    const guest = await personalOwner("guest@example.com");
    const personal = await expectProject(await create(owner), 201);
    const workspaceId = await createTeamWorkspace(db, owner.userId);
    const teamOwner = { ...owner, workspaceId };
    const teamGuest = { ...guest, workspaceId };
    const creationKey = randomUUID();
    const project = await expectProject(
      await create(teamOwner, "Shared project", creationKey),
      201,
    );
    await expectError(await create(teamOwner, "Retry", creationKey), 409, "CONFLICT");
    const detail = (user: Owner, projectId = project.id) =>
      projectRequest(getProject, user, { projectId });
    const list = (user: Owner) => projectRequest(listProjects, user);

    await expectError(await list(teamGuest), 404, "WORKSPACE_NOT_FOUND");
    await expectError(await detail(teamGuest), 404, "WORKSPACE_NOT_FOUND");
    await expectError(await create(teamGuest), 404, "WORKSPACE_NOT_FOUND");
    const membership = { workspaceId, userId: guest.userId };
    await db.workspaceMember.create({ data: { ...membership, role: "MEMBER" } });
    const shared = await list(teamGuest);
    expect(shared.status).toBe(200);
    expect(await shared.json()).toMatchObject({ data: [project] });
    expect(await expectProject(await detail(teamGuest), 200)).toEqual({
      ...project,
      createdAt: await creationDate(project.id),
    });
    await expectError(await create(teamGuest), 403, "FORBIDDEN");
    await expectError(await detail(teamGuest, personal.id), 404, "NOT_FOUND");
    const otherPersonal = { ...guest, workspaceId: owner.workspaceId };
    await expectError(await detail(otherPersonal, personal.id), 404, "WORKSPACE_NOT_FOUND");
    await expectError(await list(otherPersonal), 404, "WORKSPACE_NOT_FOUND");

    await expectError(
      await projectRequest(getRates, teamGuest, { projectId: project.id, rates: true }),
      403,
      "FORBIDDEN",
    );
    await expectError(await rate(teamGuest, project.id, 0, "5", "EUR"), 403, "FORBIDDEN");
    for (const patch of [{ name: "Denied" }, { archive: true }, { archive: false }]) {
      await expectError(await update(teamGuest, project.id, 0, patch), 403, "FORBIDDEN");
    }
    const renamed = await expectProject(
      await update(teamOwner, project.id, 0, { name: "Renamed" }),
      200,
    );
    expect(renamed.name).toBe("Renamed");
    const priced = await expectProject(
      await rate(teamOwner, project.id, renamed.revision, "5", "EUR"),
      200,
    );
    const archived = await expectProject(
      await update(teamOwner, project.id, priced.revision, { archive: true }),
      200,
    );
    expect(archived.archivedAt).not.toBeNull();
    await expectError(
      await rate(teamOwner, project.id, archived.revision, "9", "EUR"),
      409,
      "CONFLICT",
    );
    const history = await projectRequest(getRates, teamOwner, {
      projectId: project.id,
      rates: true,
    });
    expect(history.status).toBe(200);
    expect(await history.json()).toMatchObject({ data: [{ amount: "5.0000", currency: "EUR" }] });
    await expectError(
      await update(teamGuest, project.id, archived.revision, { archive: false }),
      403,
      "FORBIDDEN",
    );
    await expectError(
      await update(teamOwner, project.id, priced.revision, { archive: false }),
      409,
      "CONFLICT",
    );
    const restored = await expectProject(
      await update(teamOwner, project.id, archived.revision, { archive: false }),
      200,
    );
    expect(restored).toMatchObject({ archivedAt: null, revision: archived.revision + 1 });
    const anotherTeam = { ...teamOwner, workspaceId: await createTeamWorkspace(db, owner.userId) };
    await expectError(
      await update(anotherTeam, project.id, restored.revision, { archive: true }),
      404,
      "NOT_FOUND",
    );
    await expectError(
      await rate(anotherTeam, project.id, restored.revision, "5", "EUR"),
      404,
      "NOT_FOUND",
    );
    await expectError(
      await projectRequest(getRates, anotherTeam, { projectId: project.id, rates: true }),
      404,
      "NOT_FOUND",
    );
    await db.workspaceMember.update({
      where: { workspaceId_userId: membership },
      data: { role: "OWNER" },
    });
    await expectError(await create(teamGuest), 403, "FORBIDDEN");
    await db.workspaceMember.delete({ where: { workspaceId_userId: membership } });
    await expectError(await list(teamGuest), 404, "WORKSPACE_NOT_FOUND");
    await expectError(await detail(teamGuest), 404, "WORKSPACE_NOT_FOUND");
    expect(await db.project.count()).toBe(2);
    expect(await db.projectRate.count()).toBe(1);
  });
});

describe("project colors and icons", () => {
  it("saves each color and icon independently and resets each to null", async () => {
    const owner = await personalOwner();
    const project = await expectProject(await create(owner), 201);
    expect(project).toMatchObject({ color: null, icon: null });
    let revision = 0;
    for (const color of projectColors) {
      expect(
        await expectProject(await update(owner, project.id, revision, { color }), 200),
      ).toEqual({ ...project, revision: ++revision, color, icon: null });
    }
    const color = projectColors.at(-1)!;
    for (const icon of projectIcons) {
      expect(await expectProject(await update(owner, project.id, revision, { icon }), 200)).toEqual(
        { ...project, revision: ++revision, color, icon },
      );
    }
    const icon = projectIcons.at(-1)!;
    expect(
      await expectProject(await update(owner, project.id, revision, { color: null }), 200),
    ).toEqual({ ...project, revision: ++revision, color: null, icon });
    expect(
      await expectProject(await update(owner, project.id, revision, { icon: null }), 200),
    ).toEqual({ ...project, revision: ++revision });
  });

  it("saves a name and both fields once and rejects stale or archived edits", async () => {
    const owner = await personalOwner();
    const { id } = await expectProject(await create(owner), 201);
    const change = { name: "Release", color: "mint", icon: "sun" } as const;
    const saved = await expectProject(await update(owner, id, 0, change), 200);
    expect(saved).toEqual({ id, ...change, archivedAt: null, revision: 1 });
    const before = await db.project.findUniqueOrThrow({ where: { id } });
    for (const same of [change, { color: change.color }, { icon: change.icon }]) {
      expect(await expectProject(await update(owner, id, 1, same), 200)).toEqual(saved);
    }
    expect(await db.project.findUniqueOrThrow({ where: { id } })).toEqual(before);
    await expectError(await update(owner, id, 0, { icon: null }), 409, "CONFLICT");
    const mark = { color: "gray", icon: "activity" } as const;
    const marked = await expectProject(await update(owner, id, 1, mark), 200);
    expect(marked).toEqual({ ...saved, ...mark, revision: 2 });
    const archived = await expectProject(await update(owner, id, 2, { archive: true }), 200);
    expect(archived).toMatchObject({ ...mark, revision: 3 });
    await expectError(await update(owner, id, 3, { color: null }), 409, "CONFLICT");
    await expectError(await update(owner, id, 3, mark), 409, "CONFLICT");
    const restored = await expectProject(await update(owner, id, 3, { archive: false }), 200);
    expect(restored).toEqual({ ...marked, revision: 4 });
    expect(
      await expectProject(await update(owner, id, 4, { color: null, icon: null }), 200),
    ).toEqual({ ...saved, color: null, icon: null, revision: 5 });
  });

  it("rejects empty edits, mixed forms and invalid values in the API and enforces both SQL checks", async () => {
    const owner = await personalOwner();
    const { id } = await expectProject(await create(owner), 201);
    const invalid = [{ color: "green" }, { color: "Blue" }, { icon: "star" }, { icon: "Sun" }];
    for (const patch of [
      {},
      ...invalid,
      { name: null },
      { color: 2 },
      { icon: false },
      { color: "gold", clientId: null },
      { icon: null, budget: null },
      { icon: "logo", archive: true },
    ]) {
      await expectError(
        await projectRequest(patchProject, owner, {
          method: "PATCH",
          projectId: id,
          body: { revision: 0, ...patch },
        }),
        400,
        "VALIDATION_ERROR",
      );
    }
    for (const { color, icon } of invalid) {
      const constraint = color ? "Project_color_check" : "Project_icon_check";
      await expect(db.$executeRaw`
        UPDATE "Project" SET color = ${color ?? null}, icon = ${icon ?? null}
        WHERE "workspaceId" = ${owner.workspaceId}::uuid AND id = ${id}::uuid
      `).rejects.toMatchObject({
        meta: {
          driverAdapterError: {
            cause: { code: "23514", message: expect.stringContaining(constraint) },
          },
        },
      });
    }
  });

  it("allows only the current Team Owner to edit and shows saved values to current members", async () => {
    const personal = await personalOwner();
    const other = await personalOwner("member@example.com");
    const workspaceId = await createTeamWorkspace(db, personal.userId);
    const owner = { ...personal, workspaceId };
    const member = { ...other, workspaceId };
    const { id } = await expectProject(await create(owner), 201);
    const mark = { color: "blue", icon: "folders" } as const;
    await expectError(await update({ ...owner, cookie: "" }, id, 0, mark), 401, "UNAUTHENTICATED");
    await expectError(await update(other, id, 0, mark), 404, "NOT_FOUND");
    const membership = await db.workspaceMember.create({
      data: { workspaceId, userId: other.userId, role: "MEMBER" },
    });
    await expectError(await update(member, id, 0, mark), 403, "FORBIDDEN");
    await expectProject(await update(owner, id, 0, mark), 200);
    expect(await (await projectRequest(listProjects, member)).json()).toMatchObject({
      data: [{ id, ...mark }],
    });
    expect(
      await expectProject(await projectRequest(getProject, member, { projectId: id }), 200),
    ).toMatchObject({ id, ...mark });
    const transfer = await apiRequest(transferOwnership, `/workspaces/${workspaceId}/members`, {
      method: "PATCH",
      params: { id: workspaceId },
      cookie: owner.cookie,
      headers: { origin: BASE_URL, "content-type": "application/json" },
      body: JSON.stringify({
        userId: other.userId,
        membershipVersion: membership.membershipVersion,
      }),
    });
    expect(transfer.status).toBe(200);
    await expectError(await update(owner, id, 1, { color: null }), 403, "FORBIDDEN");
    await expectProject(await update(member, id, 1, { color: null }), 200);
    await db.workspaceMember.delete({
      where: { workspaceId_userId: { workspaceId, userId: owner.userId } },
    });
    await expectError(await update(owner, id, 2, mark), 404, "WORKSPACE_NOT_FOUND");
    await expectError(
      await projectRequest(getProject, owner, { projectId: id }),
      404,
      "WORKSPACE_NOT_FOUND",
    );
  });

  it("accepts only one concurrent mark edit at the same revision", async () => {
    const owner = await personalOwner();
    const { id } = await expectProject(await create(owner), 201);
    const results = await Promise.all([
      update(owner, id, 0, { color: "sky" }),
      update(owner, id, 0, { icon: "bug" }),
    ]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 409]);
    const saved = await expectProject(
      results.find((response) => response.ok)!,
      200,
    );
    expect(await db.project.findUnique({ where: { id } })).toMatchObject({ ...saved, revision: 1 });
  });
});

describe("project budgets", () => {
  it.each(["PERSONAL", "TEAM"] as const)(
    "sets, reads, changes, and clears a %s budget",
    async (type) => {
      const personal = await personalOwner();
      const owner =
        type === "PERSONAL"
          ? personal
          : {
              ...personal,
              workspaceId: await createTeamWorkspace(db, personal.userId),
            };
      const project = await expectProject(await create(owner), 201);
      const detail = async () =>
        expectProject(await projectRequest(getProject, owner, { projectId: project.id }), 200);
      expect((await detail()).budget).toBeNull();

      const budget = { amount: "999999999999999.99", currency: "EUR" };
      expect(
        await expectProject(await update(owner, project.id, 0, { budget }), 200),
      ).toMatchObject({ revision: 1 });
      expect((await detail()).budget).toEqual(budget);
      expect(
        await expectProject(await update(owner, project.id, 1, { budget }), 200),
      ).toMatchObject({ revision: 1 });
      expect(
        await expectProject(await update(owner, project.id, 1, { name: "Renamed" }), 200),
      ).toMatchObject({ revision: 2 });
      expect(await expectProject(await rate(owner, project.id, 2, "50", "USD"), 200)).toMatchObject(
        { revision: 3 },
      );
      expect((await detail()).budget).toEqual(budget);
      await expectError(await update(owner, project.id, 1, { budget: null }), 409, "CONFLICT");

      const changed = { amount: "80000", currency: "JPY" };
      expect(
        await expectProject(await update(owner, project.id, 3, { budget: changed }), 200),
      ).toMatchObject({ revision: 4 });
      expect((await detail()).budget).toEqual(changed);
      await expectProject(await update(owner, project.id, 4, { archive: true }), 200);
      expect((await detail()).budget).toEqual(changed);
      await expectError(await update(owner, project.id, 5, { budget: null }), 409, "CONFLICT");
      await expectProject(await update(owner, project.id, 5, { archive: false }), 200);
      expect((await detail()).budget).toEqual(changed);
      const revision = (await detail()).revision;
      await expectProject(await update(owner, project.id, revision, { budget: null }), 200);
      expect((await detail()).budget).toBeNull();
      expect(
        await db.project.findUnique({
          where: { workspaceId_id: { workspaceId: owner.workspaceId, id: project.id } },
          select: { budgetAmount: true, budgetCurrency: true },
        }),
      ).toEqual({ budgetAmount: null, budgetCurrency: null });
      expect(
        await expectProject(await update(owner, project.id, revision + 1, { budget: null }), 200),
      ).toMatchObject({ revision: revision + 1 });
    },
  );

  it("rejects amounts, currencies, and precision outside the contract", async () => {
    const owner = await personalOwner();
    const { id } = await expectProject(await create(owner), 201);
    for (const budget of [
      { amount: "", currency: "EUR" },
      { amount: "0", currency: "EUR" },
      { amount: "0.00", currency: "EUR" },
      { amount: "-1", currency: "EUR" },
      { amount: "1e2", currency: "EUR" },
      { amount: 1, currency: "EUR" },
      { amount: "1.001", currency: "EUR" },
      { amount: "1.00", currency: "JPY" },
      { amount: "1.01", currency: "KRW" },
      { amount: "1000000000000000", currency: "EUR" },
      { amount: "1", currency: "ZZZ" },
      { amount: "1", currency: "eur" },
      { amount: "1" },
      { currency: "EUR" },
      { amount: null, currency: null },
    ]) {
      await expectError(await update(owner, id, 0, { budget }), 400, "VALIDATION_ERROR");
    }
    expect(
      await expectProject(await projectRequest(getProject, owner, { projectId: id }), 200),
    ).toMatchObject({ revision: 0, budget: null });
  });

  it("omits budgets for members and rejects writes outside current ownership", async () => {
    const personal = await personalOwner();
    const other = await personalOwner("budget-member@example.com");
    const workspaceId = await createTeamWorkspace(db, personal.userId);
    const owner = { ...personal, workspaceId };
    const member = { ...other, workspaceId };
    const { id } = await expectProject(await create(owner), 201);
    const budget = { amount: "25.5", currency: "USD" };
    await expectProject(await update(owner, id, 0, { budget }), 200);
    const detail = (user: Owner) => projectRequest(getProject, user, { projectId: id });

    const anonymous = { ...owner, cookie: "" };
    await expectError(await detail(anonymous), 401, "UNAUTHENTICATED");
    await expectError(await update(anonymous, id, 1, { budget: null }), 401, "UNAUTHENTICATED");
    await expectError(await detail(member), 404, "WORKSPACE_NOT_FOUND");
    await expectError(await update(member, id, 1, { budget: null }), 404, "WORKSPACE_NOT_FOUND");
    await expectError(await detail(other), 404, "NOT_FOUND");
    await expectError(await update(other, id, 1, { budget: null }), 404, "NOT_FOUND");

    const membership = await db.workspaceMember.create({
      data: { workspaceId, userId: other.userId, role: "MEMBER" },
    });
    expect(await expectProject(await detail(member), 200)).not.toHaveProperty("budget");
    const list = await projectRequest(listProjects, member);
    expect(list.status).toBe(200);
    const { data } = await list.json();
    expect(data).toMatchObject([{ id }]);
    expect(data[0]).not.toHaveProperty("budget");
    await expectError(await update(member, id, 1, { budget: null }), 403, "FORBIDDEN");
    expect(await expectProject(await detail(owner), 200)).toMatchObject({
      revision: 1,
      budget: { amount: "25.50", currency: "USD" },
    });

    const transfer = await apiRequest(transferOwnership, `/workspaces/${workspaceId}/members`, {
      method: "PATCH",
      params: { id: workspaceId },
      cookie: owner.cookie,
      headers: { origin: BASE_URL, "content-type": "application/json" },
      body: JSON.stringify({
        userId: other.userId,
        membershipVersion: membership.membershipVersion,
      }),
    });
    expect(transfer.status).toBe(200);
    expect(await expectProject(await detail(owner), 200)).not.toHaveProperty("budget");
    await expectError(await update(owner, id, 1, { budget: null }), 403, "FORBIDDEN");
    expect(await expectProject(await detail(member), 200)).toMatchObject({
      revision: 1,
      budget: { amount: "25.50", currency: "USD" },
    });
    await expectProject(await update(member, id, 1, { budget: null }), 200);
  });

  it("rejects incomplete pairs, nonpositive amounts, and fractional whole-currency budgets in PostgreSQL", async () => {
    const owner = await personalOwner();
    const { id } = await expectProject(await create(owner), 201);
    for (const [amount, currency, constraint] of [
      ["10", null, "Project_budget_pair_check"],
      [null, "EUR", "Project_budget_pair_check"],
      ["0", "EUR", "Project_budget_amount_check"],
      ["-1", "EUR", "Project_budget_amount_check"],
      ["NaN", "EUR", "Project_budget_amount_check"],
      ["1.01", "JPY", "Project_budget_minor_units_check"],
    ] as const) {
      await expect(db.$executeRaw`
        UPDATE "Project"
        SET "budgetAmount" = ${amount}::numeric, "budgetCurrency" = ${currency}::"ProjectCurrency"
        WHERE "workspaceId" = ${owner.workspaceId}::uuid AND id = ${id}::uuid
      `).rejects.toMatchObject({
        code: "P2010",
        meta: {
          driverAdapterError: {
            cause: { code: "23514", message: expect.stringContaining(constraint) },
          },
        },
      });
    }
  });
});
