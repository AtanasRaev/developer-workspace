import type { WorkHistory } from "@devws/contracts";
import type { ReactNode } from "react";
import { ProjectMark } from "@/components/ui/project-mark";
import { Icon, type IconName } from "@/components/ui/icon";
import { formatDuration } from "../time-entries/duration";
import { toLocalTime } from "../time-entries/to-local-time";
import { rowKey } from "./query";

type Row = WorkHistory["items"][number];

function Amounts({ amounts }: Pick<Row, "amounts">) {
  return amounts?.map(({ currency, amount }) => (
    <span key={currency} className="block tabular-nums">
      {currency} {amount}
    </span>
  ));
}
function Metric({ icon, label, children }: { icon: IconName; label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-2 rounded-xl border bg-card p-4">
      <dt className="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon name={icon} />
        {label}
      </dt>
      <dd className="text-xl font-semibold wrap-anywhere tabular-nums">{children}</dd>
    </div>
  );
}
export function Totals({ data, missing }: { data: WorkHistory; missing: ReactNode }) {
  const total = data.totals!;
  return (
    <>
      <p className="text-sm wrap-anywhere text-muted-foreground">
        {data.from} to {data.to} · {data.timeZone}
        {data.timeZoneFallback && " · Your time zone is unavailable. The server used UTC."}
      </p>
      <dl
        aria-label="Period totals"
        className="grid min-w-0 gap-3 sm:grid-cols-2 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none"
      >
        <Metric icon="time" label="Total tracked">
          {formatDuration(total.inRangeSeconds) || "0 s"}
        </Metric>
        <Metric icon="menu" label="Rows">
          {total.rows}
        </Metric>
        {missing && (
          <Metric icon="report" label="Estimated earnings">
            {total.amounts?.length ? <Amounts amounts={total.amounts} /> : "None"}
            {total.hasMissingRate && (
              <span className="mt-1 block text-sm font-medium">{missing}</span>
            )}
          </Metric>
        )}
      </dl>
    </>
  );
}
function Interval({
  start,
  end,
}: {
  start: ReturnType<typeof toLocalTime>;
  end: ReturnType<typeof toLocalTime>;
}) {
  const different = start.offset !== end.offset;
  return (
    <span className="grid text-sm tabular-nums">
      <span>
        From{" "}
        {start.value.slice(0, 10) === end.value.slice(0, 10) ? start.value.slice(11) : start.value}
        {different && " UTC" + start.offset}
      </span>
      <span>
        To {end.value.slice(11)}
        {different && " UTC" + end.offset}
      </span>
    </span>
  );
}

export function Rows({
  data,
  workspaceId,
  owner,
  names,
}: {
  data: WorkHistory;
  workspaceId: string;
  owner: boolean;
  names: Map<string, string>;
}) {
  const ends = data.items.map((item) => toLocalTime(item.endedAt, data.timeZone));
  const grid = owner ? "lg:grid-cols-[1.4fr_1fr_1fr_1fr_1fr]" : "lg:grid-cols-[1.4fr_1fr_1fr_1fr]";
  return (
    <div className="min-w-0 rounded-xl border bg-card text-sm wrap-anywhere">
      <div
        aria-hidden
        className={
          "hidden gap-4 px-4 py-3 text-xs font-medium text-muted-foreground lg:grid " + grid
        }
      >
        <span>Task or description</span>
        <span>Project</span>
        <span>Time range</span>
        <span>Duration</span>
        {owner && <span>Billing and earnings</span>}
      </div>
      {data.items.map((item, index) => {
        const { id, project, invoice } = item;
        const start = toLocalTime(item.startedAt, data.timeZone),
          end = ends[index]!;
        const date = end.value.slice(0, 10);
        const heading = ends[index - 1]?.value.slice(0, 10) !== date;
        const path = "/app/workspaces/" + workspaceId + "/projects/" + project.id;
        const label = project.name + (project.archived ? " (archived)" : "");
        const choice = names.get(project.id);
        const projectName = choice?.startsWith(label + " · ") ? choice : label;
        const title = item.task?.title || item.description || projectName;
        const manual = item.kind === "entry";
        return (
          <div key={rowKey(item)}>
            {heading && <h2 className="bg-muted px-4 py-2 font-semibold">{date}</h2>}
            <article
              className={
                "grid min-w-0 items-center gap-2 border-t p-4 sm:grid-cols-2 lg:gap-4 " + grid
              }
            >
              <div className="grid gap-1 font-medium">
                {owner ? (
                  <a
                    className="w-fit underline underline-offset-4"
                    href={
                      path + "/time-entries" + (manual ? "/" + id : "#completed-timer-sessions")
                    }
                  >
                    {title}
                  </a>
                ) : (
                  title
                )}
                {manual && <span className="text-xs text-muted-foreground">Manual</span>}
              </div>
              <ProjectMark {...project} name={projectName} />
              <Interval start={start} end={end} />
              <div className="grid gap-1 tabular-nums">
                <strong>{formatDuration(item.workedSeconds) || "0 s"}</strong>
                {item.pausedSeconds > 0 && (
                  <span className="text-xs text-muted-foreground">
                    Paused {formatDuration(item.pausedSeconds)}
                  </span>
                )}
                {item.inRangeSeconds !== item.workedSeconds && (
                  <span className="text-xs">
                    In period {formatDuration(item.inRangeSeconds) || "0 s"}
                  </span>
                )}
              </div>
              {owner && (
                <div className="grid gap-1">
                  <span className="text-xs text-muted-foreground">
                    {item.billable === null
                      ? "Not decided or mixed"
                      : item.billable
                        ? "Billable"
                        : "Non-billable"}
                  </span>
                  <Amounts amounts={item.amounts} />
                  {item.hasMissingRate && <span className="font-medium">No rate</span>}
                  {invoice && (
                    <a className="underline" href={path + "/invoices/" + invoice.id}>
                      {invoice.state === "draft" ? "Draft invoice" : "Invoice " + invoice.number}
                      {invoice.changed && " · Changed"}
                    </a>
                  )}
                </div>
              )}
            </article>
          </div>
        );
      })}
    </div>
  );
}
