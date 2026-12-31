import { Icon } from "@/components/ui/icon";
import { visibleTitle, updated, type List } from "@/components/app/github/model";
import { agentNames, states, tones } from "@/components/app/herdr-agent-labels";
import { historyLabels, reportLabel } from "@/components/app/herdr-labels";
import type { Blocks } from "./read";

function ActivityList({ label, list, limit }: { label: string; list: List; limit: number }) {
  const rows = list.items
    .filter((row) => !("state" in row) || row.state === "open")
    .slice(0, limit);
  return (
    <div className="grid min-w-0 content-start gap-3 p-5">
      <h3 className="font-semibold">{label}</h3>
      {!rows.length && <p>No results on this page.</p>}
      {rows.map((row) => {
        if ("name" in row) return null;
        const date = updated(row);
        return (
          <div className="flex items-start gap-2" key={row.url}>
            <Icon
              name={"sha" in row ? "activity" : "orbit"}
              className="mt-1 size-4 shrink-0 text-accent-foreground"
            />
            <div className="min-w-0 grow">
              <a
                className="font-medium hover:underline"
                href={row.url}
                target="_blank"
                rel="noreferrer"
              >
                <bdi>{visibleTitle(row)}</bdi>
              </a>
              <p className="text-xs text-muted-foreground">
                {"sha" in row && (
                  <span className="mr-2 font-mono text-accent-foreground">
                    {row.sha.slice(0, 7)}
                  </span>
                )}
                {row.author?.login} {"draft" in row && row.draft && " · Draft"}
              </p>
            </div>
            {date && (
              <time dateTime={date} className="shrink-0 text-xs text-muted-foreground">
                {date.slice(0, 10)}
              </time>
            )}
          </div>
        );
      })}
    </div>
  );
}
export function GitHub({ data }: { data: Blocks["github"] }) {
  if (!data.commits) return <p className="px-5 py-4">{data.notice}</p>;
  return (
    <>
      <div className="grid min-w-0 grid-cols-1 divide-y lg:grid-cols-2 lg:divide-x lg:divide-y-0">
        <ActivityList label="Recent commits" list={data.commits} limit={5} />
        <div className="min-w-0 divide-y">
          <ActivityList label="Open pull requests" list={data.pulls} limit={3} />
          <ActivityList label="Open issues" list={data.issues} limit={2} />
        </div>
      </div>
    </>
  );
}
export function Agents({ data }: { data: Blocks["agents"] }) {
  return (
    <>
      {data.items.map((row) => (
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3" key={row.key}>
          <div className="flex min-w-0 items-center gap-3">
            <Icon name="activity" className="shrink-0 text-accent-foreground" />
            <div>
              <bdi className="font-semibold">{row.name}</bdi>
              <p className="text-xs text-muted-foreground">
                {agentNames[row.type]} · {row.session}
              </p>
            </div>
          </div>
          <span className={tones[row.state]}>
            {row.current ? states[row.state] : row.coverage === "stale" ? "Stale" : "Unavailable"}
          </span>
        </div>
      ))}
      {!data.items.length && (
        <p className="px-5 py-4">
          In AI agents, use Link agent session to link a session to this project.
        </p>
      )}
      {data.limited && <p className="px-5 py-3">Only part of the session list is available.</p>}
    </>
  );
}
export function Working({ items }: { items: Blocks["working"] }) {
  const labels = historyLabels(items);
  return (
    <ul className="flex flex-wrap gap-4 px-5 py-3">
      {items.map((row) => (
        <li key={row.id}>
          <bdi>{reportLabel(labels, row)}</bdi> ·{" "}
          <span className={row.state === "Working" ? "text-success" : "text-muted-foreground"}>
            {row.state}
          </span>
        </li>
      ))}
    </ul>
  );
}
