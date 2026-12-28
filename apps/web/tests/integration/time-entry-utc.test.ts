import { randomUUID } from "node:crypto";
import { DevelopmentCostReport, TimeEntryItem } from "@devws/contracts";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GET as ready } from "@/app/api/v1/ready/route";
import { GET as report } from "@/app/api/v1/workspaces/[id]/development-cost-report/route";
import { GET as readEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/[entryId]/route";
import { POST as createEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { GET as csv } from "@/app/api/v1/workspaces/[id]/timesheet.csv/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { inDatabaseTimeZone } from "../setup/database-time-zone";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const csvHeader = "Project,Work date (UTC),Duration (seconds),Billable\r\n";

beforeAll(() => {
  vi.stubEnv("TZ", "America/Los_Angeles");
  vi.stubEnv("PGOPTIONS", "-c timezone=America/Los_Angeles");
  expect(new Date("2025-01-02T00:00:00Z").getTimezoneOffset()).toBe(480);
});
beforeEach(() => resetTestDatabase(db));
afterAll(async () => {
  await db.$disconnect();
  vi.unstubAllEnvs();
});

it.each([
  {
    boundary: "UTC midnight",
    startsAt: "2025-01-02T23:59:00Z",
    endsAt: "2025-01-03T00:01:00Z",
    durationSeconds: 120,
    excludedDay: "2025-01-03",
  },
  {
    boundary: "the US daylight saving time change",
    startsAt: "2025-03-09T01:30:00Z",
    endsAt: "2025-03-09T03:30:00Z",
    durationSeconds: 7200,
    excludedDay: "2025-03-08",
  },
])("preserves the UTC instants across $boundary", async (testCase) => {
  const { startsAt, endsAt, durationSeconds, excludedDay } = testCase;
  const { userId, cookie } = await createSignedInUser(db, "owner@example.com");
  const { id } = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  const { id: projectId } = await db.project.create({
    data: { workspaceId: id, name: "Synthetic project", creationKey: randomUUID() },
  });
  const workspace = `/workspaces/${id}`;
  const entries = `${workspace}/projects/${projectId}/time-entries`;
  const created = await apiRequest(createEntry, entries, {
    method: "POST",
    cookie,
    params: { id, projectId },
    headers: { origin: BASE_URL, "content-type": "application/json" },
    body: JSON.stringify({ startsAt, endsAt, creationKey: randomUUID() }),
  });
  expect(created.status).toBe(201);
  const entry = TimeEntryItem.parse((await created.json()).data);
  expect(entry).toMatchObject({ startsAt, endsAt, durationSeconds });

  const read = await apiRequest(readEntry, `${entries}/${entry.id}`, {
    cookie,
    params: { id, projectId, entryId: entry.id },
  });
  expect(read.status).toBe(200);
  expect(TimeEntryItem.parse((await read.json()).data)).toEqual({ ...entry, invoice: null });

  const [stored] = await db.$queryRaw<{ startEpoch: number; endEpoch: number }[]>`
    SELECT extract(epoch FROM "startsAt")::float8 AS "startEpoch",
           extract(epoch FROM "endsAt")::float8 AS "endEpoch"
    FROM "TimeEntry" WHERE id = ${entry.id}::uuid
  `;
  expect(stored).toEqual({
    startEpoch: Date.parse(startsAt) / 1000,
    endEpoch: Date.parse(endsAt) / 1000,
  });

  const workDate = startsAt.slice(0, 10);
  for (const date of [workDate, excludedDay]) {
    const query = `start=${date}&end=${date}`;
    const downloaded = await apiRequest(csv, `${workspace}/timesheet.csv?${query}`, {
      cookie,
      params: { id },
    });
    expect(downloaded.status).toBe(200);
    expect(await downloaded.text()).toBe(
      csvHeader +
        (date === workDate ? `"Synthetic project",${workDate},${durationSeconds},false\r\n` : ""),
    );
    const reported = await apiRequest(report, `${workspace}/development-cost-report?${query}`, {
      cookie,
      params: { id },
    });
    expect(reported.status).toBe(200);
    expect(DevelopmentCostReport.parse((await reported.json()).data).projects).toEqual(
      date === workDate
        ? [expect.objectContaining({ projectId, trackedSeconds: durationSeconds })]
        : [],
    );
  }
});

it("returns 503 when PostgreSQL answers in a non-UTC time zone", async () => {
  const response = await inDatabaseTimeZone("America/Los_Angeles", () =>
    apiRequest(ready, "/ready"),
  );
  expect(response.status).toBe(503);
  expect((await response.json()).error.code).toBe("SERVICE_UNAVAILABLE");
  expect((await apiRequest(ready, "/ready")).status).toBe(200);
});
