import { z } from "zod";
import { ListWorkspacesQuery } from "./v1";

export const PlatformRole = z.enum(["USER", "ADMIN"]);
export const Plan = z.enum(["FREE", "PRO"]);
export type Plan = z.infer<typeof Plan>;
export const PlanGrantSource = z.enum(["ADMIN_GRANT"]);

export const MAX_PLAN_REASON_LENGTH = 240;
export const MAX_ADMIN_EMAIL_PREFIX_LENGTH = 254;

export const ListAdminUsersQuery = ListWorkspacesQuery.extend({
  emailPrefix: z
    .string()
    .max(MAX_ADMIN_EMAIL_PREFIX_LENGTH)
    .trim()
    .refine((value) => !value.includes("\u0000"))
    .optional(),
});
export const ListPlanGrantsQuery = ListWorkspacesQuery.extend({
  cursor: z.base64url().max(96).optional(),
});

export const AdminUserParams = z.object({ userId: z.uuid() });
export const PlanGrantParams = AdminUserParams.extend({ grantId: z.uuid() });

export const CreatePlanGrantInput = z.strictObject({
  plan: Plan,
  endsAt: z.iso.datetime({ offset: true }).optional(),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(MAX_PLAN_REASON_LENGTH)
    .refine((reason) => !reason.includes("\u0000")),
});
export type CreatePlanGrantInput = z.infer<typeof CreatePlanGrantInput>;

export const EffectivePlan = z.object({
  plan: Plan,
  grantId: z.uuid().nullable(),
  endsAt: z.iso.datetime().nullable(),
});
export type EffectivePlan = z.infer<typeof EffectivePlan>;

export const AdminUserItem = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
  role: PlatformRole,
  effectivePlan: EffectivePlan,
  createdAt: z.iso.datetime(),
});

export const PlanGrantItem = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  plan: Plan,
  source: PlanGrantSource,
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
  revokedBy: z.uuid().nullable(),
  grantedBy: z.uuid(),
  reason: z.string(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const AdminUserGrants = z.object({
  user: AdminUserItem,
  grants: PlanGrantItem.array(),
});

export type ListAdminUsersQuery = z.infer<typeof ListAdminUsersQuery>;

export type ListPlanGrantsQuery = z.infer<typeof ListPlanGrantsQuery>;

export type AdminUserItem = z.infer<typeof AdminUserItem>;

export type PlanGrantItem = z.infer<typeof PlanGrantItem>;
