"use client";
import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import type { HerdrAlert, HerdrAlertsQuery } from "@devws/contracts/herdr-alerts";
import { useCallback, useContext, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input, SegmentedControl } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import { ProjectMark } from "@/components/ui/project-mark";
import { Select } from "@/components/ui/select";
import { Avatar, Badge, EmptyState } from "@/components/ui/surfaces";
import { DirectoryError, directoryReader } from "./directory-read";
import { agentNames, agentPath } from "./herdr-agent-labels";
import { shortHerdrId } from "./herdr-format";
import { AgentTabs, readSummary, type Summary } from "./herdr-navigation";
import { useHydrated } from "./use-hydrated";
import { useHerdrVisibility } from "./use-herdr-visibility";
import { AccessDenied } from "./workspace-access";

const states = { current: "Current", resolved: "Resolved", historical: "Outcome unknown" };
export const kinds = {
  attention: "Input requested",
  error: "Error reported",
  finished: "Finished turn",
};
const periods = {
  today: "Today",
  last7: "Last 7 days",
  last30: "Last 30 days",
  custom: "Custom range",
};
type Options = [string, string][];
type Filters = {
  controls: Pick<
    HerdrAlertsQuery,
    "agentSessionId" | "kind" | "state" | "deviceId" | "profileId"
  > & {
    period: keyof typeof periods;
    from: string;
    to: string;
  };
  devices: Options;
  profiles: Options;
};
type Props = Filters & {
  initial: Summary;
  items: (HerdrAlert & { durable: boolean })[];
  checkedAt: string;
  workspaceId: string;
  userId: string;
  zone: string;
  supported: boolean;
  enabled: { attention: boolean; errors: boolean; finished: boolean };
  first: string;
  next?: string;
  paged: boolean;
};

export function InvalidAlerts({ path, userId }: { path: string; userId: string }) {
  useHerdrVisibility(userId, "", false, () => {});
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-4">
      <h1 className="text-title font-semibold">AI agents</h1>
      <p role="alert">Invalid alert filters or page.</p>
      <a className="w-fit underline" href={path}>
        Clear filters
      </a>
    </main>
  );
}

