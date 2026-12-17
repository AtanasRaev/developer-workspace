import "server-only";
import type { UpdateFeedbackInput } from "@devws/contracts";
import type { FeedbackStatus } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { lockPlatformAdmin } from "@/modules/plans/authorization";
import { adminDetailSelect, adminFeedbackDetail } from "./queries";

export async function updateFeedback(
  actorId: string,
  id: string,
  input: UpdateFeedbackInput,
  expectedUpdatedAt: string,
) {
  return getDb().$transaction(async (tx) => {
    await lockPlatformAdmin(tx, actorId);
    // Read the saved values after other writes to this row finish.
    const [current] = await tx.$queryRaw<
      { userId: string; status: FeedbackStatus; adminNote: string | null; updatedAt: Date }[]
    >`
      SELECT "userId", status, "adminNote", "updatedAt"
      FROM "Feedback" WHERE id = ${id}::uuid FOR NO KEY UPDATE
    `;
    if (!current) throw new ApiError("NOT_FOUND");
    if (expectedUpdatedAt !== current.updatedAt.toISOString()) {
      throw new ApiError("CONFLICT");
    }
    const adminNote =
      typeof input.adminNote === "string" ? input.adminNote.trim() : input.adminNote;
    const statusChanged = input.status !== undefined && input.status !== current.status;
    const noteChanged = adminNote !== undefined && adminNote !== current.adminNote;
    const changed = statusChanged || noteChanged;
    const row = changed
      ? await tx.feedback.update({
          where: { id },
          // Each write advances the timestamp, even within the same millisecond.
          data: {
            status: input.status,
            adminNote,
            updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)),
          },
          select: adminDetailSelect,
        })
      : await tx.feedback.findUniqueOrThrow({ where: { id }, select: adminDetailSelect });
    if (statusChanged) {
      await tx.platformAuditEvent.createMany({
        data: {
          actorId,
          targetUserId: current.userId,
          action: "FEEDBACK_STATUS_CHANGED",
          feedbackId: id,
          previousFeedbackStatus: current.status,
          newFeedbackStatus: row.status,
          createdAt: row.updatedAt,
        },
      });
    }
    return adminFeedbackDetail(row);
  });
}
