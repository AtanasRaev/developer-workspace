import { z } from "zod";
import { TaskId } from "./task-values";

const line = z.string().regex(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]*$/u);
export const WorkDescription = line
  .refine((value) => value === value.trim() && value.length > 0 && [...value].length <= 200)
  .nullable();
export const WorkDetails = z.strictObject({
  taskId: TaskId.nullable(),
  description: line
    .trim()
    .refine((value) => [...value].length <= 200)
    .transform((value) => value || null)
    .nullable(),
});
export const WorkTask = z.object({ id: TaskId, title: z.string() });
