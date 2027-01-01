"use client";

import { BarChart } from "@/components/app/bar-chart";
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
        <BarChart
          count={count}
          baseline={baseline}
          width={9}
          bars={bars.map((bar, i) => ({ ...bar, tone: colors[i % 3]! }))}
        />
      </div>
    </>
  );
}
