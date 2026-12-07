import { randomUUID } from "node:crypto";
import { ErrorResponse, TimeEntryItem, TimeSummary } from "@devws/contracts";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PATCH as correctEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import { POST as createEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { GET as getSummary } from "@/app/api/v1/workspaces/[id]/time-summary/route";
import { PATCH as changeTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import type { ProjectCurrency } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const writeHeaders = { origin: BASE_URL, "content-type": "application/json" };

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

async function personalOwner(timezone = "UTC", email = "earnings-owner@example.com") {
  const { userId, cookie } = await createSignedInUser(db, email);
  const { id: workspaceId } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  await db.userPreferences.update({ where: { userId }, data: { timezone } });
  return { userId, workspaceId, cookie };
}

type Owner = Awaited<ReturnType<typeof personalOwner>>;

function project({ workspaceId }: Owner, name: string) {
  return db.project.create({ data: { workspaceId, name, creationKey: randomUUID() } });
}

async function setRate(
  { workspaceId }: Owner,
  projectId: string,
  revision: number,
  effectiveAt: string,
  amount: string,
  currency: ProjectCurrency,
) {
  await db.projectRate.create({
    data: {
      workspaceId,
      projectId,
      revision,
      effectiveAt: new Date(effectiveAt),
      amount,
      currency,
    },
  });
}

function entryRequest(
  { workspaceId, cookie }: Owner,
  projectId: string,
  body: object,
  entryId?: string,
) {
  const path = `/workspaces/${workspaceId}/projects/${projectId}/time-entries`;
  return apiRequest(entryId ? correctEntry : createEntry, entryId ? `${path}/${entryId}` : path, {
    cookie,
    method: entryId ? "PATCH" : "POST",
    headers: writeHeaders,
    params: { id: workspaceId, projectId, ...(entryId ? { entryId } : {}) },
    body: JSON.stringify(body),
  });
}

async function saveEntry(
  owner: Owner,
  projectId: string,
  startsAt: string,
  endsAt: string,
  billable = true,
) {
  return entryData(
    await entryRequest(owner, projectId, { startsAt, endsAt, billable, creationKey: randomUUID() }),
    201,
  );
}

async function entryData(response: Response, status: number) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body.error)).toBe(status);
  return TimeEntryItem.parse(body.data);
}

