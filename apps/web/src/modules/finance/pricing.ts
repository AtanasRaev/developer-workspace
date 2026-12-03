import "server-only";
import type { ProjectCurrency } from "@devws/contracts/project-values";
import type { Prisma } from "@/generated/prisma/client";

type ProjectScope = { workspaceId: string; projectId: string };
type Interval = { startsAt: Date; endsAt: Date };
type Entry = Interval & { id: string };
type Rate = {
  effectiveAt: Date;
  revision: number;
  amount: string;
  currency: ProjectCurrency;
};
type PriceSegment = Interval & {
  rateAmount: string | null;
  currency: ProjectCurrency | null;
  rateRevision: number | null;
};

function firstRateAfter(rates: readonly Rate[], instant: number): number {
  let low = 0;
  let high = rates.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (rates[middle]!.effectiveAt.getTime() <= instant) low = middle + 1;
    else high = middle;
  }
  return low;
}

function segment(startsAt: number, endsAt: number, rate?: Rate): PriceSegment {
  return {
    startsAt: new Date(startsAt),
    endsAt: new Date(endsAt),
    rateAmount: rate?.amount ?? null,
    currency: rate?.currency ?? null,
    rateRevision: rate?.revision ?? null,
  };
}

// Rates are in ascending order by the saved timestamp, then by revision.
export function priceInterval(interval: Interval, rates: readonly Rate[]): PriceSegment[] {
  let start = interval.startsAt.getTime();
  const end = interval.endsAt.getTime();
  const firstChange = firstRateAfter(rates, start);
  let applied = rates[firstChange - 1];
  const segments: PriceSegment[] = [];

  for (let index = firstChange; index < rates.length; index++) {
    const rate = rates[index]!;
    // Look up each second at its start. Round only the segment boundary, not the saved rate time.
    const boundary = Math.ceil(rate.effectiveAt.getTime() / 1000) * 1000;
    if (boundary >= end) break;
    if (start < boundary) segments.push(segment(start, boundary, applied));
    start = boundary;
    applied = rate;
  }
  segments.push(segment(start, end, applied));
  return segments;
}

async function readRates(
  transaction: Prisma.TransactionClient,
  scope: ProjectScope,
  intervals: readonly Interval[],
): Promise<Rate[]> {
  if (intervals.length === 0) return [];
  let first = intervals[0]!.startsAt.getTime();
  let last = intervals[0]!.endsAt.getTime();
  for (const { startsAt, endsAt } of intervals) {
    first = Math.min(first, startsAt.getTime());
    last = Math.max(last, endsAt.getTime());
  }

  const start = new Date(first);
  const lastSecond = new Date(last - 1000);
  const select = { effectiveAt: true, revision: true, amount: true, currency: true } as const;
  // The shared project lock stays in place during both reads. Rate updates use the same project.
  const initial = await transaction.projectRate.findFirst({
    where: { ...scope, effectiveAt: { lte: start } },
    orderBy: [{ effectiveAt: "desc" }, { revision: "desc" }],
    select,
  });
  const changes = await transaction.projectRate.findMany({
    where: { ...scope, effectiveAt: { gt: start, lte: lastSecond } },
    orderBy: [{ effectiveAt: "asc" }, { revision: "asc" }],
    select,
  });
  return (initial ? [initial, ...changes] : changes).map((rate) => ({
    ...rate,
    amount: rate.amount.toFixed(4),
  }));
}

export async function saveBillableEntryPrices(
  transaction: Prisma.TransactionClient,
  scope: ProjectScope,
  entries: readonly Entry[],
): Promise<boolean> {
  if (entries.length === 0) return false;
  const rates = await readRates(transaction, scope, entries);
  const rows = entries.flatMap((entry) =>
    priceInterval(entry, rates).map((price) => ({
      ...price,
      workspaceId: scope.workspaceId,
      entryId: entry.id,
    })),
  );
  await transaction.timeEntryPriceSegment.createMany({ data: rows });
  return rows.some(({ rateAmount }) => rateAmount === null);
}

function intersect(piece: Interval, interval: Interval): Interval | null {
  const startsAt = piece.startsAt > interval.startsAt ? piece.startsAt : interval.startsAt;
  const endsAt = piece.endsAt < interval.endsAt ? piece.endsAt : interval.endsAt;
  return startsAt < endsAt ? { startsAt, endsAt } : null;
}

function mergeAdjacentPrices(segments: PriceSegment[]): PriceSegment[] {
  const merged: PriceSegment[] = [];
  for (const segment of segments) {
    const last = merged.at(-1);
    if (
      last &&
      last.endsAt.getTime() === segment.startsAt.getTime() &&
      last.rateAmount === segment.rateAmount &&
      last.currency === segment.currency &&
      last.rateRevision === segment.rateRevision
    ) {
      last.endsAt = segment.endsAt;
    } else {
      merged.push(segment);
    }
  }
  return merged;
}

export async function correctEntryPrices(
  transaction: Prisma.TransactionClient,
  scope: ProjectScope,
  entry: Entry & { billable: boolean | null },
  previous: Interval,
): Promise<boolean> {
  const key = { workspaceId: scope.workspaceId, entryId: entry.id };
  const saved = await transaction.timeEntryPriceSegment.findMany({
    where: key,
    orderBy: { startsAt: "asc" },
    select: { startsAt: true, endsAt: true, rateAmount: true, currency: true, rateRevision: true },
  });
  if (saved.length === 0) {
    return entry.billable ? saveBillableEntryPrices(transaction, scope, [entry]) : false;
  }
  if (
    entry.startsAt.getTime() === previous.startsAt.getTime() &&
    entry.endsAt.getTime() === previous.endsAt.getTime()
  ) {
    return saved.some(({ rateAmount }) => rateAmount === null);
  }

  const before = intersect({ startsAt: entry.startsAt, endsAt: previous.startsAt }, entry);
  const after = intersect({ startsAt: previous.endsAt, endsAt: entry.endsAt }, entry);
  const newTime = [before, after].filter((interval) => interval !== null);
  const rates = await readRates(transaction, scope, newTime);
  const retained = saved.flatMap((price) => {
    const overlap = intersect(price, entry);
    return overlap
      ? [{ ...price, ...overlap, rateAmount: price.rateAmount?.toFixed(4) ?? null }]
      : [];
  });
  const segments = mergeAdjacentPrices([
    ...(before ? priceInterval(before, rates) : []),
    ...retained,
    ...(after ? priceInterval(after, rates) : []),
  ]);
  await transaction.timeEntryPriceSegment.deleteMany({ where: key });
  await transaction.timeEntryPriceSegment.createMany({
    data: segments.map((segment) => ({ ...key, ...segment })),
  });
  return segments.some(({ rateAmount }) => rateAmount === null);
}
