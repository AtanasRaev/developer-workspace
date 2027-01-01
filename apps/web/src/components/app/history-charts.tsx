"use client";

import type { barParts, strip } from "./herdr-history-data";
import { durations } from "./history-labels";

// Render each SVG in one pass. Streaming individual SVG children can make
// React insert a temporary inline style, which the page policy blocks.
export function Bars({ parts }: { parts: ReturnType<typeof barParts> }) {
  return (
    <svg
      aria-hidden="true"
      className="h-2 w-full rounded-sm bg-muted"
      viewBox="0 0 100 1"
      preserveAspectRatio="none"
    >
      {durations.map(([key, , tone], i) => (
        <rect key={key} {...parts[i]} height="1" className={tone} fill="currentColor" />
      ))}
    </svg>
  );
}

export function LaneChart({
  paths,
  grid,
}: {
  grid?: string;
  paths: ReturnType<typeof strip>["paths"];
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 10000 24"
      preserveAspectRatio="none"
      className="h-6 w-full overflow-visible rounded bg-muted"
    >
      <path
        d={grid ?? "M2500 0v24M5000 0v24M7500 0v24"}
        stroke="currentColor"
        className={grid ? "stroke-border" : undefined}
        strokeDasharray={grid ? "3 3" : undefined}
        opacity={grid ? 1 : ".3"}
        vectorEffect="non-scaling-stroke"
      />
      {durations.map(
        ([key, , tone]) =>
          paths[key] && (
            <path
              key={key}
              className={grid && key === "noData" ? "text-muted-foreground" : tone}
              d={paths[key]}
              fill="currentColor"
            />
          ),
      )}
      {/* Draw Working last if several short intervals share a pixel. */}
      {[...durations]
        .reverse()
        .map(
          ([key, , tone]) =>
            paths.short[key] && (
              <path
                key={key}
                className={grid && key === "noData" ? "text-muted-foreground" : tone}
                d={paths.short[key]}
                fill="none"
                stroke="currentColor"
                vectorEffect="non-scaling-stroke"
              />
            ),
        )}
      {(["finished", "attention"] as const).map(
        (key) =>
          paths[key] && (
            <path
              key={key}
              d={paths[key]}
              stroke="currentColor"
              strokeWidth="3"
              vectorEffect="non-scaling-stroke"
            />
          ),
      )}
    </svg>
  );
}
