import { afterAll, beforeEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { GET as personalExport } from "@/app/api/v1/account/export.zip/route";
import { PATCH } from "@/app/api/v1/me/preferences/route";
import { GET } from "@/app/api/v1/me/route";
import { createAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { issueProjectTerminalToken } from "@/modules/terminal-tokens";
import { requireAuth } from "@/modules/workspaces/authorization";
import { exportFiles } from "../setup/export-zip";
import { apiRequest } from "../setup/api-request";
import { authRequest, BASE_URL, PASSWORD, sessionCookie } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { cookieHeaders, createSignedInUser } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

function patch(cookie: string | undefined, body: object, headers = {}) {
  return apiRequest(PATCH, "/me/preferences", {
    method: "PATCH",
    headers: { origin: BASE_URL, "content-type": "application/json", ...headers },
    cookie,
    body: JSON.stringify(body),
  });
}

const dark = "devws-appearance=dark; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax";
const light = "devws-appearance=light; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax";
const clear = "devws-appearance=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax";

it("saves appearance alone or with other preferences and updates only the PATCH response cookie", async () => {
  const { cookie } = await createSignedInUser(db, "appearance@example.test");
  for (const [appearance, expected] of [
    ["DARK", dark],
    ["LIGHT", light],
    ["SYSTEM", clear],
  ] as const) {
    const data = { appearance, timezone: "Asia/Tokyo", currency: "JPY" };
    const response = await patch(cookie, appearance === "DARK" ? data : { appearance });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data });
    expect(response.headers.getSetCookie()).toEqual([expected]);
    const me = await apiRequest(GET, "/me", { cookie });
    expect((await me.json()).data.preferences).toEqual(data);
    expect(me.headers.getSetCookie()).toEqual([]);
  }
});

it("rejects empty or invalid preferences and bearer requests without setting a cookie", async () => {
  const { cookie, userId } = await createSignedInUser(db, "invalid@example.test");
  for (const body of [{}, { appearance: "dark" }, { appearance: "AUTO" }, { appearance: null }]) {
    const response = await patch(cookie, body);
    expect(response.status).toBe(400);
    expect(response.headers.getSetCookie()).toEqual([]);
  }
  const { id: workspaceId } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } });
  const project = await db.project.create({
    data: { workspaceId, name: "Test", creationKey: randomUUID() },
  });
  const principal = await requireAuth(cookieHeaders(cookie));
  const { token } = await issueProjectTerminalToken(principal, workspaceId, project.id, {
    purpose: "TIMER",
    control: false,
  });
  const denied = await patch(
    undefined,
    { appearance: "LIGHT" },
    { authorization: `Bearer ${token}` },
  );
  expect(denied.status).toBe(401);
  expect(denied.headers.getSetCookie()).toEqual([]);
});

it.each([BASE_URL, "https://workspace.example.invalid"])(
  "uses the saved choice only on successful sign-in at %s",
  async (origin) => {
    const first = await createSignedInUser(db, "first@example.test");
    const second = await createSignedInUser(db, "second@example.test");
    const auth = createAuth({ ...getAuthEnv(), BETTER_AUTH_URL: origin }, db);
    const secure = origin.startsWith("https:");
    const header = (value: string) => (secure ? "__Host-" + value + "; Secure" : value);
    const previous = header(dark).split(";")[0];
    const signIn = (email: string, password = PASSWORD) =>
      authRequest("/sign-in/email", { auth, origin, cookie: previous, body: { email, password } });
    await patch(first.cookie, { appearance: "DARK" });
    for (const email of [first.email, "unknown@example.test"]) {
      const failed = await signIn(email, PASSWORD + "x");
      expect(failed.status).toBe(401);
      expect(failed.headers.getSetCookie()).toEqual([]);
    }
    const signedIn = await signIn(first.email);
    expect(signedIn.status).toBe(200);
    expect(signedIn.headers.getSetCookie()).toContain(header(dark));
    if (!secure) {
      const signedOut = await authRequest("/sign-out", {
        auth,
        origin,
        cookie: sessionCookie(signedIn) + "; " + previous,
      });
      expect(signedOut.status).toBe(200);
      expect(signedOut.headers.getSetCookie().some((c) => c.includes("devws-appearance"))).toBe(
        false,
      );
    }
    expect((await signIn(second.email)).headers.getSetCookie()).toContain(header(clear));
    await patch(second.cookie, { appearance: "LIGHT" });
    expect((await signIn(second.email)).headers.getSetCookie()).toContain(header(light));
  },
);

it("checks appearance in PostgreSQL and exports the saved choice", async () => {
  const { userId, cookie } = await createSignedInUser(db, "export@example.test");
  await expect(
    db.$executeRaw`UPDATE "UserPreferences" SET appearance = 'AUTO' WHERE "userId" = ${userId}::uuid`,
  ).rejects.toThrow("UserPreferences_appearance_check");
  await patch(cookie, { appearance: "DARK" });
  const unchanged = await patch(cookie, { currency: "JPY" });
  expect(unchanged.status).toBe(200);
  expect(unchanged.headers.getSetCookie()).toEqual([]);
  const files = await exportFiles(
    await apiRequest(personalExport, "/account/export.zip", { cookie }),
  );
  expect(JSON.parse(files["preferences.json"]!)).toMatchObject([
    { userId, appearance: "DARK", currency: "JPY" },
  ]);
});
