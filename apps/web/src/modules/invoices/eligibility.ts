import "server-only";
import { Prisma } from "@/generated/prisma/client";

export const unclaimedBillable = Prisma.sql`e.billable IS TRUE AND NOT EXISTS (
  SELECT 1 FROM "InvoiceLine" l WHERE l."workspaceId" = e."workspaceId" AND l."sourceEntryId" = e.id
)`;

// Test the full entry even when a report displays only part of its duration.
// Equal unions rule out gaps. Equal durations also rule out overlaps.
export const priceStatus = Prisma.sql`CASE
  WHEN count(*) <> count(s."rateAmount")
    OR range_agg(tstzrange(s."startsAt", s."endsAt", '[)')) IS DISTINCT FROM
       tstzmultirange(tstzrange(e."startsAt", e."endsAt", '[)'))
    OR sum(s."endsAt" - s."startsAt") <> e."endsAt" - e."startsAt" THEN 'noRate'
  WHEN min(s.currency::text) <> max(s.currency::text) THEN 'mixedCurrency'
  ELSE 'ready' END`;
