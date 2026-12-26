import { z } from "zod";
import { herdrTargetLabelMaxLength, herdrTargetSearchMaxLength } from "./herdr-target-values.ts";
import {
  HERDR_MAX_BATCH,
  HerdrId,
  HerdrProvider,
  herdrAgentStatuses,
  herdrAgentTypes,
} from "./herdr-values.ts";

export const HerdrAgentIdentity = z.strictObject({
  deviceId: HerdrId,
  streamId: HerdrId,
  agentSessionId: HerdrId,
});

export const HerdrReading = z.object({
  // Earlier monitoring responses only contain Herdr readings and omit the provider.
  provider: HerdrProvider.default("herdr"),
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

const HerdrAssociation = z.strictObject({
  id: HerdrId,
  agent: HerdrAgentIdentity,
  target: HerdrTarget,
  label: TargetLabel,
  archived: z.boolean(),
});

const marker = z.strictObject({
  kind: z.enum(["gap", "baseline"]),
  streamId: HerdrId,
  receivedAt: z.iso.datetime({ precision: 3 }),
});

const observedActivity = z.strictObject({
  agentType: z.enum(herdrAgentTypes),
  sessions: z.int().nonnegative(),
  observations: z.int().nonnegative(),
  attentionEvents: z.int().nonnegative(),
  observedMilliseconds: z.record(
    z.enum(["idle", "working", "blocked", "done"]),
    z.int().nonnegative(),
  ),
});

export const herdrDeviceListLimit = 20;
export const herdrMonitoringLinkLimit = 50;
export const herdrMonitoringHistoryLimit = 50;
export const herdrMonitoringAttentionLimit = 20;

const cursorInteger = (max: number) =>
  z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .pipe(z.coerce.number<string>().int().max(max));
const AlertCursor = z.tuple([
  HerdrId, // device
  HerdrId, // stream
  z.iso.datetime({ precision: 3 }).refine((value) => !value.startsWith("0000")),
  cursorInteger(2_147_483_647),
  cursorInteger(HERDR_MAX_BATCH),
  HerdrId, // agent session
]);
const AlertCursorQuery = z
  .string()
  .max(160)
  .transform((value) => value.split("~"))
  .pipe(AlertCursor);

export type HerdrAlertCursor = z.output<typeof AlertCursorQuery>;

export const HerdrMonitoringQuery = z
  .strictObject({
    olderAlerts: AlertCursorQuery.optional(),
    newerAlerts: AlertCursorQuery.optional(),
    deviceId: HerdrId.optional(),
    deviceLimit: cursorInteger(herdrDeviceListLimit)
      .meta({ pattern: "^(?:[1-9]|1[0-9]|20)$" })
      .optional(),
  })
  .refine(({ olderAlerts, newerAlerts }) => !olderAlerts || !newerAlerts)
  .refine(({ deviceId, deviceLimit }) => !deviceId || deviceLimit === undefined);
export type HerdrMonitoringQuery = z.infer<typeof HerdrMonitoringQuery>;

// A failed length check prevents Zod from visiting any elements in the array.
function boundedArray<T extends z.ZodType>(item: T, limit: number) {
  return z
    .custom<unknown[]>((value) => Array.isArray(value) && value.length <= limit)
    .pipe(z.array(item));
}

const checkedAt = z.iso.datetime({ precision: 3 });
const DeviceSummary = z.strictObject({
  id: HerdrId,
  freshness: z.enum(["online", "offline", "revoked"]),
  coverage: z.enum(["current", "stale", "awaitingBaseline"]),
  lastHeartbeatAt: checkedAt.nullable(),
  streamId: HerdrId.nullable(),
});
const Activity = z.strictObject({
  windowStart: checkedAt,
  limited: z.boolean(),
  byAgentType: boundedArray(observedActivity, herdrAgentTypes.length),
});
const ProjectActivity = z.strictObject({
  projectId: z.uuid(),
  label: TargetLabel,
  byAgentType: boundedArray(observedActivity, herdrAgentTypes.length),
});
const Device = DeviceSummary.extend({
  readings: boundedArray(HerdrReading.strict(), HERDR_MAX_BATCH),
  readingsTruncated: z.boolean(),
  activity: Activity.extend({ byProject: ProjectActivity.array() }),
  attention: boundedArray(
    z.strictObject({
      receiptId: HerdrId,
      agentSessionId: HerdrId,
      agentType: z.enum(herdrAgentTypes),
      observedAt: checkedAt,
    }),
    herdrMonitoringAttentionLimit,
  ),
  attentionTruncated: z.boolean(),
  olderAlertCursor: z.string().max(160).nullable(),
  newerAlertCursor: z.string().max(160).nullable(),
  history: boundedArray(
    z.union([
      marker,
      HerdrReading.strict().extend({ kind: z.literal("observation"), streamId: HerdrId }),
    ]),
    herdrMonitoringHistoryLimit,
  ),
  historyTruncated: z.boolean(),
});

export const HerdrMonitoring = z.strictObject({
  checkedAt,
  devicesTruncated: z.boolean().optional(),
  devices: Device.array(),
  associations: HerdrAssociation.array(),
  associationsTruncated: z.boolean(),
});
export type HerdrMonitoring = z.infer<typeof HerdrMonitoring>;

export const HerdrMonitoringSummary = z.strictObject({
  checkedAt,
  devicesTruncated: z.boolean(),
  devices: boundedArray(DeviceSummary, herdrDeviceListLimit),
});
export type HerdrMonitoringSummary = z.infer<typeof HerdrMonitoringSummary>;

export const HerdrMonitoringDetail = HerdrMonitoring.omit({ devicesTruncated: true }).extend({
  devices: boundedArray(
    Device.extend({
      activity: Activity.extend({
        byProject: boundedArray(ProjectActivity, herdrMonitoringLinkLimit),
      }),
    }),
    1,
  ),
  associations: boundedArray(HerdrAssociation, herdrMonitoringLinkLimit),
});

export const HerdrMonitoringSummaryResponse = z.strictObject({ data: HerdrMonitoringSummary });
export const HerdrMonitoringDetailResponse = z.strictObject({ data: HerdrMonitoringDetail });
