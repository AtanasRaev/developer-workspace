import { z } from "zod";
import { TaskId } from "./task-values";
import { WORK_DESCRIPTION_LIMIT, WORK_DESCRIPTION_LINE } from "./work-description-values";

const line = z.string().regex(WORK_DESCRIPTION_LINE);
export const WorkDescription = line
  .refine(
    (value) =>
      value === value.trim() && value.length > 0 && [...value].length <= WORK_DESCRIPTION_LIMIT,
  )
  .nullable();
export const WorkDetails = z.strictObject({
  taskId: TaskId.nullable(),
  description: line
    .trim()
    .refine((value) => [...value].length <= WORK_DESCRIPTION_LIMIT)
    .transform((value) => value || null)
    .nullable(),
});
export const WorkTask = z.object({ id: TaskId, title: z.string() });
