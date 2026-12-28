import { ProjectResponseName, ProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { ProjectCurrency } from "./project-values";
import { TeamWorkspaceName, WorkspaceId } from "./workspace-values";

/** Success envelope: `{ data }`. */
export const dataEnvelope = <T extends z.ZodType>(data: T) => z.object({ data });

export const Pagination = z.object({ nextCursor: z.string().nullable() });
export type Pagination = z.infer<typeof Pagination>;

/** List envelope: `{ data, pagination }`. */
export const listEnvelope = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), pagination: Pagination });

export const WorkspaceType = z.enum(["PERSONAL", "TEAM"]);
export type WorkspaceType = z.infer<typeof WorkspaceType>;

export const WorkspaceRole = z.enum(["OWNER", "ADMIN", "MEMBER", "VIEWER"]);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

export const ChangeNameInput = z.strictObject({ name: TeamWorkspaceName });

export const CreateTeamWorkspaceInput = z.strictObject({
  name: TeamWorkspaceName,
  creationKey: z.uuid(),
});
export type CreateTeamWorkspaceInput = z.infer<typeof CreateTeamWorkspaceInput>;

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;

export const WorkspaceIdParams = z.object({ id: WorkspaceId });
export type WorkspaceIdParams = z.infer<typeof WorkspaceIdParams>;

/**
 * Query of `GET /api/v1/workspaces`. `limit` is a decimal string from 1 to 100. The server uses
 * `DEFAULT_PAGE_LIMIT` when it is missing. `cursor` is opaque; the server decodes it.
 */
export const ListWorkspacesQuery = z.object({
  limit: z
    .string()
    .regex(/^\d{1,3}$/)
    .transform(Number)
    .pipe(z.int().min(1).max(MAX_PAGE_LIMIT))
    .optional(),
  cursor: z.base64url().max(64).optional(),
});
export type ListWorkspacesQuery = z.infer<typeof ListWorkspacesQuery>;

export const WorkspaceListItem = z.object({
  id: z.uuid(),
  name: z.string(),
  slug: z.string(),
  type: WorkspaceType,
  role: WorkspaceRole,
  createdAt: z.iso.datetime(),
  membershipVersion: z.uuidv4().nullable().optional(),
});
export type WorkspaceListItem = z.infer<typeof WorkspaceListItem>;

export const WorkspaceDetail = WorkspaceListItem.extend({ ownerId: z.uuid() });
export type WorkspaceDetail = z.infer<typeof WorkspaceDetail>;

export const TeamMemberItem = z.object({
  userId: z.uuid(),
  name: z.string(),
  role: WorkspaceRole,
  membershipVersion: z.uuidv4().nullable(),
});

export const RemoveTeamMemberInput = z.strictObject({
  userId: TeamMemberItem.shape.userId,
  membershipVersion: TeamMemberItem.shape.membershipVersion,
});
export type RemoveTeamMemberInput = z.infer<typeof RemoveTeamMemberInput>;
export const RemoveTeamMemberResult = TeamMemberItem.pick({ userId: true });

export const LeaveTeamInput = z.strictObject({
  membershipVersion: TeamMemberItem.shape.membershipVersion,
});
export type LeaveTeamInput = z.infer<typeof LeaveTeamInput>;

export const TransferTeamOwnershipInput = RemoveTeamMemberInput;
export type TransferTeamOwnershipInput = z.infer<typeof TransferTeamOwnershipInput>;
export const TransferTeamOwnershipResult = z.object({ ownerId: z.uuid() });

