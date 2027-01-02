import type { z } from "zod";
import type { HerdrAlertSummary } from "@devws/contracts/herdr-alerts";
import { Icon } from "@/components/ui/icon";
import { Badge, Tabs } from "@/components/ui/surfaces";
import type { directoryReader } from "./directory-read";

export type Summary = z.infer<typeof HerdrAlertSummary>;

export async function readSummary(read: ReturnType<typeof directoryReader>, workspaceId: string) {
  const response = await read(`/api/v1/workspaces/${workspaceId}/herdr-alerts/summary`, {
    redirect: "error",
  });
  const { data, error } = await response.json();
  const { unread, current, newestId } = data as Summary;
  if (
    response.status !== 200 ||
    error !== undefined ||
    !(unread === "more" || (Number.isInteger(unread) && unread >= 0 && unread <= 100)) ||
    !Number.isSafeInteger(current) ||
    current < 0 ||
    !(newestId === null || (typeof newestId === "string" && /^[1-9]\d{0,18}$/.test(newestId)))
  )
    throw new Error();
  return { unread, current, newestId };
}

export function AgentTabs({
  workspaceId,
  unread,
  alerts = false,
  names = false,
  history = false,
  devices = false,
}: {
  workspaceId: string;
  unread: Summary["unread"];
  alerts?: boolean;
  names?: boolean;
  history?: boolean;
  devices?: boolean;
}) {
  const path = "/app/workspaces/" + workspaceId + "/herdr-monitoring";
  return (
    <Tabs label="AI agent views">
      <a href={path} aria-current={alerts || names || history || devices ? undefined : "page"}>
        <Icon name="activity" />
        Live
      </a>
      <a
        href={path + "/alerts"}
        aria-current={alerts ? "page" : undefined}
        className="flex items-center gap-2"
      >
        <Icon name="bell" />
        Alerts
        {unread !== 0 && (
          <Badge>
            <span aria-hidden="true">{unread === "more" ? "100+" : unread}</span>
            <span className="sr-only">{unread === "more" ? "More than 100" : unread} unread</span>
          </Badge>
        )}
      </a>
      <a href={path + "/names"} aria-current={names ? "page" : undefined}>
        <Icon name="person" />
        Names
      </a>
      <a href={path + "/history"} aria-current={history ? "page" : undefined}>
        <Icon name="time" />
        History
      </a>
      <a
        href={`/app/workspaces/${workspaceId}/herdr-devices`}
        aria-current={devices ? "page" : undefined}
      >
        <Icon name="device" />
        Devices
      </a>
    </Tabs>
  );
}
