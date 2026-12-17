import { randomUUID } from "node:crypto";
import { EXPECTED_FEEDBACK_UPDATED_AT_HEADER } from "@devws/contracts/feedback-values";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { GET as unknown } from "@/app/api/v1/[[...path]]/route";
import { GET as personalExport } from "@/app/api/v1/account/export.zip/route";
import { GET as list, OPTIONS as options } from "@/app/api/v1/admin/feedback/route";
import { GET as detail, PATCH as patch } from "@/app/api/v1/admin/feedback/[feedbackId]/route";
import { POST as submit } from "@/app/api/v1/feedback/route";
import { getDb } from "@/lib/db";
import { listOwnFeedback } from "@/modules/feedback/queries";
import { FEEDBACK_PER_MINUTE } from "@/modules/feedback/submit";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { exportFiles } from "../setup/export-zip";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const route = "/admin/feedback";
const headers = { origin: BASE_URL, "content-type": "application/json" };
const input = {
  category: "BUG",
  message: "Submission message fixture",
  pagePath: "/app/private-fixture?discard=1#discard",
};

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

async function setupUsers() {
  const admin = await createSignedInUser(db, "feedback-admin@example.test");
  await db.user.update({ where: { id: admin.userId }, data: { platformRole: "ADMIN" } });
  const user = await createSignedInUser(db, "feedback-user@example.test", "Feedback tester");
  return { admin, user };
}

function post(
  cookie?: string,
  value: unknown = input,
  requestHeaders: Record<string, string> = headers,
) {
  return apiRequest(submit, "/feedback", {
    method: "POST",
    cookie,
    headers: requestHeaders,
    body: JSON.stringify(value),
  });
}

function update(
  feedbackId: string,
  cookie: string | undefined,
  value: unknown,
  requestHeaders: Record<string, string> = headers,
) {
  return apiRequest(patch, `${route}/${feedbackId}`, {
    method: "PATCH",
    cookie,
    headers: requestHeaders,
    params: { feedbackId },
    body: JSON.stringify(value),
  });
}

function updateHeaders(updatedAt: string) {
  return { ...headers, [EXPECTED_FEEDBACK_UPDATED_AT_HEADER]: updatedAt };
}

it("requires a session, exact Origin, bounded JSON and valid input to submit", async () => {
  const { user } = await setupUsers();
  expect((await post()).status).toBe(401);
  expect(
    (await post(undefined, input, { ...headers, authorization: "Bearer fixture" })).status,
  ).toBe(401);
  expect(
    (
      await post(user.cookie, input, {
        origin: "https://example.test",
        "content-type": "application/json",
      })
    ).status,
  ).toBe(403);
  expect((await post(user.cookie, { ...input, message: "a".repeat(33000) })).status).toBe(413);
  for (const value of [
    { ...input, userId: randomUUID() },
    { ...input, category: "INVALID" },
    { ...input, message: "a".repeat(2001) },
    { ...input, message: " " },
    { ...input, pagePath: "https://example.test/app" },
  ]) {
    expect((await post(user.cookie, value)).status).toBe(400);
  }
  expect(await db.feedback.count()).toBe(0);
  expect(await db.rateLimit.count({ where: { key: `feedback|${user.userId}` } })).toBe(0);
});

it("limits each account independently and resets the limit in the next UTC window", async () => {
  const { admin, user } = await setupUsers();
  for (let index = 0; index < FEEDBACK_PER_MINUTE; index++) {
    expect((await post(user.cookie)).status).toBe(201);
  }
  // Set the clock value ahead to keep the blocked check stable at a minute boundary.
  await db.$executeRaw`
    UPDATE "RateLimit" SET count = ${FEEDBACK_PER_MINUTE},
      "lastRequest" = (extract(epoch FROM statement_timestamp()) * 1000)::bigint + 60000
    WHERE key = ${`feedback|${user.userId}`}
  `;
  expect((await post(user.cookie)).status).toBe(429);
  expect((await post(admin.cookie)).status).toBe(201);
  await db.rateLimit.update({
    where: { key: `feedback|${user.userId}` },
    data: { lastRequest: { decrement: 120_000n } },
  });
  expect((await post(user.cookie)).status).toBe(201);
});

