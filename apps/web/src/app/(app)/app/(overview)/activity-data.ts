import type { DailyWork, WorkHistory } from "@devws/contracts";
import { Temporal } from "@js-temporal/polyfill";
import { historyLabels } from "@/components/app/herdr-labels";
import type { axis } from "@/components/app/herdr-history-data";
import { projectColors, projectColorName, defaultProjectMark } from "@/lib/project-mark";

type Project = DailyWork["projects"][number];
export type Row = WorkHistory["items"][number];
export type Span = { startsAt: string; endsAt: string };

export function color(project: Pick<Project, "color" | "id">) {
  return projectColors[
    project.color ? projectColorName(project.color) : defaultProjectMark(project.id).color
  ];
}

export function clip(spans: Span[], scale: ReturnType<typeof axis>) {
  return spans.flatMap(({ startsAt, endsAt }) => {
    const start = Math.max(scale.start, Date.parse(startsAt));
    const end = Math.min(scale.end, Date.parse(endsAt));
    return start < end
      ? [{ start: new Date(start).toISOString(), end: new Date(end).toISOString() }]
      : [];
  });
}

export function monthDates(value: string) {
  const month = Temporal.PlainYearMonth.from(value);
  return Array.from({ length: month.daysInMonth }, (_, i) =>
    month.toPlainDate({ day: i + 1 }).toString(),
  );
}

type Series = { id?: string; label: string; tone: string; values: number[]; seconds: number };
function series(label: string, tone: string, values: number[]): Series {
  return { label, tone, values, seconds: values.reduce((sum, n) => sum + n, 0) };
}

export function monthly(work: DailyWork, value: string) {
  const calendar = monthDates(value);
  const dates = calendar.filter((d) => d <= work.to);
  const known = new Map(work.totals.map((day) => [day.date, day]));
  const days = dates.map((date) => known.get(date)!);
  const labels = historyLabels(work.projects, "project");
  const projects: Series[] = work.projects
    .map((project) => {
      const byDate = new Map(project.days.map((d) => [d.date, d.seconds]));
      return {
        id: project.id,
        ...series(
          labels.get(project.id)!,
          color(project),
          dates.map((date) => byDate.get(date) ?? 0),
        ),
      };
    })
    .filter((item) => item.seconds)
    .sort((a, b) => b.seconds - a.seconds || a.label.localeCompare(b.label))
    .slice(0, 5);
  const other = series(
    "Other projects",
    "text-muted-foreground",
    days.map((day, i) => day.seconds - projects.reduce((sum, p) => sum + p.values[i]!, 0)),
  );
  if (other.seconds) projects.push(other);
  const billing = [
    series(
      "Billable",
      projectColors.Mint,
      days.map((d) => d.billableSeconds!),
    ),
    series(
      "Not billable",
      projectColors.Blue,
      days.map((d) => d.nonBillableSeconds!),
    ),
    series(
      "No decision",
      projectColors.Orange,
      days.map((d) => d.undecidedSeconds!),
    ),
  ];
  return {
    calendar,
    days,
    projects,
    billing,
    total: days.reduce((sum, d) => sum + d.seconds, 0),
    peak: Math.max(...days.map((d) => d.seconds)),
  };
}

export function timeScale(peak: number) {
  const steps = [
    1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600, 7200, 10800, 14400, 21600,
    28800, 43200,
  ];
  const step = steps.find((s) => 4 * s >= peak) ?? Math.ceil(peak / 14400) * 3600;
  return Array.from({ length: Math.max(2, Math.ceil(peak / step)) + 1 }, (_, i) => i * step);
}
