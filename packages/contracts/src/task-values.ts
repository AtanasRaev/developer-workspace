import { z } from "zod";

// Keep this browser entry point free of object schemas, which probe for eval at construction.
export const TASK_TYPES = ["FEATURE", "BUG"] as const;
export const TASK_PRIORITIES = ["LOW", "NORMAL", "HIGH"] as const;
export const TASK_STATUSES = ["TODO", "IN_PROGRESS", "DONE"] as const;

export const TaskType = z.enum(TASK_TYPES);
export type TaskType = z.infer<typeof TaskType>;
export const TaskPriority = z.enum(TASK_PRIORITIES);
export type TaskPriority = z.infer<typeof TaskPriority>;
export const TaskStatus = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof TaskStatus>;
export const TaskId = z.uuid();
export const MAX_TASK_REVISION = 2147483647;
export const TaskRevision = z.int().nonnegative().max(MAX_TASK_REVISION);

export const TASK_TITLE_MAX_LENGTH = 200;
export const TASK_DESCRIPTION_MAX_CODE_POINTS = 4_000;

// An escaped supplementary-plane code point uses 12 JSON bytes. Allow room for 4,000 such
// code points, an escaped title (at most 6 bytes per code unit), and the rest of the JSON.
export const TASK_WRITE_MAX_BODY_BYTES = 64 * 1024;

// The Unicode flag treats a paired surrogate as one code point outside this range.
const wellFormedTaskText = /^[^\u0000\uD800-\uDFFF]*$/u;

// JSON Schema counts code points. Each supplementary code point adds one UTF-16 code unit.
const supplementary = "[\\u{10000}-\\u{10FFFF}]";
const bmp = "[^\\u{10000}-\\u{10FFFF}]";
const titleLengthChecks = Array.from({ length: TASK_TITLE_MAX_LENGTH / 2 }, (_, index) => {
  const count = index + 1;
  return `(?!(?=[\\s\\S]{${TASK_TITLE_MAX_LENGTH + 1 - count}})(?:${bmp}*${supplementary}){${count}})`;
}).join("");

export const TaskTitle = z
  .string()
  .refine((value) => value.length <= TASK_TITLE_MAX_LENGTH)
  .regex(wellFormedTaskText)
  .trim()
  .min(1)
  .meta({
    maxLength: TASK_TITLE_MAX_LENGTH,
    pattern: `^(?=[\\s\\S]*\\S)${titleLengthChecks}${wellFormedTaskText.source.slice(1)}`,
    description: "At most 200 UTF-16 code units before trimming. Must contain a title.",
  });

export const TaskDescription = z
  .string()
  .max(TASK_DESCRIPTION_MAX_CODE_POINTS)
  .regex(wellFormedTaskText)
  .trim()
  .meta({
    description: "Plain text. At most 4,000 Unicode code points before trimming.",
  });
