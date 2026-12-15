import { randomUUID } from "node:crypto";
import { ErrorResponse } from "@devws/contracts";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PATCH as transferOwnership } from "@/app/api/v1/workspaces/[id]/members/route";
import { POST as createTimeEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { POST as issueToken } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/terminal-tokens/route";
import { GET as download } from "@/app/api/v1/workspaces/[id]/timesheet.csv/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { inDatabaseTimeZone } from "../setup/database-time-zone";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const header = "Project,Work date (UTC),Duration (seconds),Billable\r\n";
const singleDay = "start=2025-01-02&end=2025-01-02";
const jsonHeaders = { origin: BASE_URL, "content-type": "application/json" };

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

async function personalOwner(email = "owner@example.com") {
  const owner = await createSignedInUser(db, email);
  const { id: workspaceId } = await db.workspace.findFirstOrThrow({
    where: { ownerId: owner.userId, type: "PERSONAL" },
  });
  return { ...owner, workspaceId };
}

function request(
  workspaceId: string,
  cookie?: string,
  query = singleDay,
  headers?: Record<string, string>,
) {
  return apiRequest(download, `/workspaces/${workspaceId}/timesheet.csv?${query}`, {
    cookie,
    params: { id: workspaceId },
    headers,
  });
}

function project(workspaceId: string, name: string) {
  return db.project.create({ data: { workspaceId, name, creationKey: randomUUID() } });
}

function save(
  { workspaceId, id: projectId }: { workspaceId: string; id: string },
  start: string,
  end: string,
  fields: { id?: string; timerUserId?: string } = {},
) {
  return db.timeEntry.create({
    data: {
      workspaceId,
      projectId,
      creationKey: randomUUID(),
      startsAt: new Date(start),
      endsAt: new Date(end),
      ...fields,
    },
  });
}

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-disposition")).toBeNull();
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe(code);
  return error;
}