it("returns the saved feedback for concurrent retries and skips the account limit for replays", async () => {
  const { user } = await setupUsers();
  const submissionId = randomUUID();
  const value = { ...input, submissionId };
  const responses = await Promise.all([post(user.cookie, value), post(user.cookie, value)]);
  expect(responses.map(({ status }) => status).sort()).toEqual([200, 201]);
  const saved = await responses.find((response) => response.status === 201)!.json();
  expect(await responses.find((response) => response.status === 200)!.json()).toEqual(saved);
  expect(await db.feedback.count({ where: { userId: user.userId, submissionId } })).toBe(1);
  const key = `feedback|${user.userId}`;
  expect(await db.rateLimit.findUnique({ where: { key } })).toMatchObject({ count: 1 });
  await db.rateLimit.update({
    where: { key },
    data: { count: FEEDBACK_PER_MINUTE, lastRequest: BigInt(Date.now() + 60_000) },
  });
  const replay = await post(user.cookie, { ...value, submissionId: submissionId.toUpperCase() });
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(saved);
  expect(await db.rateLimit.findUnique({ where: { key } })).toMatchObject({
    count: FEEDBACK_PER_MINUTE,
  });
  expect((await post(user.cookie, { ...value, submissionId: randomUUID() })).status).toBe(429);
});

it("treats the same submission ID from a different account as new feedback", async () => {
  const { admin, user } = await setupUsers();
  const value = { ...input, submissionId: randomUUID() };
  const first = await post(user.cookie, value);
  const second = await post(admin.cookie, { ...value, message: "Other user's feedback" });
  expect(first.status).toBe(201);
  expect(second.status).toBe(201);
  const { data: userFeedback } = await first.json();
  const { data: adminFeedback } = await second.json();
  expect(adminFeedback.message).toBe("Other user's feedback");
  expect(adminFeedback.id).not.toBe(userFeedback.id);
  const replay = await post(admin.cookie, value);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual({ data: adminFeedback });
});

it("stores only the pathname and exports the user's own feedback without internal notes", async () => {
  const { admin, user } = await setupUsers();
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "e".repeat(40));
  const log = vi.spyOn(process.stdout, "write");
  try {
    const response = await post(user.cookie);
    expect(response.status).toBe(201);
    const { data } = await response.json();
    const saved = await db.feedback.findUniqueOrThrow({ where: { id: data.id } });
    expect(saved).toMatchObject({
      userId: user.userId,
      pagePath: "/app/private-fixture",
      appVersion: "e".repeat(40),
      status: "NEW",
    });
    expect(
      (await post(admin.cookie, { category: "IDEA", message: "Other user's feedback" })).status,
    ).toBe(201);
    expect(
      (
        await update(
          saved.id,
          admin.cookie,
          { status: "TRIAGED", adminNote: "Internal fixture note" },
          updateHeaders(saved.updatedAt.toISOString()),
        )
      ).status,
    ).toBe(200);
    expect((await listOwnFeedback(user.userId, {})).data).toEqual([{ ...data, status: "TRIAGED" }]);
    const files = await exportFiles(
      await apiRequest(personalExport, "/account/export.zip", { cookie: user.cookie }),
    );
    expect(JSON.parse(files["feedback.json"]!)).toEqual([
      {
        ...data,
        userId: user.userId,
        status: "TRIAGED",
        pagePath: "/app/private-fixture",
        appVersion: "e".repeat(40),
        updatedAt: expect.any(String),
      },
    ]);
    expect(JSON.parse(files["manifest.json"]!).counts.feedback).toBe(1);
    const logs = log.mock.calls.map(([line]) => String(line)).join("");
    for (const value of [
      input.message,
      saved.pagePath!,
      "discard=1",
      user.email,
      "Internal fixture note",
    ]) {
      expect(logs).not.toContain(value);
    }
  } finally {
    log.mockRestore();
    vi.unstubAllEnvs();
  }
});

