"use client";

// Keep the SVG in one render. Streamed fragments can add an inline style.
export function TimeBar({
  priced,
  unrated,
  nonbillable,
}: {
  priced: number;
  unrated: number;
  nonbillable: number;
}) {
  return (
    <svg
      aria-hidden="true"
      className="h-2 w-full rounded-sm"
      viewBox={`0 0 ${priced + unrated + nonbillable} 1`}
      preserveAspectRatio="none"
    >
      <rect width={priced} height="1" className="fill-primary" />
      <rect x={priced} width={unrated} height="1" className="fill-amber-600 dark:fill-amber-400" />
      <rect x={priced + unrated} width={nonbillable} height="1" className="fill-muted-foreground" />
    </svg>
  );
}