describe("timesheet CSV", () => {
  it("exports saved entries by UTC start with the whole duration and download headers", async () => {
    const owner = await personalOwner();
    const { workspaceId, cookie } = owner;
    await db.userPreferences.update({
      where: { userId: owner.userId },
      data: { timezone: "America/Los_Angeles" },
    });
    const archived = await project(workspaceId, "Archived project");
    const active = await project(workspaceId, "Active project");
    await save(archived, "2025-01-01T23:59:00Z", "2025-01-02T00:00:00Z");
    const billable = await apiRequest(
      createTimeEntry,
      `/workspaces/${workspaceId}/projects/${active.id}/time-entries`,
      {
        method: "POST",
        cookie,
        params: { id: workspaceId, projectId: active.id },
        headers: jsonHeaders,
        body: JSON.stringify({
          startsAt: "2025-01-02T00:00:00Z",
          endsAt: "2025-01-02T00:00:01Z",
          creationKey: randomUUID(),
          billable: true,
        }),
      },
    );
    expect(billable.status).toBe(201);
    await save(archived, "2025-01-02T23:59:00Z", "2025-01-03T00:01:00Z");
    await db.project.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
    await save(active, "2025-01-03T00:00:00Z", "2025-01-03T00:01:00Z");
    const other = await personalOwner("outside@example.com");
    const outside = await project(other.workspaceId, "Outside project");
    await save(outside, "2025-01-02T00:00:00Z", "2025-01-02T00:01:00Z");
    await db.projectTimer.create({
      data: {
        workspaceId,
        projectId: active.id,
        revision: 1,
        runningSince: new Date("2025-01-03T00:02:00Z"),
        lastTransitionAt: new Date("2025-01-03T00:02:00Z"),
      },
    });

    const read = () => request(workspaceId, cookie);
    const response = await inDatabaseTimeZone("UTC", read);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="timesheet-2025-01-02-to-2025-01-02.csv"',
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
    const csv = await response.text();
    expect(csv).toBe(
      header + '"Active project",2025-01-02,1,true\r\n"Archived project",2025-01-02,120,false\r\n',
    );
    const pacific = await inDatabaseTimeZone("America/Los_Angeles", read);
    expect(pacific.status).toBe(200);
    expect(await pacific.text()).toBe(csv);

    const previousDay = await request(workspaceId, cookie, "start=2025-01-01&end=2025-01-01");
    expect(await previousDay.text()).toBe(header + '"Archived project",2025-01-01,60,false\r\n');
    const nextDay = await request(workspaceId, cookie, "start=2025-01-03&end=2025-01-03");
    expect(await nextDay.text()).toBe(header + '"Active project",2025-01-03,60,false\r\n');
    await expectError(await request(workspaceId, other.cookie), 404, "WORKSPACE_NOT_FOUND");
  });

  it("checks current Team ownership and orders tied starts by ID", async () => {
    const owner = await personalOwner();
    const member = await personalOwner("member@example.com");
    const team = await createTeamWorkspace(db, owner.userId, [
      { userId: member.userId, role: "MEMBER" },
    ]);
    const first = await project(team, "First");
    const second = await project(team, "Second");
    const start = "2025-01-02T00:00:00Z";
    await save(second, start, "2025-01-02T00:00:02Z", {
      id: "00000000-0000-4000-8000-000000000002",
      timerUserId: member.userId,
    });
    await save(first, start, "2025-01-02T00:00:01Z", {
      id: "00000000-0000-4000-8000-000000000001",
      timerUserId: owner.userId,
    });
    const expected = header + '"First",2025-01-02,1,false\r\n"Second",2025-01-02,2,false\r\n';
    const before = await request(team, owner.cookie);
    expect(before.status).toBe(200);
    expect(await before.text()).toBe(expected);
    await expectError(await request(team, member.cookie), 403, "FORBIDDEN");

    const { membershipVersion } = await db.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: team, userId: member.userId } },
    });
    const transfer = await apiRequest(transferOwnership, `/workspaces/${team}/members`, {
      method: "PATCH",
      cookie: owner.cookie,
      params: { id: team },
      headers: jsonHeaders,
      body: JSON.stringify({ userId: member.userId, membershipVersion }),
    });
    expect(transfer.status).toBe(200);
    await expectError(await request(team, owner.cookie), 403, "FORBIDDEN");
    const after = await request(team, member.cookie);
    expect(after.status).toBe(200);
    expect(await after.text()).toBe(expected);
  });

  it("requires both the Team owner ID and the OWNER membership role", async () => {
    const owner = await personalOwner();
    const member = await personalOwner("member@example.com");
    const team = await createTeamWorkspace(db, owner.userId, [
      { userId: member.userId, role: "MEMBER" },
    ]);

    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: team, userId: member.userId } },
      data: { role: "OWNER" },
    });
    await expectError(await request(team, member.cookie), 404, "WORKSPACE_NOT_FOUND");

    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: team, userId: owner.userId } },
      data: { role: "MEMBER" },
    });
    await expectError(await request(team, owner.cookie), 403, "FORBIDDEN");
  });

  it("requires a browser session even when the owner has a terminal token", async () => {
    const { workspaceId, cookie } = await personalOwner();
    await expectError(await request(workspaceId, undefined, ""), 401, "UNAUTHENTICATED");

    const { id: projectId } = await project(workspaceId, "Project");
    const token = await apiRequest(
      issueToken,
      `/workspaces/${workspaceId}/projects/${projectId}/terminal-tokens`,
      {
        method: "POST",
        cookie,
        params: { id: workspaceId, projectId },
        headers: jsonHeaders,
        body: JSON.stringify({ control: true }),
      },
    );
    expect(token.status).toBe(201);
    const { data } = await token.json();
    expect(typeof data.token).toBe("string");
    const response = await request(workspaceId, undefined, singleDay, {
      authorization: `Bearer ${data.token}`,
    });
    await expectError(response, 401, "UNAUTHENTICATED");
  });

  it("rejects malformed, duplicate, missing, and reversed dates", async () => {
    const { workspaceId, cookie } = await personalOwner();
    for (const query of [
      "start=2025-02-29&end=2025-03-01",
      "start=0000-01-01&end=0000-01-01",
      "start=2025-01-02T00:00:00Z&end=2025-01-02",
      "start=2025-01-2&end=2025-01-02",
      "start=2025-01-02&end=2025-01-02%0D%0A",
      "start=2025-01-02&start=2025-01-02&end=2025-01-02",
      "start=2025-01-02",
      "start=2025-01-03&end=2025-01-02",
    ]) {
      await expectError(await request(workspaceId, cookie, query), 400, "VALIDATION_ERROR");
    }
  });

  it("returns only headers for empty ranges and counts both dates toward the 366-day limit", async () => {
    const { workspaceId, cookie } = await personalOwner();
    for (const query of [
      "start=2024-01-01&end=2024-12-31",
      "start=0001-01-01&end=0001-01-01",
      "start=9999-12-31&end=9999-12-31",
    ]) {
      const empty = await request(workspaceId, cookie, query);
      expect(empty.status).toBe(200);
      expect(await empty.text()).toBe(header);
    }
    const oversized = await request(workspaceId, cookie, "start=2024-01-01&end=2025-01-01");
    const error = await expectError(oversized, 400, "TIMESHEET_EXPORT_LIMIT");
    expect(error.message).toMatch(/choose a shorter date range/i);
  });

  it("exports exactly 10,000 rows and rejects a larger result", async () => {
    const { workspaceId, cookie } = await personalOwner();
    const { id: projectId } = await project(workspaceId, "Project");
    await db.$executeRaw`
      INSERT INTO "TimeEntry"
        (id, "workspaceId", "projectId", "creationKey", "startsAt", "endsAt", "updatedAt")
      SELECT gen_random_uuid(), ${workspaceId}::uuid, ${projectId}::uuid, gen_random_uuid(),
        start_time, start_time + interval '1 second', now()
      FROM generate_series(
        '2025-01-02T00:00:00Z'::timestamptz, '2025-01-02T02:46:39Z'::timestamptz,
        interval '1 second'
      ) AS start_time
    `;
    const full = await request(workspaceId, cookie);
    expect(full.status).toBe(200);
    expect(await full.text()).toBe(header + '"Project",2025-01-02,1,false\r\n'.repeat(10_000));

    await save({ workspaceId, id: projectId }, "2025-01-02T02:46:40Z", "2025-01-02T02:46:41Z");
    const error = await expectError(
      await request(workspaceId, cookie),
      400,
      "TIMESHEET_EXPORT_LIMIT",
    );
    expect(error.message).toMatch(/choose a shorter date range/i);
  });

  it("inserts formula protection before quoting and preserves commas, quotes, and line breaks", async () => {
    const { workspaceId, cookie } = await personalOwner();
    const names = [
      ['Project, "quoted"\r\nline', '"Project, ""quoted""\r\nline"'],
      ["=1+1", '"\'=1+1"'],
      ["  +1", '"\'  +1"'],
      ["\u0001-1", '"\'\u0001-1"'],
      ["\u200B@SUM(1)", '"\'\u200B@SUM(1)"'],
      ["\tTab", '"\'\tTab"'],
      ["\rCarriage return", '"\'\rCarriage return"'],
      [" \nLine", '"\' \nLine"'],
      ['=1,"x"', '"\'=1,""x"""'],
    ] as const;
    for (const [index, [name]] of names.entries()) {
      const rowProject = await project(workspaceId, name);
      await save(rowProject, `2025-01-02T00:00:0${index}Z`, `2025-01-02T00:00:0${index + 1}Z`);
    }
    const response = await request(workspaceId, cookie);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(
      header + names.map(([, cell]) => `${cell},2025-01-02,1,false\r\n`).join(""),
    );
  });
});
