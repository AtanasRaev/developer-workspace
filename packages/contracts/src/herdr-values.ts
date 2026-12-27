import { z } from "zod";

export const HERDR_INTAKE_PATH = "/api/v1/herdr/intake";
export const HERDR_BASELINE_BOUND_HEADER = "herdr-baseline-bound";
export const HERDR_MINIMUM_BASELINE_HEADER = "herdr-minimum-baseline-at";
export const HERDR_MAX_BODY_BYTES = 96 * 1024;
export const HERDR_MAX_BATCH = 256;
export const HerdrProvider = z.enum(["herdr", "herdr-core"]);
export const herdrAgentTypes = ["claude", "codex", "opencode", "pi", "unknown"] as const;
export const herdrAgentStatuses = ["idle", "working", "blocked", "done", "unknown"] as const;

export const HerdrId = z
  .uuidv4()
  .refine((value) => value === value.toLowerCase())
  .meta({
    pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
  });
export const HerdrCredential = z
  .string()
  .regex(
    /^herdr1\.([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/,
  );

const timestamp = z.iso.datetime({ precision: 3 }).refine((value) => {
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
});
export const HerdrSlotId = z.string().regex(/^[0-9a-f]{64}$/);
const observation = z.strictObject({
  provider: HerdrProvider,
  agentSessionId: HerdrId,
  slotId: HerdrSlotId.optional(),
  observationId: HerdrId,
  agentType: z.enum(herdrAgentTypes),
  status: z.enum(herdrAgentStatuses),
  observedAt: timestamp,
  order: z.int().positive(),
});

const envelope = z.strictObject({
  version: z.literal(1),
  submissionId: HerdrId,
  streamId: HerdrId,
  sentAt: timestamp,
  sequence: z.int().min(1).max(2_147_483_647),
});

const observations = observation.array().max(HERDR_MAX_BATCH);

export const HerdrSubmissionInput = z
  .discriminatedUnion("kind", [
    envelope.extend({
      kind: z.literal("baseline"),
      sequence: z.literal(0),
      gapBeforeBaseline: z.boolean(),
      durableSessions: z.literal(true).optional(),
      endedSessionIds: HerdrId.array().max(HERDR_MAX_BATCH).optional(),
      observations: observation
        .extend({ projectId: z.uuid().optional() })
        .array()
        .max(HERDR_MAX_BATCH),
    }),
    envelope.extend({ kind: z.literal("observations"), observations: observations.min(1) }),
    envelope.extend({ kind: z.literal("heartbeat") }),
    envelope.extend({ kind: z.literal("gap") }),
  ])
  .refine((input) => {
    if (!("observations" in input)) return true;
    const durable =
      input.kind === "baseline"
        ? input.durableSessions === true
        : input.observations[0]?.slotId !== undefined;
    const ids = new Set<string>();
    if (input.kind === "baseline" && input.endedSessionIds !== undefined) {
      if (!durable || new Set(input.endedSessionIds).size !== input.endedSessionIds.length)
        return false;
    }
    let order = 0;
    for (const record of input.observations) {
      const age = Date.parse(input.sentAt) - Date.parse(record.observedAt);
      if (
        record.provider !== input.observations[0]!.provider ||
        (record.slotId !== undefined) !== durable ||
        (!durable && "projectId" in record) ||
        ids.has(record.observationId) ||
        record.order <= order ||
        age < 0 ||
        age > (input.kind === "baseline" ? 0 : 60_000)
      ) {
        return false;
      }
      ids.add(record.observationId);
      order = record.order;
    }
    return true;
  });
export type HerdrSubmissionInput = z.infer<typeof HerdrSubmissionInput>;

// Reject controls before trimming. PostgreSQL char_length also counts Unicode code points.
const nameText = z.string().regex(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]+$/u);
function checkedName(text: z.ZodString) {
  return text
    .trim()
    .min(1)
    .refine((value) => Array.from(value).length <= 60);
}
const HerdrDeviceName = checkedName(nameText).meta({ maxLength: 60 });

// Keep historical names readable even when they have no visible base character.
const hasVisibleCharacter = (value: string) =>
  /[^\p{Default_Ignorable_Code_Point}\p{C}\p{M}\p{Z}\u2800]/u.test(value);
export const NewHerdrName = HerdrDeviceName.refine(hasVisibleCharacter);
export const NewHerdrProfileName = checkedName(nameText.normalize("NFC"))
  .refine(hasVisibleCharacter)
  .describe(
    "The name must contain a visible character. The limit is 60 Unicode code points after NFC normalization and trimming.",
  );

export const HerdrEnrollmentInput = z.strictObject({
  enroll: z.literal(true),
  name: NewHerdrName.optional(),
});
export const RenameHerdrDeviceInput = z.strictObject({ name: NewHerdrName.nullable() });

export const HerdrDeviceItem = z.object({
  name: HerdrDeviceName.nullable().optional(),
  id: HerdrId,
  createdAt: timestamp,
  revokedAt: timestamp.nullable(),
});
export type HerdrDeviceItem = z.infer<typeof HerdrDeviceItem>;
