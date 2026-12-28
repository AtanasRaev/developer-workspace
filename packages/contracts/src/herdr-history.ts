import { ProjectResponseName, ProjectDisplay, FlatProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { HerdrProfile } from "./herdr-profiles.ts";
import { HerdrId, herdrAgentTypes } from "./herdr-values.ts";

const period = z.enum(["day", "week", "month"]);
const agentType = z.enum(herdrAgentTypes);
const role = HerdrProfile.shape.role;
const date = z.iso.date();
const time = z.iso.datetime({ precision: 3 });

export const HerdrHistoryQuery = z
  .strictObject({
    period: period.default("day"),
    date: date.optional(),
    groupBy: z.enum(["agentType", "profile", "role", "project", "device"]).default("agentType"),
    deviceId: HerdrId.optional(),
    profileId: HerdrId.optional(),
    projectId: z.uuid().toLowerCase().optional(),
    role: role.optional(),
    agentType: agentType.optional(),
    detail: z.enum(["true", "false"]).optional(),
  })
  .refine((q) => q.detail !== "true" || q.period === "day");
export type HerdrHistoryQuery = z.infer<typeof HerdrHistoryQuery>;

const count = z.int().nonnegative();
const totals = z
  .strictObject({
    workingMs: count,
    waitingMs: count,
    idleMs: count,
    doneMs: count,
    noDataMs: count,
    sessions: count,
    finishedTurns: count,
    attentionEvents: count,
  })
  .describe(
    "Agent time in milliseconds. Concurrent agents add time separately. Each session counts once per period.",
  );
const days = totals.extend({ date, observed: z.boolean() }).array().max(31);
const named = z.strictObject({ id: z.uuid(), name: z.string(), archived: z.boolean() });
const lane = z.strictObject({
  device: z.strictObject({ id: HerdrId, name: z.string().nullable(), revoked: z.boolean() }),
  agentSessionId: HerdrId,
  streamId: HerdrId.nullable(),
  agentType,
  profile: named.extend({ role, releasedAt: time.nullable() }).nullable(),
  projects: named.extend({ name: ProjectResponseName, ...ProjectDisplay.shape }).array(),
  intervals: z
    .strictObject({
      state: z.enum(["working", "waiting", "idle", "done", "noData"]),
      start: time,
      end: time,
    })
    .array()
    .max(3000),
  marks: z.strictObject({ kind: z.enum(["finished", "attention"]), time }).array(),
});
export type HistoryLane = z.infer<typeof lane>;
export const HerdrHistory = z.strictObject({
  period,
  timeZone: z.string(),
  from: date,
  to: date,
  asOf: time,
  totals,
  days,
  groups: z
    .strictObject({
      key: z.string(),
      label: z.string(),
      ...FlatProjectDisplay.partial().shape,
      archived: z.boolean().optional(),
      totals,
      days,
    })
    .array()
    .max(50)
    .describe("A session counts in full for each linked project and once in the overall totals."),
  complete: z.boolean(),
  incomplete: z.strictObject({ date, reason: z.enum(["pending", "tooLarge"]) }).array(),
  truncated: z.boolean(),
  detailAvailable: z.boolean().optional(),
  lanes: lane.array().max(60).optional(),
});
export type HerdrHistory = z.infer<typeof HerdrHistory>;
