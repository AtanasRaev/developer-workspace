import "server-only";
import type { CreateFeedbackInput } from "@devws/contracts";
import { version } from "../../../package.json";
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import { getDb } from "@/lib/db";

export const FEEDBACK_PER_MINUTE = 5;

export function stripFeedbackPagePath(value: string) {
  return value.split(/[?#]/, 1)[0]!;
}

export async function submitFeedback(userId: string, input: CreateFeedbackInput) {
  await limitRequestsPerMinute(`feedback|${userId}`, FEEDBACK_PER_MINUTE);
  const commit = process.env.VERCEL_GIT_COMMIT_SHA;
  const appVersion = commit && /^[0-9a-f]{40}$/i.test(commit) ? commit : version;
  const saved = await getDb().feedback.create({
    data: {
      userId,
      category: input.category,
      message: input.message,
      pagePath: input.pagePath === undefined ? null : stripFeedbackPagePath(input.pagePath),
      appVersion,
    },
    select: { id: true, category: true, status: true, message: true, createdAt: true },
  });
  return { ...saved, createdAt: saved.createdAt.toISOString() };
}
