import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { buildOpenApiDocument } from "@devws/contracts";
import { HerdrMonitoringQuery } from "@devws/contracts/herdr-monitoring";
import {
  CreateHerdrProfile,
  UpdateHerdrProfile,
  HerdrAssignmentInput,
  HerdrProfileQuery,
  HerdrSessionQuery,
  HerdrProfileSession,
  DeleteHerdrProfile,
} from "@devws/contracts/herdr-profiles";

it("publishes the input rules for both profile names without a raw length limit", () => {
  const { schemas } = buildOpenApiDocument("session").components;
  for (const key of ["CreateHerdrProfile", "UpdateHerdrProfile"]) {
    const { name } = schemas[key]!.properties as { name: { pattern: string } };
    expect(name).toMatchObject({
      type: "string",
      minLength: 1,
      description: expect.stringMatching(
        /visible character.*60 Unicode code points after NFC normalization and trimming/,
      ),
    });
    expect(name).not.toHaveProperty("maxLength");
    const pattern = new RegExp(name.pattern, "u");
    for (const bad of ["a\n", "a\u2066", "a\u2028", "a\u2029", "a\ud800"])
      expect(pattern.test(bad)).toBe(false);
    expect(pattern.test("e\u0301".repeat(60))).toBe(true);
  }
  for (const schema of [CreateHerdrProfile, UpdateHerdrProfile]) {
    const input = schema === CreateHerdrProfile ? {} : { revision: 1 };
    expect(schema.parse({ ...input, name: "  " + "e\u0301".repeat(60) + "  " }).name).toBe(
      "é".repeat(60),
    );
    expect(schema.safeParse({ ...input, name: "e\u0301".repeat(61) }).success).toBe(false);
  }
});

it("requires both first times on each profile session", () => {
  for (const key of ["startedAt", "firstAcceptedAt"] as const) {
    const field = HerdrProfileSession.shape[key];
    expect(field.safeParse(new Date().toISOString()).success).toBe(true);
    expect(field.safeParse(null).success).toBe(false);
    expect(field.safeParse(undefined).success).toBe(false);
  }
});

it("requires a typed visible name and a known label", () => {
  expect(CreateHerdrProfile.parse({ name: "e\u0301".repeat(60) }).name).toBe("é".repeat(60));
  expect(UpdateHerdrProfile.parse({ revision: 1, name: "A\u030a" }).name).toBe("Å");
  const name = "🛰".repeat(60);
  expect(CreateHerdrProfile.parse({ name: " " + name + " " })).toEqual({
    name,
    role: "UNSPECIFIED",
  });
  for (const bad of [
    "",
    " ",
    name + "x",
    "\u200b\u0301\u2800",
    "\u2066a",
    "a\n",
    "a\u2028",
    "\ud800",
  ]) {
    for (const schema of [CreateHerdrProfile, UpdateHerdrProfile]) {
      expect(
        schema.safeParse(schema === CreateHerdrProfile ? { name: bad } : { revision: 1, name: bad })
          .success,
      ).toBe(false);
    }
  }
  for (const body of [
    {},
    { name, role: "OWNER" },
    { name, hostname: "Desk" },
    { name, userId: randomUUID() },
  ])
    expect(CreateHerdrProfile.safeParse(body).success).toBe(false);
  for (const role of ["WORKER", "ORCHESTRATOR", "REVIEWER", "UNSPECIFIED"])
    expect(UpdateHerdrProfile.parse({ revision: 1, role }).role).toBe(role);
  expect(UpdateHerdrProfile.safeParse({ revision: 1 }).success).toBe(false);
  for (const revision of [undefined, 0, -1, 1.1, 2 ** 31])
    expect(DeleteHerdrProfile.safeParse({ revision }).success).toBe(false);
});

