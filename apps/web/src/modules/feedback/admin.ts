import "server-only";
import type { UpdateFeedbackInput } from "@devws/contracts";
import type { FeedbackStatus } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { lockPlatformAdmin } from "@/modules/plans/authorization";
import { adminDetailSelect, adminFeedbackDetail } from "./queries";

export async function updateFeedback(actorId: string, id: string, input: UpdateFeedbackInput) {
  return getDb().$transaction(async (tx) => {
    await lockPlatformAdmin(tx, actorId);
    // Compare each change with the saved status after other writes to this row finish.
    const [current] = await tx.$queryRaw<
      { userId: string; status: FeedbackStatus; adminNote: string | null }[]
    >`
      SELECT "userId", status, "adminNote" FROM "Feedback" WHERE id = ${id}::uuid FOR NO KEY UPDATE
    `;
    if (!current) throw new ApiError("NOT_FOUND");
    const statusChanged = input.status !== undefined && input.status !== current.status;
    const noteChanged = input.adminNote !== undefined && input.adminNote !== current.adminNote;
    const changed = statusChanged || noteChanged;
    const row = changed
      ? await tx.feedback.update({ where: { id }, data: input, select: adminDetailSelect })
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
