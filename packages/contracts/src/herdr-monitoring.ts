import { FlatProjectDisplay } from "./project-display.ts";
import {
  HerdrTargetLabel as TargetLabel,
  HerdrTarget,
  targetSchema,
  HerdrLinkOrigin,
} from "./herdr-links.ts";
import { HerdrProfileSession } from "./herdr-profiles.ts";
import { z } from "zod";
import { herdrTargetSearchMaxLength } from "./herdr-target-values.ts";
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

export { HerdrTarget };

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

export const HerdrTargetOptions = z.object({
  items: z.array(
    z.object({ target: HerdrTarget, label: TargetLabel, ...FlatProjectDisplay.shape }),
  ),
  hasMore: z.boolean(),
});
export type HerdrTargetOptions = z.infer<typeof HerdrTargetOptions>;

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
    projectId: z.uuid().toLowerCase().optional(),
    profiles: z.literal("true").optional(),
    olderAlerts: AlertCursorQuery.optional(),
    newerAlerts: AlertCursorQuery.optional(),
    deviceId: HerdrId.optional(),
    deviceLimit: cursorInteger(herdrDeviceListLimit)
      .meta({ pattern: "^(?:[1-9]|1[0-9]|20)$" })
      .optional(),
  })
  .refine(
    ({ projectId, ...options }) =>
      !projectId || Object.values(options).every((value) => value === undefined),
  )
  .refine(({ profiles, deviceLimit }) => !profiles || deviceLimit === undefined)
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
const milliseconds = z.record(
  z.enum(["idle", "working", "blocked", "done"]),
  z.int().nonnegative(),
);

// The server rejects extra fields. Clients discard them before they build MCP results.
function monitoringSchemas<T extends z.ZodType<number | undefined>, D extends z.ZodRawShape>(
  strict: boolean,
  finishedTurns: T,
  display: D,
) {
  const object = strict ? z.strictObject : z.object;
  const reading = strict
    ? HerdrReading.strict().extend(
        HerdrProfileSession.pick({
          firstStreamId: true,
          assignmentRevision: true,
          profile: true,
          releasedAt: true,
          suggestion: true,
        }).partial().shape,
      )
    : HerdrReading;
  const HerdrAssociation = object({
    id: HerdrId,
    ...(strict ? { origin: HerdrLinkOrigin.optional(), firstStreamId: HerdrId.optional() } : {}),
    agent: strict ? HerdrAgentIdentity : HerdrAgentIdentity.strip(),
    target: strict ? HerdrTarget : targetSchema(z.object),
    label: TargetLabel,
    ...display,
    archived: z.boolean(),
  });

  const marker = object({
    kind: z.enum(["gap", "baseline"]),
    streamId: HerdrId,
    receivedAt: z.iso.datetime({ precision: 3 }),
  });

  const observedActivity = object({
    agentType: z.enum(herdrAgentTypes),
    sessions: z.int().nonnegative(),
    observations: z.int().nonnegative(),
    attentionEvents: z.int().nonnegative(),
    finishedTurns,
    observedMilliseconds: strict
      ? milliseconds
      : z
          .object(
            Object.fromEntries(
              milliseconds.keyType.options.map((key) => [key, milliseconds.valueType]),
            ),
          )
          .pipe(milliseconds),
  });

  const DeviceSummary = object({
    id: HerdrId,
    freshness: z.enum(["online", "offline", "revoked"]),
    coverage: z.enum(["current", "stale", "awaitingBaseline"]),
    lastHeartbeatAt: checkedAt.nullable(),
    streamId: HerdrId.nullable(),
  });
  const Activity = object({
    windowStart: checkedAt,
    limited: z.boolean(),
    byAgentType: boundedArray(observedActivity, herdrAgentTypes.length),
  });
  const ProjectActivity = object({
    projectId: z.uuid(),
    label: TargetLabel,
    ...display,
    byAgentType: boundedArray(observedActivity, herdrAgentTypes.length),
  });
  const Device = DeviceSummary.extend({
    readings: boundedArray(reading, HERDR_MAX_BATCH),
    readingsTruncated: z.boolean(),
    activity: Activity.extend({ byProject: ProjectActivity.array() }),
    attention: boundedArray(
      object({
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
      z.union([marker, reading.extend({ kind: z.literal("observation"), streamId: HerdrId })]),
      herdrMonitoringHistoryLimit,
    ),
    historyTruncated: z.boolean(),
  });

  const HerdrMonitoring = object({
    checkedAt,
    devicesTruncated: z.boolean().optional(),
    devices: Device.array(),
    associations: HerdrAssociation.array(),
    associationsTruncated: z.boolean(),
  });

  const HerdrMonitoringSummary = object({
    checkedAt,
    devicesTruncated: z.boolean(),
    devices: boundedArray(DeviceSummary, herdrDeviceListLimit),
  });

  const HerdrMonitoringDetail = HerdrMonitoring.omit({ devicesTruncated: true }).extend({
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

  const projectReading = HerdrReading.strict().extend({
    profile: HerdrProfileSession.shape.profile,
    ...HerdrProfileSession.pick({
      firstStreamId: true,
      assignmentRevision: true,
      releasedAt: true,
    }).partial().shape,
  });
  const HerdrProjectMonitoring = HerdrMonitoringSummary.extend({
    devices: boundedArray(
      DeviceSummary.extend({
        readings: boundedArray(projectReading, HERDR_MAX_BATCH),
        readingsTruncated: z.boolean(),
      }),
      herdrDeviceListLimit,
    ),
    associations: boundedArray(HerdrAssociation, herdrMonitoringLinkLimit),
    associationsTruncated: z.boolean(),
  });
  return { HerdrMonitoring, HerdrMonitoringSummary, HerdrMonitoringDetail, HerdrProjectMonitoring };
}

const finishedTurns = z.int().nonnegative();
export const {
  HerdrMonitoring,
  HerdrMonitoringSummary,
  HerdrMonitoringDetail,
  HerdrProjectMonitoring,
} = monitoringSchemas(true, finishedTurns, FlatProjectDisplay.shape);
export type HerdrProjectMonitoring = z.infer<typeof HerdrProjectMonitoring>;
export type HerdrMonitoring = z.infer<typeof HerdrMonitoring>;
export type HerdrMonitoringSummary = z.infer<typeof HerdrMonitoringSummary>;

export const HerdrMonitoringSummaryResponse = z.strictObject({ data: HerdrMonitoringSummary });
export const HerdrMonitoringDetailResponse = z.strictObject({ data: HerdrMonitoringDetail });

const client = monitoringSchemas(
  false,
  finishedTurns.optional(),
  FlatProjectDisplay.partial().shape,
);
// An error envelope cannot also be a successful result.
export const HerdrMonitoringSummaryReader = z.object({
  data: client.HerdrMonitoringSummary,
  error: z.never().optional(),
});
export const HerdrMonitoringDetailReader = z.object({
  data: client.HerdrMonitoringDetail,
  error: z.never().optional(),
});