it("uses the unknown API response for anonymous, non-admin and demoted sessions", async () => {
  const { admin, user } = await setupUsers();
  await db.user.update({ where: { id: admin.userId }, data: { platformRole: "USER" } });
  const requestId = { "x-request-id": randomUUID() };
  const expected = await apiRequest(unknown, "/missing-feedback", { headers: requestId });
  const expectedBody = await expected.text();
  for (const cookie of [undefined, user.cookie, admin.cookie]) {
    const calls = [
      apiRequest(list, `${route}?limit=0`, { cookie, headers: requestId }),
      apiRequest(detail, `${route}/invalid`, {
        cookie,
        params: { feedbackId: "invalid" },
        headers: requestId,
      }),
      update("invalid", cookie, {}, { ...headers, ...requestId, origin: "https://example.test" }),
      apiRequest(options, route, { cookie, method: "OPTIONS", headers: requestId }),
    ];
    for (const response of await Promise.all(calls)) {
      expect(response.status).toBe(404);
      expect([...response.headers]).toEqual([...expected.headers]);
      expect(await response.text()).toBe(expectedBody);
    }
  }
});

it("filters and paginates newest first across tied timestamps and changed rows", async () => {
  const { admin, user } = await setupUsers();
  const older = new Date("2026-01-01T10:00:00Z");
  const newer = new Date("2026-01-02T10:00:00Z");
  const [a, b, c, d, e] = [1, 2, 3, 4, 5].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
  const seed = { userId: user.userId, category: "BUG" as const, message: "Pages fixture" };
  await db.feedback.createMany({
    data: [
      { ...seed, id: a, createdAt: older },
      { ...seed, id: b, createdAt: newer },
      { ...seed, id: c, createdAt: newer },
      { ...seed, id: d, createdAt: newer, category: "IDEA" },
      { ...seed, id: e, createdAt: newer, status: "CLOSED" },
    ],
  });
  const request = (query: string) =>
    apiRequest(list, `${route}?${query}`, { cookie: admin.cookie });
  const result = await (await request("status=NEW&category=BUG&limit=1")).json();
  expect(result.data).toEqual([
    {
      id: c,
      category: "BUG",
      status: "NEW",
      preview: "Pages fixture",
      createdAt: newer.toISOString(),
    },
  ]);
  await db.feedback.update({ where: { id: c }, data: { status: "TRIAGED" } });
  const second = await (
    await request(`status=NEW&category=BUG&cursor=${result.pagination.nextCursor}`)
  ).json();
  expect(second.data.map(({ id }: { id: string }) => id)).toEqual([b, a]);
  expect(second.pagination.nextCursor).toBeNull();
  expect((await request("cursor=abc")).status).toBe(400);
  expect((await request("status=NEW&status=CLOSED")).status).toBe(400);
});

it("truncates previews at 120 complete graphemes", async () => {
  const { admin, user } = await setupUsers();
  const prefix = "a".repeat(119);
  const messages = [`${prefix}😀 more text`, `${prefix}👩🏽‍💻 more text`, `${prefix}👩🏽‍💻`];
  for (const message of messages) {
    expect((await post(user.cookie, { ...input, message })).status).toBe(201);
  }
  const response = await apiRequest(list, route, { cookie: admin.cookie });
  const { data } = await response.json();
  const previews = data.map(({ preview }: { preview: string }) => preview);
  expect(previews).toHaveLength(messages.length);
  expect(previews).toEqual(expect.arrayContaining([`${prefix}👩🏽‍💻`, `${prefix}👩🏽‍💻…`, `${prefix}😀…`]));
});