function summaryResponse(
  workspaceId: string,
  cookie: string | undefined,
  query: Record<string, string>,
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

async function summary(owner: Owner, query: Record<string, string>) {
  const response = await summaryResponse(owner.workspaceId, owner.cookie, query);
  const body = await response.json();
  expect(response.status, JSON.stringify(body.error)).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return TimeSummary.parse(body.data);
}

async function expectError(response: Response, status: number, code: string, detail?: string) {
  expect(response.status).toBe(status);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe(code);
  if (detail) expect(error.details?.map(({ code }) => code)).toContain(detail);
}

function stopTimer(
  { workspaceId, cookie }: Owner,
  revision: number,
  requestKey: string,
  billable: boolean,
) {
  return apiRequest(changeTimer, `/workspaces/${workspaceId}/timer`, {
    cookie,
    method: "PATCH",
    headers: writeHeaders,
    params: { id: workspaceId },
    body: JSON.stringify({ action: "stop", revision, requestKey, billable }),
  });
}

describe("Personal workspace earnings", () => {
  it("uses saved millisecond boundaries, separates currencies and rounds full totals across cursors", async () => {
    const owner = await personalOwner();
    const [first, second] = await Promise.all([project(owner, "Archive"), project(owner, "Open")]);
    await setRate(owner, first.id, 1, "2024-12-30T00:00:00.500Z", "18", "USD");
    await setRate(owner, first.id, 2, "2024-12-30T00:00:02Z", "3600", "JPY");
    await setRate(owner, first.id, 3, "2024-12-30T00:00:02Z", "0", "JPY");
    await setRate(owner, second.id, 1, "2024-12-29T00:00:00Z", "18", "USD");
    const crossing = await saveEntry(
      owner,
      first.id,
      "2024-12-29T23:59:59Z",
      "2024-12-30T00:00:04Z",
    );
    expect(crossing).toMatchObject({ billable: true, hasMissingRate: true });
    const halfCent = await saveEntry(
      owner,
      second.id,
      "2024-12-30T00:00:04Z",
      "2024-12-30T00:00:05Z",
    );
    expect(halfCent).toMatchObject({ billable: true, hasMissingRate: false });
    expect(
      await saveEntry(owner, second.id, "2024-12-30T00:00:05Z", "2024-12-30T00:00:06Z", false),
    ).toMatchObject({ billable: false, hasMissingRate: false });
    const unreviewed = await db.timeEntry.create({
      data: {
        workspaceId: owner.workspaceId,
        projectId: second.id,
        creationKey: randomUUID(),
        startsAt: new Date("2024-12-31T00:00:00Z"),
        endsAt: new Date("2024-12-31T00:00:01Z"),
      },
    });
    expect(unreviewed.billable).toBeNull();
    await db.project.update({ where: { id: first.id }, data: { archivedAt: new Date() } });

    const query = { date: "2024-12-30", limit: "1" };
    const firstPage = await summary(owner, query);
    expect(firstPage.week.durationSeconds).toBe(7);
    expect(firstPage.selectedDay.durationSeconds).toBe(6);
    const total = {
      billableSeconds: 5,
      noRateSeconds: 1,
      amounts: [
        { currency: "JPY", amount: "0" },
        { currency: "USD", amount: "0.01" },
      ],
    };
    expect(firstPage.week.earnings).toEqual(total);
    expect(firstPage.selectedDay.earnings).toEqual(total);
    expect(firstPage.projects.nextCursor).toBeTruthy();
    expect(firstPage.selectedDay.entries.nextCursor).toBeTruthy();
    const later = await summary(owner, {
      ...query,
      projectCursor: firstPage.projects.nextCursor!,
      entryCursor: firstPage.selectedDay.entries.nextCursor!,
    });
    expect(later.week.earnings).toEqual(total);
    expect(later.selectedDay.earnings).toEqual(total);
    expect([...firstPage.projects.items, ...later.projects.items]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId: first.id,
          projectArchived: true,
          weekEarnings: { ...total, billableSeconds: 4 },
          dayEarnings: { ...total, billableSeconds: 4 },
        }),
        expect.objectContaining({
          projectId: second.id,
          weekEarnings: {
            billableSeconds: 1,
            noRateSeconds: 0,
            amounts: [{ currency: "USD", amount: "0.01" }],
          },
        }),
      ]),
    );
    expect((await summary(owner, { date: "2024-12-29" })).week.earnings).toEqual({
      billableSeconds: 1,
      noRateSeconds: 1,
      amounts: [],
    });
    await expectError(
      await entryRequest(
        owner,
        first.id,
        {
          startsAt: crossing.startsAt,
          endsAt: crossing.endsAt,
          revision: crossing.revision,
          billable: false,
        },
        crossing.id,
      ),
      409,
      "CONFLICT",
    );
  });

  it("preserves overlapping pricing at corrections and rejects stale or duplicate changes", async () => {
    const owner = await personalOwner();
    const { id } = await project(owner, "Corrections");
    const startsAt = "2024-12-30T00:00:00Z";
    const originalEnd = "2024-12-30T01:00:00Z";
    const newEnd = "2024-12-30T02:00:00Z";
    await setRate(owner, id, 1, startsAt, "12", "EUR");
    const payload = { startsAt, endsAt: originalEnd, billable: true, creationKey: randomUUID() };
    const entry = await entryData(await entryRequest(owner, id, payload), 201);
    await expectError(await entryRequest(owner, id, payload), 409, "CONFLICT");
    await setRate(owner, id, 2, originalEnd, "999999999999999.9999", "USD");

    const blank = await entryData(
      await entryRequest(
        owner,
        id,
        {
          startsAt,
          endsAt: newEnd,
          billable: false,
          revision: entry.revision,
        },
        entry.id,
      ),
      200,
    );
    expect(blank).toMatchObject({ billable: false, revision: 1 });
    const query = { date: "2024-12-30" };
    expect((await summary(owner, query)).week.earnings).toEqual({
      billableSeconds: 0,
      noRateSeconds: 0,
      amounts: [],
    });
    const correction = { startsAt, endsAt: newEnd, billable: true, revision: blank.revision };
    const changes = await Promise.all([
      entryRequest(owner, id, correction, entry.id),
      entryRequest(owner, id, correction, entry.id),
    ]);
    const applied = changes.find((response) => response.status === 200)!;
    const stale = changes.find((response) => response.status === 409)!;
    expect(await entryData(applied, 200)).toMatchObject({ billable: true, revision: 2 });
    await expectError(stale, 409, "CONFLICT");
    expect((await summary(owner, query)).week.earnings).toEqual({
      billableSeconds: 7200,
      noRateSeconds: 0,
      amounts: [
        { currency: "EUR", amount: "12.00" },
        { currency: "USD", amount: "1000000000000000.00" },
      ],
    });
    expect(await db.timeEntry.count()).toBe(1);
    expect(await db.timeEntryPriceSegment.count()).toBe(2);

    const trimmed = await entryData(
      await entryRequest(
        owner,
        id,
        {
          startsAt: originalEnd,
          endsAt: newEnd,
          revision: 2,
        },
        entry.id,
      ),
      200,
    );
    expect(trimmed).toMatchObject({ billable: true, revision: 3 });
    expect((await summary(owner, query)).week.earnings).toEqual({
      billableSeconds: 3600,
      noRateSeconds: 0,
      amounts: [{ currency: "USD", amount: "1000000000000000.00" }],
    });
    expect(await db.timeEntryPriceSegment.count()).toBe(1);
  });

  it("requires the actual owner and divides priced elapsed time at disjoint local boundaries", async () => {
    const owner = await personalOwner("America/St_Johns");
    const outsider = await personalOwner("UTC", "other-earnings@example.com");
    const { id } = await project(owner, "Repeated local date");
    await db.workspaceMember.create({
      data: { workspaceId: owner.workspaceId, userId: outsider.userId, role: "OWNER" },
    });
    await setRate(owner, id, 1, "1988-10-28T00:00:00Z", "3600", "USD");
    const entry = await saveEntry(owner, id, "1988-10-30T01:29:59Z", "1988-10-30T03:30:01Z");
    await expectError(
      await summaryResponse(owner.workspaceId, undefined, {}),
      401,
      "UNAUTHENTICATED",
    );
    await expectError(
      await summaryResponse(owner.workspaceId, outsider.cookie, {}),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    await expectError(
      await entryRequest(
        { ...owner, cookie: outsider.cookie },
        id,
        {
          startsAt: entry.startsAt,
          endsAt: entry.endsAt,
          revision: 0,
          billable: false,
        },
        entry.id,
      ),
      404,
      "WORKSPACE_NOT_FOUND",
    );
    const saturday = await summary(owner, { date: "1988-10-29" });
    const sunday = await summary(owner, { date: "1988-10-30" });
    expect(saturday.week.earnings.billableSeconds).toBe(7202);
    expect(saturday.selectedDay.earnings).toEqual({
      billableSeconds: 7141,
      noRateSeconds: 0,
      amounts: [{ currency: "USD", amount: "7141.00" }],
    });
    expect(sunday.selectedDay.earnings).toEqual({
      billableSeconds: 61,
      noRateSeconds: 0,
      amounts: [{ currency: "USD", amount: "61.00" }],
    });
  });

  it("prices timer work only after stop and makes retries safe for the saved billing choice", async () => {
    const owner = await personalOwner();
    const { id: projectId } = await project(owner, "Timer");
    const { workspaceId } = owner;
    await setRate(owner, projectId, 1, "2025-01-05T00:00:00Z", "36", "USD");
    await db.projectTimer.create({
      data: {
        workspaceId,
        projectId,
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
        workspaceId: workspaceId,
        projectId: projectId,
        requestKey: randomUUID(),
        inputRevision: 0,
        action: "start",
      },
    });
    const query = { date: "2025-01-06" };
    expect((await summary(owner, query)).week.earnings.billableSeconds).toBe(0);
    const key = randomUUID();
    const [stopped, retry] = await Promise.all([
      stopTimer(owner, 4, key, true),
      stopTimer(owner, 4, key, true),
    ]);
    expect(stopped.status).toBe(200);
    expect(retry.status).toBe(200);
    await expectError(await stopTimer(owner, 4, key, false), 409, "CONFLICT", "timer_request_key");
    expect(await db.timeEntry.count({ where: { workspaceId, billable: true } })).toBe(2);
    expect(await db.timeEntryPriceSegment.count()).toBe(2);
    expect((await summary(owner, query)).week.earnings).toEqual({
      billableSeconds: 6,
      noRateSeconds: 0,
      amounts: [{ currency: "USD", amount: "0.06" }],
    });

    await db.projectTimer.update({
      where: { workspaceId },
      data: { projectId, revision: 6, lastTransitionAt: new Date("2025-01-06T00:03:00Z") },
    });
    expect((await stopTimer(owner, 6, randomUUID(), true)).status).toBe(200);
    expect(await db.timeEntry.count()).toBe(2);
    expect(await db.timeEntryPriceSegment.count()).toBe(2);
  });
});
