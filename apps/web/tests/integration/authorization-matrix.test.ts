import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ERROR_MESSAGES, ERROR_STATUS, type ErrorCode } from "@devws/contracts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as getMe } from "@/app/api/v1/me/route";
import { GET as getWorkspace } from "@/app/api/v1/workspaces/[id]/route";
import { GET as listTeamMembers } from "@/app/api/v1/workspaces/[id]/members/route";
import { getDb } from "@/lib/db";
import { uuidv7 } from "@/lib/uuidv7";
import { apiRequest, type ApiRequestOptions } from "../setup/api-request";
import {
  apiAuthorizationMatrix,
  publishedOperations,
  sessionAccess,
  type SessionPrincipal,
} from "../setup/authorization-matrix";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace, type TestUser } from "../setup/users";

const db = getDb();
const operations = publishedOperations();
const root = fileURLToPath(new URL("../../src/app/api/v1/", import.meta.url));
const fixtureId = "00000000-0000-4000-8000-000000000001";
let user: TestUser;
let admin: TestUser;
let demoted: TestUser;
let people: Record<SessionPrincipal, TestUser>;
let personalId: string;
let teamId: string;

beforeAll(async () => {
  await resetTestDatabase(db);
  user = await createSignedInUser(db, "matrix-user@example.com");
  admin = await createSignedInUser(db, "matrix-admin@example.com");
  demoted = await createSignedInUser(db, "matrix-demoted@example.com");
  await db.user.updateMany({
    where: { id: { in: [admin.userId, demoted.userId] } },
    data: { platformRole: "ADMIN" },
  });
  await db.user.update({ where: { id: demoted.userId }, data: { platformRole: "USER" } });

  const personalOwner = await createSignedInUser(db, "matrix-personal@example.com");
  const teamOwner = await createSignedInUser(db, "matrix-team-owner@example.com");
  const teamMember = await createSignedInUser(db, "matrix-team-member@example.com");
  const removedMember = await createSignedInUser(db, "matrix-removed@example.com");
  people = {
    unrelated: user,
    personalOwner,
    teamOwner,
    teamMember,
    removedMember,
    platformAdmin: admin,
    demotedAdmin: demoted,
  };
  teamId = await createTeamWorkspace(db, teamOwner.userId, [
    { userId: teamMember.userId, role: "MEMBER" },
    { userId: removedMember.userId, role: "MEMBER" },
  ]);
  await db.workspaceMember.delete({
    where: { workspaceId_userId: { workspaceId: teamId, userId: removedMember.userId } },
  });

  // Configure synthetic report bindings so the missing-credential case runs with intake enabled.
  const workspace = await db.workspace.findFirstOrThrow({
    where: { ownerId: personalOwner.userId, type: "PERSONAL" },
  });
  personalId = workspace.id;
  const project = await db.project.create({
    data: { workspaceId: workspace.id, name: "Matrix fixture", creationKey: uuidv7() },
  });
  vi.stubEnv("REPORT_INTAKE_WORKSPACE_ID", workspace.id);
  vi.stubEnv("REPORT_INTAKE_PROJECT_ID", project.id);
  vi.stubEnv("REPORT_INTAKE_SECRET", "a".repeat(64));
  vi.stubEnv("REPORT_STATUS_SYNC_OWNER_ID", personalOwner.userId);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await db.$disconnect();
});

// Call the repository's route handler in-process. The request has no real network destination.
// A fixed ID of the correct shape lets the common handler reach the Origin check.
async function request(
  operation: (typeof operations)[number],
  options: Pick<ApiRequestOptions, "cookie" | "headers"> = {},
) {
  const relativePath = operation.path.slice("/api/v1".length);
  const directory = relativePath.slice(1).replace(/\{([^}]+)\}/g, "[$1]");
  const route: Record<string, Parameters<typeof apiRequest>[0]> = await import(
    join(root, directory, "route.ts")
  );
  const params: Record<string, string> = {};
  const path = relativePath.replace(/\{([^}]+)\}/g, (_, name: string) => {
    params[name] = fixtureId;
    return fixtureId;
  });
  return apiRequest(route[operation.method]!, path, {
    method: operation.method,
    params,
    ...options,
  });
}

async function expectDenied(response: Response, code: ErrorCode) {
  expect(response.status).toBe(ERROR_STATUS[code]);
  expect(await response.json()).toEqual({
    error: {
      code,
      message: ERROR_MESSAGES[code],
      requestId: response.headers.get("x-request-id"),
    },
  });
  expect(response.headers.get("cache-control")).toBe("no-store");
}

describe("published API authentication boundary", () => {
  it.each(operations)("$method $path: anonymous", async (operation) => {
    const rule = apiAuthorizationMatrix[operation.operationId]!;
    const response = await request(operation);
    if (rule.anonymous === 200) {
      expect(response.status).toBe(200);
    } else {
      await expectDenied(response, rule.anonymous);
    }
  });

  const adminOperations = operations.filter(
    (operation) => apiAuthorizationMatrix[operation.operationId]?.session === "platformAdmin",
  );
  it.each(adminOperations)("$method $path: current platform role", async (operation) => {
    await expectDenied(await request(operation, { cookie: user.cookie }), "NOT_FOUND");
    await expectDenied(await request(operation, { cookie: demoted.cookie }), "NOT_FOUND");
  });
});

describe("published API cookie write Origin boundary", () => {
  const writes = operations.filter((operation) => {
    const rule = apiAuthorizationMatrix[operation.operationId]!;
    return operation.method !== "GET" && rule.session !== "none" && rule.session !== "public";
  });
  it.each(writes)("$method $path", async (operation) => {
    const rule = apiAuthorizationMatrix[operation.operationId]!;
    const cookie = rule.session === "platformAdmin" ? admin.cookie : user.cookie;
    await expectDenied(await request(operation, { cookie }), "FORBIDDEN");
    await expectDenied(
      await request(operation, { cookie, headers: { origin: "https://example.net" } }),
      "FORBIDDEN",
    );
  });
});

describe("shared account and workspace access rules", () => {
  const principals = Object.keys(sessionAccess.account) as SessionPrincipal[];
  it.each(principals)("current session: %s", async (principal) => {
    const person = people[principal];
    const me = await apiRequest(getMe, "/me", { cookie: person.cookie });
    expect(me.status).toBe(200);
    expect((await me.json()).data.user.id).toBe(person.userId);

    const id = principal === "personalOwner" ? personalId : teamId;
    const path = `/workspaces/${id}`;
    const options = { cookie: person.cookie, params: { id } };
    const workspace = await apiRequest(getWorkspace, path, options);
    const memberOutcome = sessionAccess.member[principal];
    if (memberOutcome === "allowed") {
      expect(workspace.status).toBe(200);
      expect((await workspace.json()).data.id).toBe(id);
    } else {
      await expectDenied(workspace, "WORKSPACE_NOT_FOUND");
    }

    const roster = await apiRequest(listTeamMembers, `${path}/members`, options);
    const ownerOutcome = sessionAccess.teamOwner[principal];
    if (ownerOutcome === "allowed") {
      expect(roster.status).toBe(200);
      const body = await roster.json();
      expect(body.data.map((member: { userId: string }) => member.userId).sort()).toEqual(
        [people.teamOwner.userId, people.teamMember.userId].sort(),
      );
    } else {
      await expectDenied(roster, ownerOutcome === 403 ? "FORBIDDEN" : "WORKSPACE_NOT_FOUND");
    }
  });
});