it("rejects stale status writes and records events only for saved status changes", async () => {
  const { admin, user } = await setupUsers();
  const {
    data: { id },
  } = await (await post(user.cookie)).json();
  const response = await apiRequest(detail, `${route}/${id}`, {
    cookie: admin.cookie,
    params: { feedbackId: id },
  });
  const { data: initial } = await response.json();
  expect(initial.user).toEqual({
    id: user.userId,
    name: "Feedback tester",
    email: user.email,
  });
  expect(
    (await update(id, admin.cookie, {}, { ...headers, origin: "https://example.test" })).status,
  ).toBe(403);
  expect((await update(id, admin.cookie, {})).status).toBe(400);
  expect((await update(id, admin.cookie, { adminNote: "a".repeat(1001) })).status).toBe(400);
  expect((await update(id, admin.cookie, { adminNote: "a".repeat(8500) })).status).toBe(413);
  expect((await update(id, admin.cookie, { status: "CLOSED" })).status).toBe(400);
  expect(
    (await update(id, admin.cookie, { status: "CLOSED" }, updateHeaders("invalid"))).status,
  ).toBe(400);
  const originalHeaders = updateHeaders(initial.updatedAt);
  expect(
    (await update(randomUUID(), admin.cookie, { status: "CLOSED" }, originalHeaders)).status,
  ).toBe(404);
  const responses = await Promise.all([
    update(id, admin.cookie, { status: "TRIAGED" }, originalHeaders),
    update(id, admin.cookie, { status: "TRIAGED" }, originalHeaders),
  ]);
  expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
  const { data: triaged } = await responses.find((response) => response.ok)!.json();
  const note = await update(
    id,
    admin.cookie,
    { adminNote: " Note only " },
    updateHeaders(triaged.updatedAt),
  );
  expect(note.status).toBe(200);
  const { data: withNote } = await note.json();
  expect(withNote).toMatchObject({ status: "TRIAGED", adminNote: "Note only" });
  expect(withNote.updatedAt).not.toBe(triaged.updatedAt);
  const stale = await update(
    id,
    admin.cookie,
    { status: "CLOSED", adminNote: null },
    updateHeaders(triaged.updatedAt),
  );
  expect(stale.status).toBe(409);
  expect((await stale.json()).error.code).toBe("CONFLICT");
  expect(await db.feedback.findUnique({ where: { id } })).toMatchObject({
    status: "TRIAGED",
    adminNote: "Note only",
  });
  expect(
    (await update(id, admin.cookie, { adminNote: null }, updateHeaders(withNote.updatedAt))).status,
  ).toBe(200);
  const cleared = await db.feedback.findUniqueOrThrow({ where: { id } });
  expect(cleared.adminNote).toBeNull();
  expect(
    (
      await update(
        id,
        admin.cookie,
        { status: "CLOSED" },
        updateHeaders(cleared.updatedAt.toISOString()),
      )
    ).status,
  ).toBe(200);
  const events = await db.platformAuditEvent.findMany({ orderBy: { id: "asc" } });
  expect(events).toHaveLength(2);
  expect(events[0]).toMatchObject({
    actorId: admin.userId,
    targetUserId: user.userId,
    action: "FEEDBACK_STATUS_CHANGED",
    feedbackId: id,
    previousFeedbackStatus: "NEW",
    newFeedbackStatus: "TRIAGED",
  });
  expect(events[1]).toMatchObject({
    feedbackId: id,
    previousFeedbackStatus: "TRIAGED",
    newFeedbackStatus: "CLOSED",
  });
});

it("rejects a note-only edit from a second admin after the record closes", async () => {
  const { admin, user } = await setupUsers();
  const otherAdmin = await createSignedInUser(db, "feedback-other-admin@example.test");
  await db.user.update({ where: { id: otherAdmin.userId }, data: { platformRole: "ADMIN" } });
  const {
    data: { id },
  } = await (await post(user.cookie)).json();
  const read = (cookie: string) =>
    apiRequest(detail, `${route}/${id}`, {
      cookie,
      params: { feedbackId: id },
    });
  const { data: first } = await (await read(admin.cookie)).json();
  const { data: second } = await (await read(otherAdmin.cookie)).json();
  const closed = await update(
    id,
    admin.cookie,
    { status: "CLOSED", adminNote: "Closing decision" },
    updateHeaders(first.updatedAt),
  );
  expect(closed.status).toBe(200);
  const stale = await update(
    id,
    otherAdmin.cookie,
    { adminNote: "Old draft" },
    updateHeaders(second.updatedAt),
  );
  expect(stale.status).toBe(409);
  expect((await stale.json()).error.code).toBe("CONFLICT");
  const { data: saved } = await (await read(otherAdmin.cookie)).json();
  expect(await closed.json()).toEqual({ data: saved });
  expect(saved).toMatchObject({ status: "CLOSED", adminNote: "Closing decision" });
  expect(await db.platformAuditEvent.count({ where: { feedbackId: id } })).toBe(1);
});

it("requires the concurrency header for a note-only edit", async () => {
  const { admin, user } = await setupUsers();
  const {
    data: { id },
  } = await (await post(user.cookie)).json();
  const response = await update(id, admin.cookie, { adminNote: "Note without a token" });
  expect(response.status).toBe(400);
  expect((await response.json()).error.code).toBe("VALIDATION_ERROR");
  expect(await db.feedback.findUnique({ where: { id } })).toMatchObject({ adminNote: null });
});
