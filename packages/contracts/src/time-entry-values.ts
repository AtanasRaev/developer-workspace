import { z } from "zod";

// Keep this browser entry point free of object schemas, which probe for eval at construction.
export const MAX_TIME_ENTRY_REVISION = 2147483647;
export const TimeEntryRevision = z.int().nonnegative().max(MAX_TIME_ENTRY_REVISION);
export const TimeEntryId = z.uuid();

export const TimeEntryInstant = z.iso
  .datetime({ precision: 0 })
  .refine((value) => !value.startsWith("0000-") && Number.isFinite(Date.parse(value)))
  .meta({ description: "UTC timestamp with whole seconds, in YYYY-MM-DDTHH:mm:ssZ format." });

// Canonical UTC timestamps have the same order as their instants.
export const PositiveTimeEntryInterval = z
  .tuple([TimeEntryInstant, TimeEntryInstant])
  .refine(([startsAt, endsAt]) => startsAt < endsAt);
