import type { ReactNode } from "react";
import type { liveRows } from "../herdr-live-rows";
import { Icon } from "@/components/ui/icon";
import { agentNames, states, tones } from "@/components/app/herdr-agent-labels";
export function Agents({
  data,
  empty,
}: {
  data: { items: ReturnType<typeof liveRows>["rows"]; limited: boolean };
  empty?: ReactNode;
}) {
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
          {empty ?? "In AI agents, use Link agent session to link a session to this project."}
        </p>
      )}
      {data.limited && <p className="px-5 py-3">Only part of the session list is available.</p>}
    </>
  );
}
