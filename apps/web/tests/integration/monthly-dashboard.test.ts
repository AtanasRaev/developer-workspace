import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as changeTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import * as calendar from "@/modules/time-tracking/calendar-dates";
import { getMonthlyDashboard } from "@/modules/time-tracking/monthly-dashboard";
import { monthlyDashboardSql } from "@/modules/time-tracking/summary-query";
import { requireAuth } from "@/modules/workspaces/authorization";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { cookieHeaders, createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
const second = 1_000;
const { resolveCalendarMonth } = calendar;

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

async function owner(email = "monthly-owner@example.com") {
  const { userId, cookie } = await createSignedInUser(db, email);
  const principal = await requireAuth(cookieHeaders(cookie));
  const workspace = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  return { workspaceId: workspace.id, principal, cookie };
}

function project(workspaceId: string, name: string) {
  return db.project.create({ data: { workspaceId, name, creationKey: randomUUID() } });
}

type Project = Awaited<ReturnType<typeof project>>;
type Price = { startsAt: Date; endsAt: Date } & (
  | { currency: "EUR" | "JPY"; rateAmount: number; rateRevision: number }
  | { currency: null; rateAmount: null; rateRevision: null }
);

function save(project: Project, startsAt: Date, endsAt: Date, prices?: Price[]) {
  return db.timeEntry.create({
    data: {
      workspaceId: project.workspaceId,
      projectId: project.id,
      creationKey: randomUUID(),
      startsAt,
      endsAt,
      ...(prices ? { billable: true, priceSegments: { create: prices } } : {}),
    },
  });
}

function at(instant: Date, seconds: number) {
  return new Date(instant.getTime() + seconds * second);
}

async function databaseNow() {
  const [row] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  if (!row) throw new Error("Missing test database time.");
  return row.now;
}

async function utcMonth(now: Date) {
  const {
    ranges: [month],
  } = await resolveCalendarMonth(now, "UTC");
  if (!month) throw new Error("Missing UTC month.");
  return month;
}

describe("monthly dashboard", () => {
  it("retries when the database snapshot has advanced to the next month", async () => {
    const { principal } = await owner();
    const month = await utcMonth(await databaseNow());
    const previous = await resolveCalendarMonth(at(month.start, -1), "UTC");
    const resolve = vi.spyOn(calendar, "resolveCalendarMonth").mockResolvedValueOnce(previous);
    try {
      const refreshed = await getMonthlyDashboard(principal);
      const resolved = await resolveCalendarMonth(refreshed.sampledAt, "UTC");
      expect(refreshed.month).toBe(resolved.startDate.slice(0, -3));
      expect(resolve).toHaveBeenCalledTimes(2); // Resolve the previous month, then retry.
    } finally {
      resolve.mockRestore();
    }
  });
  it("requires ownership and ignores another Personal workspace and the owner's Team", async () => {
    const alice = await owner();
    const bob = await owner("monthly-other@example.com");
    await db.workspaceMember.create({
      data: { workspaceId: alice.workspaceId, userId: bob.principal.userId, role: "OWNER" },
    });
    const teamId = await createTeamWorkspace(db, alice.principal.userId);
    const [foreign, team] = await Promise.all([
      project(bob.workspaceId, "Other workspace"),
      project(teamId, "Team workspace"),
    ]);
    const now = await databaseNow();
    const month = await utcMonth(now);
    await save(foreign, month.start, at(month.start, 5));
    await save(team, month.start, at(month.start, 10));
    await db.userPreferences.update({
      where: { userId: alice.principal.userId },
      data: { timezone: "invalid/month-zone" },
    });
    expect(await getMonthlyDashboard(alice.principal)).toMatchObject({
      workspaceId: alice.workspaceId,
      timeZone: "UTC",
      timeZoneFallback: true,
      durationSeconds: 0,
      earnings: { billableSeconds: 0, noRateSeconds: 0, amounts: [] },
      timer: null,
    });
    expect(await getMonthlyDashboard(bob.principal)).toMatchObject({
      workspaceId: bob.workspaceId,
      durationSeconds: 5,
    });
    await db.workspaceMember.update({
      where: {
        workspaceId_userId: { workspaceId: alice.workspaceId, userId: alice.principal.userId },
      },
      data: { role: "ADMIN" },
    });
    await expect(getMonthlyDashboard(alice.principal)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("clips archived entries and saved prices, then rounds the sum once per currency", async () => {
    const { workspaceId, principal } = await owner();
    const archived = await project(workspaceId, "Archived project");
    const month = await utcMonth(await databaseNow());
    // Two priced fragments each contribute one third of a cent. Together they round to one cent.
    const boundary = month.start;
    await save(archived, at(boundary, -10), at(boundary, 2), [
      {
        startsAt: at(boundary, -10),
        endsAt: at(boundary, 1),
        currency: "EUR",
        rateAmount: 12,
        rateRevision: 1,
      },
      {
        startsAt: at(boundary, 1),
        endsAt: at(boundary, 2),
        currency: null,
        rateAmount: null,
        rateRevision: null,
      },
    ]);
    await save(archived, at(boundary, 2), at(boundary, 4), [
      {
        startsAt: at(boundary, 2),
        endsAt: at(boundary, 3),
        currency: "EUR",
        rateAmount: 12,
        rateRevision: 1,
      },
      {
        startsAt: at(boundary, 3),
        endsAt: at(boundary, 4),
        currency: "JPY",
        rateAmount: 0,
        rateRevision: 2,
      },
    ]);
    await save(archived, at(boundary, 4), at(boundary, 5));
    await save(archived, at(month.end, -1), at(month.end, 99));
    await save(archived, at(month.end, 99), at(month.end, 100));
    await db.projectRate.create({
      data: {
        workspaceId,
        projectId: archived.id,
        amount: 500,
        currency: "EUR",
        revision: 3,
        effectiveAt: boundary,
      },
    });
    await db.project.update({
      where: { id: archived.id },
      data: { archivedAt: await databaseNow() },
    });
    expect(await getMonthlyDashboard(principal)).toMatchObject({
      durationSeconds: 6,
      earnings: {
        billableSeconds: 4,
        noRateSeconds: 1,
        amounts: [
          { currency: "EUR", amount: "0.01" },
          { currency: "JPY", amount: "0" },
        ],
      },
    });
    expect(await db.timeEntry.count()).toBe(5);
    expect(await db.timeEntryPriceSegment.count()).toBe(4);
  });

  it("counts the two November spans once each when a historical clock change returns to October", async () => {
    const { workspaceId } = await owner();
    const item = await project(workspaceId, "Historical entries");
    const startsAt = new Date("2009-11-01T02:29:59Z");
    const endsAt = new Date("2009-11-01T03:30:01Z");
    await save(item, startsAt, endsAt, [
      { startsAt, endsAt, currency: "EUR", rateAmount: 3600, rateRevision: 1 },
    ]);
    const november = await resolveCalendarMonth(endsAt, "America/St_Johns");
    const october = await resolveCalendarMonth(startsAt, "America/St_Johns");
    for (const [month, seconds] of [
      [november, 61],
      [october, 3541],
    ] as const) {
      const [row] = await db.$queryRaw<object[]>(monthlyDashboardSql(workspaceId, month.ranges));
      expect(row).toEqual({
        durationSeconds: seconds,
        earnings: [{ currency: "EUR", seconds, rateUnitsSeconds: String(seconds * 36_000_000) }],
      });
    }
  });

  it("reports a running or paused project separately and never combines a stopped timer with its saved work", async () => {
    const { workspaceId, principal, cookie } = await owner();
    const item = await project(workspaceId, "Current project");
    const now = await databaseNow();
    const currentUtc = await utcMonth(now);
    // Keep the saved work and both snapshots in the same local month, even near UTC rollover.
    const nearMonthEdge =
      now.getTime() - currentUtc.start.getTime() < 60_000 ||
      currentUtc.end.getTime() - now.getTime() < 60_000;
    const zone = nearMonthEdge ? "-12:00" : "UTC";
    await db.userPreferences.update({
      where: { userId: principal.userId },
      data: { timezone: zone },
    });
    const before = new Date(Math.floor(now.getTime() / second) * second - 45 * second);
    const end = at(before, 30);
    await db.projectTimer.create({
      data: {
        workspaceId,
        projectId: item.id,
        revision: 2,
        lastTransitionAt: before,
        runningSince: before,
      },
    });
    await db.projectTimerRequest.create({
      data: {
        workspaceId: workspaceId,
        projectId: item.id,
        requestKey: randomUUID(),
        inputRevision: 0,
        action: "start",
      },
    });
    const expectedTimer = { projectId: item.id, projectName: item.name };
    expect(await getMonthlyDashboard(principal)).toMatchObject({
      durationSeconds: 0,
      timer: { ...expectedTimer, projectColor: null, projectIcon: null, state: "RUNNING" },
    });
    await db.project.update({ where: { id: item.id }, data: { color: "mint", icon: "orbit" } });
    await db.projectTimer.update({
      where: { workspaceId },
      data: {
        revision: 3,
        runningSince: null,
        lastTransitionAt: end,
        segments: { create: { startsAt: before, endsAt: end } },
      },
    });
    expect(await getMonthlyDashboard(principal)).toMatchObject({
      durationSeconds: 0,
      timer: { ...expectedTimer, projectColor: "mint", projectIcon: "orbit", state: "PAUSED" },
    });
    const stop = () =>
      apiRequest(changeTimer, `/workspaces/${workspaceId}/timer`, {
        cookie,
        method: "PATCH",
        params: { id: workspaceId },
        headers: { origin: BASE_URL, "content-type": "application/json" },
        body: JSON.stringify({
          action: "stop",
          revision: 3,
          requestKey: randomUUID(),
          billable: true,
        }),
      });
    // Commit a real stop after the totals query, before the reader accesses the timer row.
    const runTransaction = db.$transaction.bind(db);
    const transactionSpy = vi.spyOn(db, "$transaction").mockImplementationOnce((read, options) => {
      if (typeof read !== "function") throw new Error("Expected a read transaction.");
      return runTransaction(async (transaction) => {
        const snapshot = new Proxy(transaction, {
          get(target, key, receiver) {
            if (key !== "$queryRaw") return Reflect.get(target, key, receiver);
            return async (query: Prisma.Sql | TemplateStringsArray, ...values: unknown[]) => {
              const result = await target.$queryRaw(query, ...values);
              if ("sql" in query) {
                expect((await stop()).status).toBe(200);
              }
              return result;
            };
          },
        });
        return read(snapshot);
      }, options);
    });
    try {
      expect(await getMonthlyDashboard(principal)).toMatchObject({
        durationSeconds: 0,
        earnings: { billableSeconds: 0 },
        timer: { state: "PAUSED" },
      });
    } finally {
      transactionSpy.mockRestore();
    }
    expect(await getMonthlyDashboard(principal)).toMatchObject({
      durationSeconds: 30,
      earnings: { billableSeconds: 30, noRateSeconds: 30 },
      timer: null,
    });
  });
});
