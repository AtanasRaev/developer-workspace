import "server-only";
import { Prisma } from "@/generated/prisma/client";

// The work relation contains billable entries clipped to the requested range.
export function savedPrices(workspaceId: string) {
  return Prisma.sql`SELECT e."projectId",s.currency,s."rateAmount",
    greatest(e."startsAt",s."startsAt") AS "startsAt",
    least(e."endsAt",s."endsAt") AS "endsAt"
    FROM work e JOIN "TimeEntryPriceSegment" s
      ON s."workspaceId"=${workspaceId}::uuid AND s."entryId"=e.id
     AND s."startsAt"<e."endsAt" AND s."endsAt">e."startsAt" AND s.currency IS NOT NULL`;
}

export const clientBasis = {
  estimated: "currentProject",
  invoiced: "savedInvoice",
  received: "savedInvoice",
} as const;
