import { z } from "zod";
import { herdrTargetLabelMaxLength, herdrTargetSearchMaxLength } from "./herdr-target-values";
import { HerdrId, herdrAgentStatuses, herdrAgentTypes } from "./herdr-values";

export const HerdrAgentIdentity = z.strictObject({
  deviceId: HerdrId,
  streamId: HerdrId,
  agentSessionId: HerdrId,
});

export const HerdrReading = z.object({
  agentSessionId: HerdrId,
  agentType: z.enum(herdrAgentTypes),
  status: z.enum(herdrAgentStatuses),
  observedAt: z.iso.datetime({ precision: 3 }),
});

export const HerdrTarget = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("project"), projectId: z.uuid() }),
  z.strictObject({ type: z.literal("task"), projectId: z.uuid(), taskId: z.uuid() }),
  z.strictObject({
    type: z.literal("workSession"),
    projectId: z.uuid(),
    workSessionId: z.uuid(),
  }),
]);

export const HerdrLinkInput = z.strictObject({
  agent: HerdrAgentIdentity,
  target: HerdrTarget,
});
export type HerdrLinkInput = z.infer<typeof HerdrLinkInput>;

const TargetType = z.enum(["project", "task", "workSession"]);
export const HerdrTargetQuery = z.strictObject({
  type: TargetType,
  search: z.string().trim().max(herdrTargetSearchMaxLength).default(""),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type HerdrTargetQuery = z.infer<typeof HerdrTargetQuery>;

const TargetLabel = z.string().max(herdrTargetLabelMaxLength);
export const HerdrTargetOptions = z.object({
  items: z.array(z.object({ target: HerdrTarget, label: TargetLabel })),
  hasMore: z.boolean(),
});
export type HerdrTargetOptions = z.infer<typeof HerdrTargetOptions>;

const HerdrAssociation = z.object({
  id: HerdrId,
  agent: HerdrAgentIdentity,
  target: HerdrTarget,
  label: TargetLabel,
  archived: z.boolean(),
});

const marker = z.object({
  kind: z.enum(["gap", "baseline"]),
  streamId: HerdrId,
  receivedAt: z.iso.datetime({ precision: 3 }),
});

const observedActivity = z.object({
  agentType: z.enum(herdrAgentTypes),
  sessions: z.int().nonnegative(),
  observations: z.int().nonnegative(),
  attentionEvents: z.int().nonnegative(),
  observedMilliseconds: z.record(
    z.enum(["idle", "working", "blocked", "done"]),
    z.int().nonnegative(),
  ),
});

export const HerdrMonitoringQuery = z
  .strictObject({
    alertDeviceId: HerdrId.optional(),
    alertPage: z.coerce.number().int().min(1).max(10_000).optional(),
  })
  .refine(({ alertDeviceId, alertPage }) => alertPage === undefined || alertDeviceId !== undefined);
export type HerdrMonitoringQuery = z.infer<typeof HerdrMonitoringQuery>;

export const HerdrMonitoring = z.object({
  checkedAt: z.iso.datetime({ precision: 3 }),
  devices: z.array(
    z.object({
      id: HerdrId,
      freshness: z.enum(["online", "offline", "revoked"]),
      coverage: z.enum(["current", "stale", "awaitingBaseline"]),
      lastHeartbeatAt: z.iso.datetime({ precision: 3 }).nullable(),
      streamId: HerdrId.nullable(),
      readings: HerdrReading.array(),
      readingsTruncated: z.boolean(),
      activity: z.object({
        windowStart: z.iso.datetime({ precision: 3 }),
        limited: z.boolean(),
        byAgentType: observedActivity.array(),
        byProject: z.array(
          z.object({
            projectId: z.uuid(),
            label: TargetLabel,
            byAgentType: observedActivity.array(),
          }),
        ),
      }),
      attention: z.array(
        z.object({
          receiptId: HerdrId,
          agentSessionId: HerdrId,
          agentType: z.enum(herdrAgentTypes),
          observedAt: z.iso.datetime({ precision: 3 }),
        }),
      ),
      attentionTruncated: z.boolean(),
      history: z.array(
        z.union([
          marker,
          HerdrReading.extend({ kind: z.literal("observation"), streamId: HerdrId }),
        ]),
      ),
    }),
  ),
  associations: HerdrAssociation.array(),
});
export type HerdrMonitoring = z.infer<typeof HerdrMonitoring>;
