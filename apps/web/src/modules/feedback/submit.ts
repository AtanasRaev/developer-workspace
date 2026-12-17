import "server-only";
import type { CreateFeedbackInput } from "@devws/contracts";
import { version } from "../../../package.json";
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import { getDb } from "@/lib/db";

export const FEEDBACK_PER_MINUTE = 5;

const feedbackItemSelect = {
  id: true,
  category: true,
  status: true,
  message: true,
  createdAt: true,
} as const;

export function stripFeedbackPagePath(value: string) {
  return value.split(/[?#]/, 1)[0]!;
}

export async function submitFeedback(userId: string, input: CreateFeedbackInput) {
  const { row, status } = await getDb().$transaction(async (tx) => {
    const submissionId = input.submissionId?.toLowerCase();
    if (submissionId) {
      // Wait for a concurrent request for this draft before checking the limit.
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${`feedback:${userId}:${submissionId}`}, 0))
      `;
      const saved = await tx.feedback.findUnique({
        where: { userId_submissionId: { userId, submissionId } },
        select: feedbackItemSelect,
      });
      if (saved) return { row: saved, status: 200 as const };
    }

    await limitRequestsPerMinute(`feedback|${userId}`, FEEDBACK_PER_MINUTE, tx);
    const commit = process.env.VERCEL_GIT_COMMIT_SHA;
    const appVersion = commit && /^[0-9a-f]{40}$/i.test(commit) ? commit : version;
    const saved = await tx.feedback.create({
      data: {
        userId,
        submissionId,
        category: input.category,
        message: input.message,
        pagePath: input.pagePath === undefined ? null : stripFeedbackPagePath(input.pagePath),
        appVersion,
      },
      select: feedbackItemSelect,
    });
    return { row: saved, status: 201 as const };
  });
  return { data: { ...row, createdAt: row.createdAt.toISOString() }, status };
}
