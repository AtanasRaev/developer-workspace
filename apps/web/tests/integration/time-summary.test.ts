import { randomUUID } from "node:crypto";
import { ErrorResponse, TimeEntryItem, TimeSummary } from "@devws/contracts";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PATCH as correctEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import { POST as createEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { GET as getSummary } from "@/app/api/v1/workspaces/[id]/time-summary/route";
import { PATCH as changeTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const editHeaders = { origin: BASE_URL, "content-type": "application/json" };

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

async function personalOwner(timezone = "UTC", email = "owner@example.com") {
  const { userId, cookie } = await createSignedInUser(db, email);
  const { id: workspaceId } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  await db.userPreferences.update({ where: { userId }, data: { timezone } });
  return { userId, cookie, workspaceId };
}

type Owner = Awaited<ReturnType<typeof personalOwner>>;

function makeProject({ workspaceId }: Owner, name = "Synthetic project") {
  return db.project.create({ data: { workspaceId, name, creationKey: randomUUID() } });
}

function summaryResponse(
  { cookie, workspaceId }: { cookie?: string; workspaceId: string },
  query: Record<string, string> = {},
) {
  return apiRequest(
    getSummary,
    `/workspaces/${workspaceId}/time-summary?${new URLSearchParams(query)}`,
    {
      cookie,
      params: { id: workspaceId },
    },
  );
}

async function summary(owner: Owner, query: Record<string, string> = {}) {
  const response = await summaryResponse(owner, query);
  const body = await response.json();
  expect(response.status, JSON.stringify(body.error)).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return TimeSummary.parse(body.data);
}

async function expectError(response: Response, status: number, code: string, field?: string) {
  expect(response.status).toBe(status);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe(code);
  expect(error.requestId).toBe(response.headers.get("x-request-id"));
  if (field) expect(error.details).toEqual([{ path: [field], code: "invalid_cursor" }]);
}

async function saveEntry(
  { cookie, workspaceId }: Owner,
  projectId: string,
  startsAt: string,
  endsAt: string,
  entryId?: string,
) {
  const collection = `/workspaces/${workspaceId}/projects/${projectId}/time-entries`;
  const response = await apiRequest(
    entryId ? correctEntry : createEntry,
    entryId ? `${collection}/${entryId}` : collection,
    {
      method: entryId ? "PATCH" : "POST",
      cookie,
      headers: editHeaders,
      params: { id: workspaceId, projectId, ...(entryId ? { entryId } : {}) },
      body: JSON.stringify({
        startsAt,
        endsAt,
        ...(entryId ? { revision: 0 } : { creationKey: randomUUID() }),
      }),
    },
  );
  const body = await response.json();
  expect(response.status, JSON.stringify(body.error)).toBe(entryId ? 200 : 201);
  return TimeEntryItem.parse(body.data);
}

describe("Personal workspace Time summary", () => {
  it("allows only the actual Personal workspace owner and validates the date and limit", async () => {
    const owner = await personalOwner();
    const outsider = await personalOwner("UTC", "other@example.com");
    await expectError(
      await summaryResponse({ workspaceId: owner.workspaceId }),
      401,
      "UNAUTHENTICATED",
    );
    await expectError(
      await summaryResponse({ ...outsider, workspaceId: owner.workspaceId }),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    await db.workspaceMember.create({
      data: { workspaceId: owner.workspaceId, userId: outsider.userId, role: "VIEWER" },
    });
    await expectError(
      await summaryResponse({ ...outsider, workspaceId: owner.workspaceId }),
      403,
      "FORBIDDEN",
    );
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: owner.workspaceId, userId: outsider.userId } },
      data: { role: "OWNER" },
    });
    await expectError(
      await summaryResponse({ ...outsider, workspaceId: owner.workspaceId }),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    await expectError(
      await summaryResponse(owner, { date: "2025-02-29" }),
      400,
      "VALIDATION_ERROR",
    );
    await expectError(await summaryResponse(owner, { limit: "101" }), 400, "VALIDATION_ERROR");
    expect(await summary(owner)).toMatchObject({
      week: { durationSeconds: 0 },
      projects: { items: [], nextCursor: null },
      selectedDay: { durationSeconds: 0, entries: { items: [], nextCursor: null } },
    });
  });

  it("keeps all totals across independent pages and includes archived projects with the same name", async () => {
    const owner = await personalOwner();
    const outsider = await personalOwner("UTC", "other@example.com");
    const [first, second, unrelated] = await Promise.all([
      makeProject(owner),
      makeProject(owner),
      makeProject(outsider),
    ]);
    const older = await saveEntry(owner, first.id, "2024-12-29T23:59:58Z", "2024-12-30T00:00:02Z");
    const newer = await saveEntry(owner, second.id, "2024-12-30T00:00:02Z", "2024-12-30T00:00:05Z");
    await saveEntry(owner, first.id, "2024-12-31T02:00:00Z", "2024-12-31T02:00:07Z");
    await saveEntry(outsider, unrelated.id, "2024-12-30T00:00:02Z", "2024-12-30T00:00:05Z");
    await db.project.update({
      where: { id: first.id },
      data: { archivedAt: new Date(), color: "mint", icon: "orbit" },
    });

    const query = { date: "2024-12-30", limit: "1" };
    const page = await summary(owner, query);
    const projectCursor = page.projects.nextCursor!;
    const entryCursor = page.selectedDay.entries.nextCursor!;
    expect(projectCursor).toBeTruthy();
    expect(entryCursor).toBeTruthy();
    expect(page.week).toMatchObject({
      startDate: "2024-12-30",
      endDate: "2025-01-05",
      durationSeconds: 12,
    });
    expect(page.week.days.map(({ durationSeconds }) => durationSeconds)).toEqual([
      5, 7, 0, 0, 0, 0, 0,
    ]);
    expect(page.selectedDay.durationSeconds).toBe(5);
    expect(page.selectedDay.entries.items).toMatchObject([
      { id: newer.id, contributionSeconds: 3, projectColor: null, projectIcon: null },
    ]);
    const entryPage = await summary(owner, { ...query, entryCursor });
    expect(entryPage.week).toEqual(page.week);
    expect(entryPage.projects).toEqual(page.projects);
    expect(entryPage.selectedDay).toMatchObject({
      durationSeconds: 5,
      entries: {
        items: [
          {
            id: older.id,
            projectArchived: true,
            projectColor: "mint",
            projectIcon: "orbit",
            durationSeconds: 4,
            contributionSeconds: 2,
          },
        ],
        nextCursor: null,
      },
    });
    const projectPage = await summary(owner, { ...query, projectCursor });
    expect(projectPage.selectedDay).toEqual(page.selectedDay);
    expect(projectPage.projects.nextCursor).toBeNull();
    expect([...page.projects.items, ...projectPage.projects.items]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId: first.id,
          projectName: first.name,
          projectColor: "mint",
          projectIcon: "orbit",
          projectArchived: true,
          weekSeconds: 9,
          daySeconds: 2,
        }),
        expect.objectContaining({
          projectId: second.id,
          projectName: second.name,
          projectColor: null,
          projectIcon: null,
          projectArchived: false,
          weekSeconds: 3,
          daySeconds: 3,
        }),
      ]),
    );
    const previous = await summary(owner, { date: "2024-12-29" });
    expect(previous.week.durationSeconds).toBe(2);
    expect(previous.selectedDay.entries.items).toMatchObject([
      { id: older.id, contributionSeconds: 2 },
    ]);
    await expectError(
      await summaryResponse(outsider, { ...query, projectCursor }),
      400,
      "VALIDATION_ERROR",
      "projectCursor",
    );
    await expectError(
      await summaryResponse(owner, { date: "2024-12-31", entryCursor }),
      400,
      "VALIDATION_ERROR",
      "entryCursor",
    );
    await expectError(
      await summaryResponse(owner, { ...query, entryCursor: projectCursor }),
      400,
      "VALIDATION_ERROR",
      "entryCursor",
    );
    await db.userPreferences.update({
      where: { userId: owner.userId },
      data: { timezone: "+00:00" },
    });
    await expectError(
      await summaryResponse(owner, { ...query, projectCursor }),
      400,
      "VALIDATION_ERROR",
      "projectCursor",
    );
  });

  it("sums disjoint parts of one local date and updates both dates after a correction", async () => {
    const owner = await personalOwner("America/St_Johns");
    const project = await makeProject(owner);
    const entry = await saveEntry(
      owner,
      project.id,
      "1988-10-30T01:29:59Z",
      "1988-10-30T03:30:01Z",
    );
    const saturday = await summary(owner, { date: "1988-10-29" });
    const sunday = await summary(owner, { date: "1988-10-30" });
    expect(saturday.week.days).toEqual(sunday.week.days);
    expect(saturday.week.durationSeconds).toBe(7202);
    expect(saturday.selectedDay.entries.items).toMatchObject([
      { id: entry.id, contributionSeconds: 7141 },
    ]);
    expect(sunday.selectedDay.entries.items).toMatchObject([
      { id: entry.id, contributionSeconds: 61 },
    ]);

    await saveEntry(owner, project.id, "1988-10-30T01:30:00Z", "1988-10-30T01:31:00Z", entry.id);
    const corrected = await summary(owner, { date: "1988-10-29" });
    expect(corrected.week.days.slice(-2)).toEqual([
      { date: "1988-10-29", durationSeconds: 0 },
      { date: "1988-10-30", durationSeconds: 60 },
    ]);
    expect(corrected.selectedDay.entries.items).toEqual([]);
    expect(corrected.projects.items).toMatchObject([{ weekSeconds: 60, daySeconds: 0 }]);
  });

  it("returns saved instants whose local date is in ISO year zero", async () => {
    const owner = await personalOwner("America/New_York");
    const project = await makeProject(owner);
    const entry = await saveEntry(
      owner,
      project.id,
      "0001-01-01T00:00:00Z",
      "0001-01-01T00:00:01Z",
    );
    const result = await summary(owner, { date: "0000-12-31" });
    expect(result.week).toMatchObject({ previousDate: null, durationSeconds: 1 });
    expect(result.selectedDay.entries.items).toMatchObject([
      { id: entry.id, startsAt: entry.startsAt, endsAt: entry.endsAt, contributionSeconds: 1 },
    ]);
  });

  it("counts reserved intervals of a paused timer only after stop saves its entries", async () => {
    const owner = await personalOwner();
    const project = await makeProject(owner);
    await db.projectTimer.create({
      data: {
        workspaceId: owner.workspaceId,
        projectId: project.id,
        revision: 4,
        lastTransitionAt: new Date("2025-01-06T00:01:04Z"),
        segments: {
          create: [
            {
              startsAt: new Date("2025-01-05T23:59:58Z"),
              endsAt: new Date("2025-01-06T00:00:02Z"),
            },
            {
              startsAt: new Date("2025-01-06T00:01:00Z"),
              endsAt: new Date("2025-01-06T00:01:04Z"),
            },
          ],
        },
      },
    });
    await db.projectTimerRequest.create({
      data: {
        workspaceId: owner.workspaceId,
        projectId: project.id,
        requestKey: randomUUID(),
        inputRevision: 0,
        action: "start",
      },
    });
    const query = { date: "2025-01-06" };
    expect((await summary(owner, query)).week.durationSeconds).toBe(0);
    const stopped = await apiRequest(changeTimer, `/workspaces/${owner.workspaceId}/timer`, {
      method: "PATCH",
      cookie: owner.cookie,
      headers: editHeaders,
      params: { id: owner.workspaceId },
      body: JSON.stringify({ action: "stop", revision: 4, requestKey: randomUUID() }),
    });
    expect(stopped.status).toBe(200);
    const result = await summary(owner, query);
    expect(result.week.durationSeconds).toBe(6);
    expect(
      result.selectedDay.entries.items.map(({ contributionSeconds }) => contributionSeconds),
    ).toEqual([4, 2]);
    expect((await summary(owner, { date: "2025-01-05" })).week.durationSeconds).toBe(2);
  });
});
