"use client";

import type { chartBars } from "@/components/app/finance-data";

// Render each SVG in one pass. React can add an inline style to streamed SVG fragments.
export { ProjectMark } from "@/components/ui/project-mark";

const colors = ["fill-primary", "fill-blue-600 dark:fill-blue-400", "fill-success"];
export function Chart({ baseline, bars }: Pick<ReturnType<typeof chartBars>, "baseline" | "bars">) {
  const count = bars.length / 3;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-muted-foreground">From left to right</span>
        {["Estimated", "Invoiced", "Received"].map((name, i) => (
          <span key={name} className="inline-flex items-center gap-1">
            <svg width="12" height="12" aria-hidden="true">
              <rect width="12" height="12" rx="3" className={colors[i]} />
            </svg>
            {name}
          </span>
        ))}
      </div>
      <div aria-hidden="true">
        <svg className="h-40 w-full" viewBox={`0 0 ${count * 40} 160`} preserveAspectRatio="none">
          {Array.from({ length: count }, (_, i) => (
            <path
              key={i}
              d={`M${20 + i * 40} 0v160`}
              className="stroke-border"
              strokeDasharray="3 4"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path d={`M0 ${baseline}h${count * 40}`} stroke="currentColor" />
          {bars.map(({ x, y, height }, i) => (
            <rect key={x} x={x} y={y} height={height} width="9" rx="1" className={colors[i % 3]} />
          ))}
        </svg>
      </div>
    </>
  );
}