it("requires durable keys and an exact move or confirmation", () => {
  const target = {
    deviceId: randomUUID(),
    agentSessionId: randomUUID(),
    firstStreamId: randomUUID(),
    assignmentRevision: 0,
  };
  const item = {
    ...target,
    profileId: randomUUID(),
    profileRevision: 1,
    previousSessionId: randomUUID(),
  };
  const assignment = { ...target, action: "assign", profileId: item.profileId };
  expect(HerdrAssignmentInput.parse({ ...assignment, replaceHistory: true })).toMatchObject({
    replaceHistory: true,
  });
  for (const replaceHistory of [false, "true", 1, null])
    expect(HerdrAssignmentInput.safeParse({ ...assignment, replaceHistory }).success).toBe(false);
  const batch = { action: "confirm", items: Array(10).fill(item) };
  expect(HerdrAssignmentInput.safeParse(batch).success).toBe(true);
  for (const body of [
    { ...batch, items: [{ ...item, replaceHistory: true }] },
    { ...target, action: "remove", replaceHistory: true },
    { ...batch, items: [] },
    { ...batch, items: Array(11).fill(item) },
    { ...batch, items: [{ ...item, profileRevision: undefined }] },
    { ...target, action: "assign", profileId: item.profileId, moveFrom: true },
    { ...target, action: "remove", profileId: item.profileId },
    { ...target, action: "dismiss", assignmentRevision: -1 },
    { ...target, action: "remove", firstStreamId: undefined },
  ])
    expect(HerdrAssignmentInput.safeParse(body).success).toBe(false);
});

it("accepts a profile revision on assign and all or none of the suggestion on dismiss", () => {
  const session = {
    deviceId: randomUUID(),
    agentSessionId: randomUUID(),
    firstStreamId: randomUUID(),
    assignmentRevision: 0,
  };
  const profileId = randomUUID();
  const previousSessionId = randomUUID();
  const profileRevision = 1;
  const assign = { action: "assign", ...session, profileId };
  const dismiss = { action: "dismiss", ...session };
  for (const body of [
    assign,
    { ...assign, profileRevision },
    dismiss,
    { ...dismiss, profileId, profileRevision, previousSessionId },
  ])
    expect(HerdrAssignmentInput.parse(body)).toEqual(body);
  for (const fields of [
    { profileId },
    { profileRevision },
    { previousSessionId },
    { profileId, profileRevision },
    { profileId, previousSessionId },
    { profileRevision, previousSessionId },
  ])
    expect(HerdrAssignmentInput.safeParse({ ...dismiss, ...fields }).success).toBe(false);
  for (const value of [0, -1, 1.1, 2 ** 31, null]) {
    expect(HerdrAssignmentInput.safeParse({ ...assign, profileRevision: value }).success).toBe(
      false,
    );
    expect(
      HerdrAssignmentInput.safeParse({
        ...dismiss,
        profileId,
        previousSessionId,
        profileRevision: value,
      }).success,
    ).toBe(false);
  }
});

it("keeps the monitor modes separate and accepts cursors only for session history", () => {
  expect(HerdrMonitoringQuery.parse({ profiles: "true" })).toEqual({ profiles: "true" });
  expect(HerdrMonitoringQuery.safeParse({ profiles: "true", deviceLimit: "1" }).success).toBe(
    false,
  );
  expect(HerdrProfileQuery.parse({})).toEqual({ archived: "false" });
  expect(HerdrSessionQuery.parse({ cursor: "x".repeat(131) }).cursor).toHaveLength(131);
  for (const query of [{ cursor: "" }, { cursor: "x".repeat(132) }, { page: "1" }])
    expect(HerdrSessionQuery.safeParse(query).success).toBe(false);
  for (const query of [
    { archived: "yes" },
    { page: "1" },
    { cursor: "abc" },
    { cursor: "" },
    { cursor: "x".repeat(1025) },
    { page: "0" },
    { page: "1.5" },
    { page: "100000001" },
    { role: "ADMIN" },
  ])
    expect(HerdrProfileQuery.safeParse(query).success).toBe(false);
});
