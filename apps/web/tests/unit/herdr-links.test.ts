import { randomUUID } from "node:crypto";
import { buildOpenApiDocument } from "@devws/contracts";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import { expect, it } from "vitest";
import { identity, linkableAgents } from "@/components/app/herdr-agent-labels";
import { herdrBaseline, herdrObservation } from "../fixtures/herdr-monitoring";

it("publishes the project UUID only on baseline readings and keeps older clients valid", () => {
  const { schemas } = buildOpenApiDocument("session").components;
  const variants = schemas.HerdrSubmissionInput!.oneOf as {
    properties: {
      kind: { const: string };
      observations?: { items: { properties: Record<string, unknown> } };
    };
  }[];
  const fields = (kind: string) =>
    variants.find((v) => v.properties.kind.const === kind)!.properties.observations!.items
      .properties;
  expect(fields("baseline").projectId).toMatchObject({ type: "string", format: "uuid" });
  expect(fields("observations")).not.toHaveProperty("projectId");
  const original = herdrBaseline();
  expect(HerdrSubmissionInput.parse(original)).toEqual(original);
  const a = original.observations[0]!;
  a.projectId = randomUUID();
  expect(HerdrSubmissionInput.safeParse(original).success).toBe(false);
  original.durableSessions = true;
  original.observations.forEach((r, i) => {
    r.slotId = String(i).repeat(64);
  });
  expect(HerdrSubmissionInput.parse(original)).toEqual(original);
  expect(
    HerdrSubmissionInput.safeParse(herdrObservation(original, a, 1, "idle", a.observedAt)).success,
  ).toBe(false);
  // A connector that cannot find the optional field must omit it before sending.
  const legacy = structuredClone(original);
  delete legacy.observations[0]!.projectId;
  expect(HerdrSubmissionInput.parse(legacy)).toEqual(legacy);
});

it.each([
  { projectId: "private-text" },
  { projectId: [randomUUID()] },
  { folder: "private-text" },
  { tab: "private-text" },
  { rule: "private-text" },
  { path: "private-text" },
  { title: "private-text" },
])("rejects extra mapping data %j", (extra) => {
  const base = herdrBaseline([randomUUID()]);
  base.durableSessions = true;
  Object.assign(base.observations[0]!, { slotId: "a".repeat(64) }, extra);
  expect(HerdrSubmissionInput.safeParse(base).success).toBe(false);
});

it("offers stored sessions once across streams and never transfers a choice to a legacy reading", () => {
  const { streamId, observations } = herdrBaseline();
  const reading = { ...observations[0]!, firstStreamId: randomUUID() };
  const ended = { ...observations[1]!, firstStreamId: randomUUID() };
  const history = [reading, ended, { ...observations[1]!, agentSessionId: randomUUID() }].map(
    (row) => ({ ...row, kind: "observation" as const, streamId }),
  );
  const device = {
    id: randomUUID(),
    streamId,
    readings: [reading],
    history,
    attention: [],
    freshness: "offline" as const,
    coverage: "stale" as const,
  };
  expect(linkableAgents([device]).map(({ agent }) => agent.streamId)).toEqual([
    reading.firstStreamId,
    ended.firstStreamId,
  ]);
  expect(linkableAgents([{ ...device, freshness: "revoked" }])).toEqual([]);
});

it("removes the previous name and role when a profile is released", () => {
  const profile = { id: randomUUID(), name: "Orion", role: "WORKER" as const };
  const row = { ...herdrBaseline().observations[0]!, profile };
  expect(identity(row)).toMatchObject({ name: "Orion", role: "Worker" });
  expect(identity({ ...row, releasedAt: new Date().toISOString() })).toMatchObject({
    name: "Unassigned",
    role: "",
  });
});
