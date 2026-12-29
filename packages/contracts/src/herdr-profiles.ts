import { HerdrSessionLink } from "./herdr-links.ts";
import { z } from "zod";
import {
  HerdrDeviceItem,
  HerdrId,
  NewHerdrName,
  NewHerdrProfileName,
  HerdrProvider,
  herdrAgentTypes,
} from "./herdr-values.ts";

const role = z.enum(["UNSPECIFIED", "ORCHESTRATOR", "WORKER", "REVIEWER"]);
const revision = z.int().positive().max(2147483647);
const assignmentRevision = z.int().nonnegative().max(2147483647);
const timestamp = z.iso.datetime({ precision: 3 });
const agentType = z.enum(herdrAgentTypes);
const identity = z.strictObject({ deviceId: HerdrId, agentSessionId: HerdrId });
const session = identity.extend({ firstStreamId: HerdrId, assignmentRevision });
const summary = z.object({ id: HerdrId, name: NewHerdrName, role });
export const HerdrProfile = summary.extend({
  createdAt: timestamp,
  archivedAt: timestamp.nullable(),
  revision,
  liveSession: identity.nullable(),
});
export const HerdrProfileSession = session.extend({
  links: HerdrSessionLink.array().optional(),
  provider: HerdrProvider,
  agentType,
  startedAt: timestamp,
  firstAcceptedAt: timestamp,
  releasedAt: timestamp.nullable(),
  ended: z.boolean(),
  profile: summary.nullable(),
  suggestion: z
    .object({
      profile: summary,
      profileRevision: revision,
      previousSessionId: HerdrId,
      previousAgentType: agentType,
      agentType,
    })
    .nullable(),
});
export const HerdrDeviceWithProfiles = HerdrDeviceItem.extend({
  profileSessions: HerdrProfileSession.array().optional(),
});
export type HerdrProfileSession = z.infer<typeof HerdrProfileSession>;
// 98 bytes before base64url encoding (ISO timestamp, two separators and two UUIDs).
export const HerdrSessionQuery = z.strictObject({
  cursor: z.string().min(1).max(131).optional(),
});
export const HerdrProfileQuery = z.strictObject({
  role: role.optional(),
  archived: z.enum(["true", "false", "all"]).default("false"),
});
export type HerdrProfileQuery = z.infer<typeof HerdrProfileQuery>;
export const CreateHerdrProfile = z.strictObject({
  name: NewHerdrProfileName,
  role: role.default("UNSPECIFIED"),
});
export type CreateHerdrProfile = z.infer<typeof CreateHerdrProfile>;
export const DeletedHerdrProfile = z.object({ id: HerdrId });
export const DeleteHerdrProfile = z.strictObject({ revision });
export const UpdateHerdrProfile = DeleteHerdrProfile.extend({
  name: NewHerdrProfileName.optional(),
  role: role.optional(),
  archived: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 1);
export type UpdateHerdrProfile = z.infer<typeof UpdateHerdrProfile>;

const confirmation = session.extend({
  profileId: HerdrId,
  profileRevision: revision,
  previousSessionId: HerdrId,
});
const dismiss = session.extend({ action: z.literal("dismiss") });
const checkedDismiss = confirmation.extend(dismiss.shape);
const assign = session.extend({
  action: z.literal("assign"),
  profileId: HerdrId,
  profileRevision: revision.optional(),
  moveFrom: identity.optional(),
  replaceHistory: z.literal(true).optional(),
});
const remove = session.extend({ action: z.literal("remove") });
const confirm = z.strictObject({
  action: z.literal("confirm"),
  items: confirmation.array().min(1).max(10),
});

// Publish both strict dismissal forms. At runtime select one before validation
// so a partial check reports the missing fields instead of an invalid union.
const assignmentForms = z.xor([assign, remove, dismiss, checkedDismiss, confirm]);
export const HerdrAssignmentInput = z
  .discriminatedUnion("action", [
    assign,
    remove,
    z.looseObject({ action: z.literal("dismiss") }).transform((item, ctx) => {
      const checked =
        "profileId" in item || "profileRevision" in item || "previousSessionId" in item;
      const result = (checked ? checkedDismiss : dismiss).safeParse(item);
      if (result.success) return result.data;
      for (const issue of result.error.issues) ctx.addIssue({ ...issue });
      return z.NEVER;
    }),
    confirm,
  ])
  .meta({ oneOf: z.toJSONSchema(assignmentForms, { io: "input" }).oneOf });
export type HerdrAssignmentInput = z.infer<typeof HerdrAssignmentInput>;
export const HerdrAssignmentResults = z.object({
  items: session.extend({ profileId: HerdrId.nullable() }).array(),
});
