import type { TimerSnapshot } from "@devws/contracts";
import { color, type monthly } from "./activity-data";
import type { SavedDay } from "./activity-reads";

type Paint = { tone: string; pattern?: string; variant: number };
export type Palette = Map<string, Paint>;

// Assign the named monthly series first. The day can include additional projects.
export function palette(
  projects: ReturnType<typeof monthly>["projects"] = [],
  rows: SavedDay["rows"] = [],
  running?: TimerSnapshot,
) {
  const paints: Palette = new Map();
  const counts = new Map<string, number>();
  function add(id: string, tone: string) {
    if (paints.has(id)) return;
    const variant = counts.get(tone) ?? 0;
    counts.set(tone, variant + 1);
    paints.set(id, {
      tone,
      variant,
      pattern: variant ? "project-hatch-" + paints.size : undefined,
    });
  }
  for (const p of projects) if (p.id) add(p.id, p.tone);
  for (const {
    item: { project },
  } of rows)
    add(project.id, color(project));
  if (running?.state === "running")
    add(running.projectId, color({ id: running.projectId, color: running.projectColor }));
  return paints;
}

export function paint(p?: Paint, chart = "") {
  return p?.pattern ? "url(#" + p.pattern + chart + ")" : "currentColor";
}

export function Patterns({ paints }: { paints: Palette }) {
  return (
    <svg aria-hidden="true" width="0" height="0" className="absolute">
      <defs>
        {[...paints.values()].map(
          ({ tone, pattern, variant }) =>
            pattern &&
            ["", "-bar", "-ring"].map((chart) => {
              const angle = [45, 0, -45, 90][(variant - 1) % 4];
              const spacing = 5 + Math.floor((variant - 1) / 4) * 2;
              return (
                <pattern
                  key={pattern + chart}
                  id={pattern + chart}
                  patternUnits="userSpaceOnUse"
                  width={spacing}
                  height={spacing}
                  patternTransform={`scale(${chart === "-bar" ? "3 1" : chart === "-ring" ? "0.65" : "1"}) rotate(${angle})`}
                >
                  <rect
                    width={spacing}
                    height={spacing}
                    fill="currentColor"
                    className={
                      chart
                        ? tone
                        : tone + " fill-[color-mix(in_srgb,currentColor_20%,theme(colors.card))]"
                    }
                  />
                  <path d={`M0 2h${spacing}`} strokeWidth="1.5" className="stroke-card" />
                </pattern>
              );
            }),
        )}
      </defs>
    </svg>
  );
}

export function Dot({
  tone,
  project,
  square,
}: {
  tone: string;
  project?: Paint;
  square?: boolean;
}) {
  if (square)
    return (
      <svg aria-hidden="true" className={"size-2 shrink-0 " + tone}>
        <rect width="8" height="8" rx="2" fill={paint(project)} />
      </svg>
    );
  return (
    <svg aria-hidden="true" className={"size-3 shrink-0 " + tone}>
      <circle cx="6" cy="6" r="5.5" fill={paint(project)} stroke="currentColor" />
    </svg>
  );
}
