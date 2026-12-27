import { z } from "zod";
import {
  HerdrDeviceItem,
  HerdrId,
  NewHerdrName,
  HerdrProvider,
  herdrAgentTypes,
} from "./herdr-values.ts";

const profileName = z.string().normalize("NFC").pipe(NewHerdrName);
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
  provider: HerdrProvider,
  agentType,
  startedAt: timestamp,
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
export const HerdrProfileList = z.object({ items: HerdrProfile.array(), hasMore: z.boolean() });
export const HerdrSessionList = z.object({
  items: HerdrProfileSession.array(),
  hasMore: z.boolean(),
});
export const HerdrSessionQuery = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000000).default(1),
});
export const HerdrProfileQuery = HerdrSessionQuery.extend({
  role: role.optional(),
  archived: z.enum(["true", "false", "all"]).default("false"),
});
export type HerdrProfileQuery = z.infer<typeof HerdrProfileQuery>;
export const CreateHerdrProfile = z.strictObject({
  name: profileName,
  role: role.default("UNSPECIFIED"),
});
export type CreateHerdrProfile = z.infer<typeof CreateHerdrProfile>;
export const DeletedHerdrProfile = z.object({ id: HerdrId });
export const DeleteHerdrProfile = z.strictObject({ revision });
export const UpdateHerdrProfile = DeleteHerdrProfile.extend({
  name: profileName.optional(),
  role: role.optional(),
  archived: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 1);
export type UpdateHerdrProfile = z.infer<typeof UpdateHerdrProfile>;

const confirmation = session.extend({
  profileId: HerdrId,
  profileRevision: revision,
  previousSessionId: HerdrId,
});
export const HerdrAssignmentInput = z.discriminatedUnion("action", [
  session.extend({
    action: z.literal("assign"),
    profileId: HerdrId,
    moveFrom: identity.optional(),
  }),
  session.extend({ action: z.literal("remove") }),
  session.extend({ action: z.literal("dismiss") }),
  z.strictObject({ action: z.literal("confirm"), items: confirmation.array().min(1).max(10) }),
]);
export type HerdrAssignmentInput = z.infer<typeof HerdrAssignmentInput>;
export const HerdrAssignmentResults = z.object({
  items: session.extend({ profileId: HerdrId.nullable() }).array(),
});
