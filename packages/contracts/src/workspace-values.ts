import { z } from "zod";

export const WorkspaceId = z.uuid();

export const TeamWorkspaceName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u)
  .meta({
    maxLength: undefined,
    pattern: String.raw`^\s*(?=\S)[^\p{Cc}\p{Cs}]{1,200}\s*$`,
    description: "After trimming, use 1 to 200 Unicode code points without control characters.",
  });
