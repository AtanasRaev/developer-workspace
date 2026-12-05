import { z } from "zod";

export const GitBranchName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp} ~^:?*[\\]+$/u)
  .refine(
    (branch) =>
      branch !== "HEAD" &&
      !branch.startsWith("-") &&
      !branch.endsWith(".") &&
      !branch.includes("..") &&
      !branch.includes("@{") &&
      branch
        .split("/")
        .every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock")),
  );

export const GitContext = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("named"), branch: GitBranchName }),
  z.strictObject({ state: z.literal("detached") }),
  z.strictObject({ state: z.literal("unborn"), branch: GitBranchName }),
]);
export type GitContext = z.infer<typeof GitContext>;

export const TimerRevision = z.int().nonnegative().max(2147483647);

export const TerminalStartInput = z.strictObject({
  action: z.literal("start"),
  projectId: z.uuid(),
  revision: TimerRevision,
  requestKey: z.uuid(),
  gitContext: GitContext,
});
export type TerminalStartInput = z.infer<typeof TerminalStartInput>;

export const TerminalTimerQuery = z.object({ projectId: z.uuid().optional() });

const terminalTransition = { revision: TimerRevision, requestKey: z.uuid() };
export const TerminalControlInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["pause", "resume"]), ...terminalTransition }),
  z.strictObject({ action: z.literal("stop"), ...terminalTransition, billable: z.literal(false) }),
]);
export type TerminalControlInput = z.infer<typeof TerminalControlInput>;

export const TerminalTimerSnapshot = z.object({
  revision: TimerRevision,
  state: z.enum(["idle", "running", "paused"]),
  projectMatches: z.boolean().optional(),
  control: z.boolean().optional(),
});
export type TerminalTimerSnapshot = z.infer<typeof TerminalTimerSnapshot>;

export const TerminalControlResult = TerminalTimerSnapshot.extend({ replayed: z.boolean() });
export type TerminalControlResult = z.infer<typeof TerminalControlResult>;
export const TerminalStartResult = TerminalTimerSnapshot.extend({
  startedRequest: z.boolean(),
  replayed: z.boolean().optional(),
});
export type TerminalStartResult = z.infer<typeof TerminalStartResult>;

export const TerminalTokenSecret = z
  .string()
  .regex(/^dwst_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);

export const TaskReadTokenSecret = z
  .string()
  .regex(/^dwsq_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);

export const TerminalTokenPurpose = z.enum(["TIMER", "TASK_READ"]);
export type TerminalTokenPurpose = z.infer<typeof TerminalTokenPurpose>;

export const TerminalTokenSummary = z.object({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().nullable(),
  purpose: TerminalTokenPurpose,
  control: z.boolean(),
});
export type TerminalTokenSummary = z.infer<typeof TerminalTokenSummary>;

export const TerminalTokenList = z.array(TerminalTokenSummary);
export const IssuedTerminalToken = TerminalTokenSummary.extend({
  token: z.union([TerminalTokenSecret, TaskReadTokenSecret]),
});
export type IssuedTerminalToken = z.infer<typeof IssuedTerminalToken>;

export const TerminalTokenIssueInput = z.union([
  z.strictObject({
    purpose: z.literal("TIMER").default("TIMER"),
    control: z.boolean().default(false),
  }),
  z.strictObject({ purpose: z.literal("TASK_READ"), control: z.literal(false).default(false) }),
]);
export type TerminalTokenIssueInput = z.infer<typeof TerminalTokenIssueInput>;

export const TerminalTokenWriteInput = z.strictObject({});