function AlertFilters({ controls, devices, profiles, first }: Props) {
  const ready = useHydrated();
  const withoutAgent = new URLSearchParams(first.split("?")[1]);
  withoutAgent.delete("agentSessionId");
  const [custom, setCustom] = useState(controls.period === "custom");
  // A user can select a period before the scripts load.
  const readPeriod = useCallback((select: HTMLSelectElement | null) => {
    if (select) setCustom(select.value === "custom");
  }, []);
  function choice(key: "kind" | "deviceId" | "profileId", label: string, options: Options) {
    return (
      <label className="grid min-w-0 gap-1">
        {label}
        <Select name={key} defaultValue={controls[key] ?? ""}>
          <option value="">All</option>
          {options.map(([id, text]) => (
            <option key={id} value={id}>
              {text}
            </option>
          ))}
        </Select>
      </label>
    );
  }
  return (
    <form
      className="grid min-w-0 gap-3 rounded-xl border bg-card p-4"
      method="get"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        const search = new URLSearchParams();
        for (const [key, value] of new FormData(event.currentTarget))
          if (value) search.set(key, String(value));
        location.search = search.toString();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          label="State"
          name="state"
          defaultValue={controls.state ?? ""}
          options={Object.entries({ "": "All", ...states }).map(([value, label]) => ({
            value,
            label,
          }))}
        />
      </div>
      <div className="grid min-w-0 grid-cols-2 items-end gap-3 xl:grid-cols-4">
        {choice("kind", "Kind", Object.entries(kinds))}
        {controls.agentSessionId ? (
          <div>
            <input type="hidden" name="deviceId" value={controls.deviceId} />
            <input type="hidden" name="agentSessionId" value={controls.agentSessionId} />
            <p>Device · {devices.find(([id]) => id === controls.deviceId)?.[1]}</p>
            <a className="underline" href={first.split("?")[0] + "?" + withoutAgent}>
              Remove agent filter · {shortHerdrId(controls.agentSessionId)}
            </a>
          </div>
        ) : (
          choice("deviceId", "Device", devices)
        )}
        {choice("profileId", "Profile", profiles)}
        <label className="grid min-w-0 gap-1">
          History range
          <Select
            name="period"
            defaultValue={controls.period}
            ref={readPeriod}
            onChange={(event) => setCustom(event.target.value === "custom")}
          >
            {Object.entries(periods).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </Select>
        </label>
        {custom && (
          <>
            <label className="grid min-w-0 gap-1">
              From
              <Input required type="date" name="from" defaultValue={controls.from} />
            </label>
            <label className="grid min-w-0 gap-1">
              To
              <Input required type="date" name="to" defaultValue={controls.to} />
            </label>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" disabled={!ready}>
          Apply filters
        </Button>
        <a href={first.split("?")[0]} className="underline underline-offset-4">
          Clear filters
        </a>
      </div>
    </form>
  );
}

const fields = ["Event", "Agent", "Project", "Device", "Observed", "State"];
function AlertTable({
  workspaceId,
  items,
  marked,
  zone,
}: {
  items: Props["items"];
  workspaceId: string;
  marked: boolean;
  zone: string;
}) {
  const format = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: zone,
  });
  const time = (at: string) => <time dateTime={at}>{format.format(new Date(at))}</time>;
  return (
    <div className="min-w-0 overflow-hidden rounded-xl border bg-card">
      <table className="w-full table-fixed text-left wrap-anywhere">
        <caption className="sr-only">Agent alerts</caption>
        <thead className="bg-muted text-xs text-muted-foreground max-xl:sr-only">
          <tr>
            {fields.map((field) => (
              <th key={field} scope="col" className="px-3 py-3 font-medium">
                {field}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map(
            ({
              id,
              kind,
              state,
              read,
              agent,
              durable,
              profile,
              device,
              project,
              observedAt,
              resolvedAt,
            }) => {
              const type = agentNames[agent.type];
              const name = <bdi className="font-semibold">{profile?.name ?? "Unassigned"}</bdi>;
              const tone = {
                attention: "text-warning",
                error: "text-destructive",
                finished: "text-info",
              }[kind];
              const cells = [
                <div key="event" className="flex flex-wrap items-center gap-2">
                  <span className={"inline-flex items-center gap-2 font-semibold " + tone}>
                    <Icon
                      name={
                        kind === "finished" ? "activity" : kind === "error" ? "bug" : "feedback"
                      }
                    />
                    {kinds[kind]}
                  </span>
                  {!read && !marked && <Badge>Unread</Badge>}
                </div>,
                <div key="agent" className="flex items-center gap-2">
                  <Avatar name={profile?.name ?? type} />
                  <div className="min-w-0">
                    {durable ? (
                      <a
                        className="underline underline-offset-4"
                        href={agentPath(workspaceId, device.id, agent.session) + "?durable=true"}
                      >
                        {name}
                      </a>
                    ) : (
                      name
                    )}
                    <p className="text-xs text-muted-foreground">
                      {type} · {shortHerdrId(agent.session)}
                    </p>
                  </div>
                </div>,
                project ? <ProjectMark key="project" {...project} /> : "—",
                <div key="device">
                  <bdi>{device.name || shortHerdrId(device.id)}</bdi>
                  {device.revoked && <p className="text-xs text-muted-foreground">Revoked</p>}
                </div>,
                <span key="time" className="text-muted-foreground">
                  {time(observedAt)}
                </span>,
                <div key="state">
                  <span
                    className={state === "current" ? "font-semibold text-warning" : "font-medium"}
                  >
                    {states[state]}
                  </span>
                  {resolvedAt && (
                    <p className="text-xs text-muted-foreground">{time(resolvedAt)}</p>
                  )}
                </div>,
              ];
              return (
                <tr
                  key={id}
                  className="border-t max-xl:grid max-xl:gap-3 max-xl:p-4 max-xl:first:border-0"
                >
                  {cells.map((cell, i) => (
                    <td
                      key={fields[i]}
                      className="min-w-0 max-xl:flex max-xl:items-start max-xl:justify-between max-xl:gap-3 xl:px-3 xl:py-4"
                    >
                      {i > 0 && (
                        <span
                          aria-hidden="true"
                          className="shrink-0 text-xs text-muted-foreground xl:hidden"
                        >
                          {fields[i]}
                        </span>
                      )}
                      {cell}
                    </td>
                  ))}
                </tr>
              );
            },
          )}
        </tbody>
      </table>
    </div>
  );
}

export function AgentAlerts(props: Props) {
  const { initial, workspaceId, userId, items, zone, enabled, first, next, paged } = props;
  const [summary, setSummary] = useState(initial);
  const [checked, setChecked] = useState(props.checkedAt);
  const [stale, setStale] = useState(false);
  const [result, setResult] = useState<"ready" | "pending" | "unknown" | "marked">("ready");
  const deny = useContext(AccessDenied);
  const reading = useRef<AbortController | null>(null);
  const through = initial.newestId;
  const marked = result === "marked";
  const disabled = !through || marked || result === "pending";
  const changed = initial.newestId !== summary.newestId || initial.current !== summary.current;
  const [focused, setFocused] = useState(false);
  const offer = changed || stale;
  const off = [
    !enabled.attention && kinds.attention,
    !enabled.errors && kinds.error,
    !enabled.finished && kinds.finished,
  ].filter(Boolean);
  async function check() {
    if (reading.current || document.hidden) return;
    const controller = new AbortController();
    reading.current = controller;
    try {
      const read = directoryReader(
        AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
        deny,
      );
      const data = await readSummary(read, workspaceId);
      if (controller.signal.aborted) return;
      setSummary(data);
      setChecked(new Date().toISOString());
      setStale(false);
    } catch {
      if (!controller.signal.aborted) setStale(true);
    } finally {
      if (reading.current === controller) reading.current = null;
    }
  }
  useHerdrVisibility(userId, checked, true, check);

  async function mark() {
    if (disabled) return;
    setResult("pending");
    try {
      const read = directoryReader(AbortSignal.timeout(30000), deny);
      const response = await read(`/api/v1/workspaces/${workspaceId}/herdr-alerts/read`, {
        method: "PUT",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ through }),
      });
      const body = await response.json();
      if (response.status !== 200 || body.error !== undefined || body.data?.through !== through)
        throw new Error();
      setResult("marked");
      reading.current?.abort();
      reading.current = null;
      if (document.hidden) setStale(true);
      else await check();
    } catch (error) {
      if (error instanceof DirectoryError && error.status === 404) changeDocument("reload");
      else setResult("unknown");
    }
  }
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-5 text-sm wrap-anywhere">
      <header>
        <h1 className="text-title font-semibold tracking-tight">AI agents</h1>
        <AgentTabs workspaceId={workspaceId} unread={summary.unread} alerts />
      </header>
      <div className="grid min-w-0 gap-2">
        <AlertFilters {...props} />
        <p className="text-muted-foreground">
          {props.supported
            ? "Times use " + zone + "."
            : "Your time zone is unavailable. Alerts are shown in UTC."}{" "}
          Current alerts appear for all periods. Alerts stay in view for 30 days.
        </p>
        {off.length > 0 && (
          <p className="text-muted-foreground">
            Notifications were off for {off.join(", ")} when this page opened. These alerts stay in
            the list. The unread count uses the latest settings.{" "}
            <a
              className="underline underline-offset-4"
              href="/app/settings?tab=preferences#agent-notifications"
            >
              AI agent notifications
            </a>
          </p>
        )}
      </div>
      <section aria-labelledby="alerts-heading" className="grid min-w-0 gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="alerts-heading" className="text-xl font-semibold">
            Alerts
          </h2>
          <Button
            variant="outline"
            aria-disabled={disabled}
            onClick={mark}
            className="aria-disabled:text-muted-foreground"
          >
            Mark all as read
          </Button>
        </div>
        <p className="text-muted-foreground">
          This marks all alerts through the newest alert at page load, including alerts on other
          pages and alerts hidden by filters. Newer alerts stay unread.
        </p>
        <p role="status" className="empty:hidden">
          {result === "unknown"
            ? "The server did not confirm the change. You can try again with the same alerts."
            : marked
              ? "Alerts known at page load are marked as read."
              : result === "pending"
                ? "Saving…"
                : ""}
        </p>
        <div className="flex min-h-10 items-center gap-2">
          {offer || focused ? (
            <>
              <div>
                {stale && <p className="text-warning">Data are old.</p>}
                {changed && <strong>Alerts changed</strong>}
              </div>
              <Button
                aria-disabled={!offer}
                className="shrink-0 aria-disabled:bg-muted aria-disabled:text-muted-foreground"
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onClick={() => {
                  if (offer) changeDocument("assign", first);
                }}
              >
                Show latest
              </Button>
            </>
          ) : (
            <span className="text-muted-foreground">
              Resolved means the agent was seen working again.
            </span>
          )}
        </div>
        {items.length ? (
          <AlertTable workspaceId={workspaceId} items={items} marked={marked} zone={zone} />
        ) : (
          <EmptyState>{through ? "No alerts match these filters." : "No alerts yet."}</EmptyState>
        )}
        <div className="flex justify-between gap-3">
          {paged && (
            <a className={buttonVariants({ variant: "outline" })} href={first}>
              First page
            </a>
          )}
          {next && (
            <a className={buttonVariants({ variant: "outline" }) + " ml-auto"} href={next}>
              Next page
            </a>
          )}
        </div>
      </section>
    </main>
  );
}
