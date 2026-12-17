import "server-only";
import {
  DEFAULT_PAGE_LIMIT,
  type FeedbackPageQuery,
  type ListAdminFeedbackQuery,
} from "@devws/contracts";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";

const cursorShape = z.tuple([z.iso.datetime({ precision: 3 }), z.uuid()]);
const previewSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const previewLimit = 120;

function feedbackPreview(message: string) {
  if (message.length <= previewLimit) return message;
  let count = 0;
  for (const { index } of previewSegmenter.segment(message)) {
    if (count === previewLimit) return `${message.slice(0, index)}…`;
    count++;
  }
  return message;
}

function pageFilter(cursor: string | undefined): Prisma.FeedbackWhereInput {
  if (!cursor) return {};
  const raw = Buffer.from(cursor, "base64url").toString("utf8");
  const parsed = cursorShape.safeParse(raw.split("|"));
  if (parsed.success && encodeCursor(raw) === cursor) {
    const [stamp, id] = parsed.data;
    const createdAt = new Date(stamp);
    if (createdAt.toISOString() === stamp && id === id.toLowerCase()) {
      return { OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }] };
    }
  }
  throw new ApiError("VALIDATION_ERROR", {
    details: [{ path: ["cursor"], code: "invalid_cursor" }],
  });
}

const summarySelect = { id: true, category: true, status: true, createdAt: true } as const;

export const adminDetailSelect = {
  ...summarySelect,
  message: true,
  pagePath: true,
  appVersion: true,
  adminNote: true,
  updatedAt: true,
  user: { select: { id: true, name: true, email: true } },
} satisfies Prisma.FeedbackSelect;

async function listFeedback(
  filters: Prisma.FeedbackWhereInput,
  { limit = DEFAULT_PAGE_LIMIT, cursor }: FeedbackPageQuery,
) {
  const items = await getDb().feedback.findMany({
    where: { ...filters, ...pageFilter(cursor) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { message: true, ...summarySelect },
    take: limit + 1,
  });
  const last = items[limit - 1];
  return {
    data: items.slice(0, limit).map((item) => ({
      ...item,
      createdAt: item.createdAt.toISOString(),
    })),
    pagination: {
      nextCursor:
        items.length > limit && last
          ? encodeCursor(`${last.createdAt.toISOString()}|${last.id}`)
          : null,
    },
  };
}

export function listOwnFeedback(userId: string, query: FeedbackPageQuery) {
  return listFeedback({ userId }, query);
}

export async function listAdminFeedback({ status, category, ...query }: ListAdminFeedbackQuery) {
  const result = await listFeedback({ status, category }, query);
  return {
    ...result,
    data: result.data.map(({ message, ...item }) => ({
      ...item,
      preview: feedbackPreview(message),
    })),
  };
}

export function adminFeedbackDetail(
  row: Prisma.FeedbackGetPayload<{ select: typeof adminDetailSelect }>,
) {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

export async function getAdminFeedback(id: string) {
  const row = await getDb().feedback.findUnique({ where: { id }, select: adminDetailSelect });
  return row ? adminFeedbackDetail(row) : null;
}
