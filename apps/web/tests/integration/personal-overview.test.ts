import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PATCH as changeTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { getProjectTimer } from "@/modules/time-tracking/timer";
import { getDb } from "@/lib/db";
import * as calendar from "@/modules/time-tracking/calendar-dates";
import { getDailyWork } from "@/modules/time-tracking/daily-work";
import { getFinanceHistory } from "@/modules/finance/finance-history";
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

async function read(
  principal: Awaited<ReturnType<typeof requireAuth>>,
  id: string,
  zone = "UTC",
  now = new Date(),
) {
  const { startDate } = await resolveCalendarMonth(now, zone);
  const end = new Date(startDate);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const dates = { from: startDate, to: end.toISOString().slice(0, 10) };
  const work = await getDailyWork(principal, id, dates);
  const finance = await getFinanceHistory(principal, id, { ...dates, interval: "month" });
  const timer = await getProjectTimer(principal, id);
  expect(work.timeZone).toBe(finance.timeZone);
  expect(work.timeZoneFallback).toBe(finance.timeZoneFallback);
  return {
    timeZone: work.timeZone,
    timeZoneFallback: work.timeZoneFallback,
    durationSeconds: work.totals.reduce((sum, d) => sum + d.seconds, 0),
    earnings: {
      billableSeconds: work.totals.reduce((sum, d) => sum + d.billableSeconds!, 0),
      noRateSeconds: finance.periods[0]!.noRateSeconds,
      amounts: finance.series.map((row) => ({
        currency: row.currency,
        amount: row.totals.estimated,
      })),
    },
    timer,
  };
}

describe("Personal overview reads", () => {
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
    expect(await read(alice.principal, alice.workspaceId)).toMatchObject({
      timeZone: "UTC",
      timeZoneFallback: true,
      durationSeconds: 0,
      earnings: { billableSeconds: 0, noRateSeconds: 0, amounts: [] },
      timer: { state: "idle" },
    });
    expect(await read(bob.principal, bob.workspaceId)).toMatchObject({
      durationSeconds: 5,
    });
    await db.workspaceMember.update({
      where: {
        workspaceId_userId: { workspaceId: alice.workspaceId, userId: alice.principal.userId },
      },
      data: { role: "ADMIN" },
    });
    await expect(read(alice.principal, alice.workspaceId)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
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
    expect(await read(principal, workspaceId)).toMatchObject({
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

  it("uses the first midnight when the local month starts twice", async () => {
    const { workspaceId, principal } = await owner();
    const zone = "America/St_Johns";
    await db.userPreferences.update({
      where: { userId: principal.userId },
      data: { timezone: zone },
    });
    const item = await project(workspaceId, "Historical entries");
    const startsAt = new Date("2009-11-01T02:29:59Z");
    const endsAt = new Date("2009-11-01T03:30:01Z");
    await save(item, startsAt, endsAt, [
      { startsAt, endsAt, currency: "EUR", rateAmount: 3600, rateRevision: 1 },
    ]);
    for (const [now, seconds] of [
      [endsAt, 3601],
      [startsAt, 1],
    ] as const) {
      expect(await read(principal, workspaceId, zone, now)).toMatchObject({
        durationSeconds: seconds,
        earnings: {
          billableSeconds: seconds,
          amounts: [{ currency: "EUR", amount: seconds.toFixed(2) }],
        },
      });
    }
  });
  it("excludes the running and paused timer and counts saved work once on the next read", async () => {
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
    expect(await read(principal, workspaceId, zone, now)).toMatchObject({
      durationSeconds: 0,
      timer: { ...expectedTimer, projectColor: null, projectIcon: null, state: "running" },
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
    expect(await read(principal, workspaceId, zone, now)).toMatchObject({
      durationSeconds: 0,
      timer: { ...expectedTimer, projectColor: "mint", projectIcon: "orbit", state: "paused" },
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
    expect((await stop()).status).toBe(200);
    expect(await read(principal, workspaceId, zone, now)).toMatchObject({
      durationSeconds: 30,
      earnings: { billableSeconds: 30, noRateSeconds: 30 },
      timer: { state: "idle" },
    });
  });
});
