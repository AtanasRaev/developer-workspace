import { z } from "zod";

export const ClientId = z.uuid();
export const ClientName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => value.length <= 200)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u);
