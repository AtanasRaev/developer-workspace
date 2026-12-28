import { ProjectResponseName, ProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { HerdrId, HerdrProvider, herdrAgentTypes } from "./herdr-values.ts";

const id = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .pipe(z.string().refine((value) => BigInt(value) <= 9223372036854775807n));
const kind = z.enum(["attention", "finished", "error"]);
const state = z.enum(["current", "resolved", "historical"]);
const time = z.iso.datetime({ precision: 3 }).refine((s) => !s.startsWith("0000"));
const named = z.strictObject({ id: z.uuid(), name: z.string() });
export const HerdrAlert = z.strictObject({
  id,
  kind,
  state,
  observedAt: time,
  receivedAt: time,
  resolvedAt: time.nullable(),
  read: z.boolean(),
  device: z.strictObject({ id: HerdrId, name: z.string().nullable(), revoked: z.boolean() }),
  agent: z.strictObject({
    session: HerdrId,
    type: z.enum(herdrAgentTypes),
    provider: HerdrProvider,
  }),
  profile: named.nullable(),
  project: named.extend({ name: ProjectResponseName, ...ProjectDisplay.shape }).nullable(),
});
export type HerdrAlert = z.infer<typeof HerdrAlert>;
export const HerdrAlertsQuery = z
  .strictObject({
    state: state.optional(),
    kind: kind.optional(),
    deviceId: HerdrId.optional(),
    agentSessionId: HerdrId.optional(),
    profileId: HerdrId.optional(),
    from: time.optional(),
    to: time.optional(),
    cursor: z
      .string()
      .max(44)
      .transform((s) => s.split("~"))
      .pipe(z.tuple([time, id]))
      .optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to);
export type HerdrAlertsQuery = z.infer<typeof HerdrAlertsQuery>;
export const HerdrAlertSummary = z.strictObject({
  unread: z.union([z.int().min(0).max(100), z.literal("more")]),
  current: z.int().nonnegative(),
  newestId: id.nullable(),
});
export const ReadHerdrAlerts = z.strictObject({ through: id });
export const HerdrAlertPreferences = z.strictObject({
  attention: z.boolean(),
  errors: z.boolean(),
  finished: z.boolean(),
});
export const ChangeHerdrAlertPreferences = HerdrAlertPreferences.partial()
  .refine((input) => Object.keys(input).length > 0)
  .meta({ minProperties: 1 });