export const WorkStatusSharing = z.strictObject({
  shareWorkStatus: z.boolean(),
});
export const WorkStatusSettings = WorkStatusSharing.extend({
  ...LeaveTeamInput.shape,
  shareWorkProject: z.boolean(),
});
export const WorkStatusPreference = WorkStatusSettings.partial({ shareWorkProject: true }).refine(
  ({ shareWorkStatus, shareWorkProject }) => shareWorkStatus || !shareWorkProject,
  { path: ["shareWorkProject"], message: "Project sharing requires work status sharing." },
);
export type WorkStatusPreference = z.infer<typeof WorkStatusPreference>;
export const SharedWorkStatuses = z.array(
  z.strictObject({
    userId: z.uuid(),
    name: z.string(),
    state: z.enum(["Working", "Paused"]),
    project: z
      .strictObject({ id: z.uuid(), name: ProjectResponseName, ...ProjectDisplay.shape })
      .nullable(),
  }),
);
export type SharedWorkStatuses = z.infer<typeof SharedWorkStatuses>;

export const PresenceSharing = z.strictObject({
  shareOnlinePresence: z.boolean(),
});
export const PresenceActivity = LeaveTeamInput;
export const PresencePreference = PresenceSharing.extend(PresenceActivity.shape);
export type PresencePreference = z.infer<typeof PresencePreference>;
export const LastActiveSharing = z.strictObject({ shareLastActive: z.boolean() });
export const LastActivePreference = LastActiveSharing.extend(PresenceActivity.shape);
export type LastActivePreference = z.infer<typeof LastActivePreference>;
export const OnlineTeamMembers = z.array(
  z.strictObject({
    userId: z.uuid(),
    name: z.string(),
  }),
);
export type OnlineTeamMembers = z.infer<typeof OnlineTeamMembers>;

export const TeamOverviewItem = z.strictObject({
  ...TeamMemberItem.pick({ userId: true, name: true, role: true }).shape,
  isYou: z.boolean(),
  online: z.literal(true).nullable(),
  lastActive: z.enum(["last_hour", "last_24_hours", "last_7_days", "older"]).nullable(),
  workStatus: SharedWorkStatuses.element.shape.state.nullable(),
  project: SharedWorkStatuses.element.shape.project,
});
export type TeamOverviewItem = z.infer<typeof TeamOverviewItem>;

export const AccountEmailVerificationInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("request") }),
  z.strictObject({ action: z.literal("confirm"), code: z.string().regex(/^[0-9a-f]{32}$/) }),
]);
export const AccountEmailVerificationResult = z.object({
  status: z.enum(["sent", "verified"]),
});

export const TeamInvitationId = z.uuidv4();
export const IssueTeamInvitation = z.strictObject({
  email: z
    .string()
    .max(254)
    .pipe(z.email())
    .transform((email) => email.toLowerCase()),
});
export const TeamInvitationAction = z.strictObject({ invitationId: TeamInvitationId });
export const TeamInvitationResult = z.object({ id: TeamInvitationId });
export const OutgoingTeamInvitation = TeamInvitationResult.extend({
  email: z.email(),
  expiresAt: z.iso.datetime(),
});
export const IncomingTeamInvitation = TeamInvitationResult.extend({
  workspaceName: z.string(),
  expiresAt: z.iso.datetime(),
});

export const Appearance = z.enum(["SYSTEM", "LIGHT", "DARK"]);

export const ChangePreferences = z
  .strictObject({
    timezone: z
      .string()
      .min(1)
      .max(64)
      .regex(/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/)
      .optional(),
    currency: ProjectCurrency.optional(),
    appearance: Appearance.optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined))
  .meta({ minProperties: 1 });
export type ChangePreferences = z.infer<typeof ChangePreferences>;

export const MeResponse = z.object({
  user: z.object({
    id: z.uuid(),
    name: z.string(),
    email: z.string(),
    image: z.string().nullable(),
    createdAt: z.iso.datetime(),
  }),
  preferences: z.object({
    timezone: z.string(),
    currency: z.string(),
    appearance: Appearance,
  }),
});
export type MeResponse = z.infer<typeof MeResponse>;

export const HealthResponse = z.object({ status: z.literal("ok") });
export type HealthResponse = z.infer<typeof HealthResponse>;

export const ReadyResponse = z.object({ status: z.literal("ready") });
export type ReadyResponse = z.infer<typeof ReadyResponse>;
