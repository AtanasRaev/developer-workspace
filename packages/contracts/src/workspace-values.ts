import { z } from "zod";

export const WorkspaceId = z.uuid();

export const TeamWorkspaceName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u);
