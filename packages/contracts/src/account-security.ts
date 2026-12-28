import { z } from "zod";
import { ErrorResponse } from "./errors";

export const passwordLength = { min: 15, max: 128 };

// Better Auth and password recovery count UTF-16 code units.
export const ChangePasswordInput = z.strictObject({
  currentPassword: z.string().min(1).meta({ writeOnly: true }),
  newPassword: z
    .string()
    .refine((value) => value.length >= passwordLength.min && value.length <= passwordLength.max)
    .meta({ writeOnly: true, description: "Use 15 to 128 UTF-16 code units." }),
  revokeDevices: z.boolean(),
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordInput>;

export const RevokedSessions = z.object({ sessions: z.int().nonnegative() });
export const PasswordChangeResult = RevokedSessions.extend({
  tokens: z.int().nonnegative(),
  devices: z.int().nonnegative(),
});

export const PasswordChangeError = z.enum(["WRONG_CURRENT_PASSWORD", "PASSWORD_UNCHANGED"]);
export const PasswordChangeErrorResponse = z.union([
  ErrorResponse,
  z.object({
    error: z.object({
      code: PasswordChangeError,
      message: z.literal("The password could not be changed."),
      requestId: z.uuid(),
    }),
  }),
]);
