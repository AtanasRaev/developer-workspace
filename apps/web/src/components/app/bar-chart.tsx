"use client";

// Keep the entire SVG in one render. Streaming SVG fragments can add inline styles.
type Bar = { x: number; y: number; height: number; tone: string };
export function BarChart({
  count,
  baseline,
  bars,
  width,
}: {
  count: number;
  baseline: number;
  bars: Bar[];
  width: number;
}) {
  return (
    <svg
      aria-hidden="true"
      className="h-40 w-full"
      viewBox={`0 0 ${count * 40} 160`}
      preserveAspectRatio="none"
    >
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
      {bars.map(({ x, y, height, tone }, i) => (
        <rect
          key={i}
          x={x}
          y={y}
          height={height}
          width={width}
          rx="1"
          className={tone}
          fill="currentColor"
        />
      ))}
    </svg>
  );
}
