"use client";

// Keep the entire SVG in one render. Streaming SVG fragments can add inline styles.
type Bar = { x: number; y: number; height: number; tone: string; fill?: string; top?: boolean };
export function BarChart({
  count,
  baseline,
  bars,
  width,
  lines,
}: {
  count: number;
  baseline: number;
  bars: Bar[];
  width: number;
  lines?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      className="h-40 w-full"
      viewBox={`0 0 ${count * 40} 160`}
      preserveAspectRatio="none"
    >
      {Array.from({ length: lines ?? count }, (_, i) => (
        <path
          key={i}
          d={lines ? `M0 ${(i * 160) / lines}h${count * 40}` : `M${20 + i * 40} 0v160`}
          className="stroke-border"
          strokeDasharray="3 4"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      <path d={`M0 ${baseline}h${count * 40}`} stroke="currentColor" />
      {bars.map(({ x, y, height, tone, fill, top }, i) => (
        <rect
          key={i}
          x={x}
          y={y}
          height={height}
          width={width}
          rx={top === undefined ? 1 : 0}
          className={
            top ? tone + " [clip-path:inset(0_round_4px_4px_0_0/3px_3px_0_0)_fill-box]" : tone
          }
          fill={fill ?? "currentColor"}
        />
      ))}
    </svg>
  );
}
