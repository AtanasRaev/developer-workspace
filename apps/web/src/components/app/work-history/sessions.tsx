"use client";
import { PageHead } from "@/components/app/shell/page-head";

import { TimeTimer, type TimerProps } from "./time-timer";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { WorkHistory } from "@devws/contracts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Icon } from "@/components/ui/icon";
import { EmptyState } from "@/components/ui/surfaces";
import { DirectorySearch } from "../directory-search";
import { useHydrated } from "../use-hydrated";
import {
  address,
  billing,
  parse,
  periods,
  preset,
  step,
  validRange,
  type Controls,
  type Range,
} from "./query";
import { Rows, Totals } from "./results";
import { useHistory } from "./use-history";

type Props = {
  timer: TimerProps;
  tabs: ReactNode;
  workspaceId: string;
  owner: boolean;
  projects: { id: string; name: string }[];
  timeZone: string;
  initial: Controls;
  first: WorkHistory | null;
};
const selectClass = "h-9 min-w-0 max-w-full rounded-lg border bg-card px-2 text-sm hover:bg-muted";
function Period({
  range,
  today,
  change,
}: {
  range: Range;
  today: () => string;
  change: (next: Range) => void;
}) {
  const ready = useHydrated();
  const [custom, setCustom] = useState(false);
  const [error, setError] = useState(false);
  const period = useRef<HTMLSelectElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (error) message.current?.focus();
  }, [error]);
  const previous = step(range, -1),
    next = step(range, 1);
  function apply(next: Range) {
    setCustom(false);
    setError(false);
    change(next);
  }
  return (
    <>
      <div className="flex min-w-0 items-center gap-1">
        <Button
          aria-label="Previous period"
          disabled={!ready || !previous}
          variant="outline"
          onClick={() => previous && apply(previous)}
        >
          <Icon name="down" className="rotate-90" />
        </Button>
        <select
          ref={period}
          disabled={!ready}
          className={selectClass}
          aria-label="Period"
          value={custom ? "custom" : (range.period ?? "dates")}
          onChange={(event) => {
            const value = event.target.value;
            if (value === "custom") setCustom(true);
            else apply(preset(value as keyof typeof periods, today()));
          }}
        >
          {Object.entries(periods).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
          {!range.period && (
            <option disabled value="dates">
              {range.from} – {range.to}
            </option>
          )}
          {range.period === "calendar" && (
            <option disabled value="calendar">
              {range.from.slice(0, 7)}
            </option>
          )}
          <option value="custom">Custom dates</option>
        </select>
        <Button
          aria-label="Next period"
          disabled={!ready || !next}
          variant="outline"
          onClick={() => next && apply(next)}
        >
          <Icon name="down" className="-rotate-90" />
        </Button>
      </div>
      {custom && (
        <form
          key={range.from + range.to}
          className="flex min-w-0 flex-wrap items-end gap-2 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const from = String(form.get("from")),
              to = String(form.get("to"));
            if (!validRange(from, to)) {
              setError(true);
              message.current?.focus();
              return;
            }
            period.current?.focus();
            apply({ from, to });
          }}
        >
          {(["from", "to"] as const).map((key) => (
            <label key={key} className="grid min-w-0 gap-1">
              {key === "from" ? "From" : "To"}
              <Input
                type="date"
                name={key}
                required
                defaultValue={range[key]}
                onChange={() => setError(false)}
              />
            </label>
          ))}
          <Button type="submit">Apply dates</Button>
          {error && (
            <p role="alert" tabIndex={-1} ref={message}>
              Choose 1 to 366 days. The end date must be on or after the start date.
            </p>
          )}
        </form>
      )}
    </>
  );
}

export function Sessions({
  timer,
  tabs,
  workspaceId,
  owner,
  projects,
  timeZone,
  initial,
  first,
}: Props) {
  const path = "/app/workspaces/" + workspaceId + "/time";
  const ready = useHydrated();
  const [selection, setControls] = useState(initial);
  const [text, setText] = useState("");
  const result = useHistory(workspaceId, owner, initial, first, selection, text, timeZone);
  const { controls: c, state, data, today } = result;
  const notice = useRef<HTMLParagraphElement>(null);
  const paging = useRef<HTMLParagraphElement>(null);
  const names = new Map(projects.map(({ id, name }) => [id, name]));
  const filtered = !!(text.trim() || c.projectId || c.taskId || c.billing);
  const missing = { ...c, billing: "missing" } as const;
  function select(next: Controls) {
    if (address(path, c) !== address(path, next))
      window.history.pushState(null, "", address(path, next));
    setControls(next);
  }
  useLayoutEffect(() => {
    function restore() {
      if (location.pathname !== path) return;
      const params = Object.fromEntries(new URLSearchParams(location.search));
      setControls(parse(params, today(), owner));
    }
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [path, today, owner]);
  return (
    <>
      <PageHead
        title="Time tracking"
        actions={
          owner && (
            <a className={buttonVariants()} href={address(path + "/new", c)}>
              <Icon name="plus" className="size-4" />
              Add time
            </a>
          )
        }
      />
      {tabs}
      <TimeTimer {...timer} refresh={result.retry} />
      <div className="grid min-w-0 gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <Period
            range={c}
            today={today}
            change={(range) => select({ ...c, period: undefined, ...range })}
          />
          <p className="text-sm text-muted-foreground">The running timer is not included.</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <DirectorySearch
            label="Search by task or description"
            ready={ready}
            text={text}
            search={setText}
          />
          <select
            disabled={!ready}
            className={selectClass + " max-w-72"}
            aria-label="Project"
            value={c.projectId ?? ""}
            onChange={(e) => select({ ...c, projectId: e.target.value || undefined })}
          >
            <option value="">All projects</option>
            {c.projectId && !names.has(c.projectId) && (
              <option value={c.projectId}>Project from link</option>
            )}
            {projects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          {owner && (
            <select
              disabled={!ready}
              className={selectClass}
              aria-label="Billing"
              value={c.billing ?? ""}
              onChange={(e) =>
                select({ ...c, billing: (e.target.value as Controls["billing"]) || undefined })
              }
            >
              <option value="">All billing</option>
              {Object.entries(billing).map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </select>
          )}
          {c.taskId && <span className="rounded-lg bg-muted p-2 text-sm">Task from link</span>}
          <Button
            variant="outline"
            disabled={!ready}
            className="aria-disabled:text-muted-foreground"
            aria-disabled={!filtered}
            onClick={() => {
              if (!filtered) return;
              setText("");
              select({ period: c.period, from: c.from, to: c.to });
            }}
          >
            Clear filters
          </Button>
        </div>
      </div>
      <div className="grid min-w-0 gap-4">
        <p
          role="status"
          tabIndex={-1}
          ref={notice}
          className={
            state === "invalid" || state === "loading" ? "text-sm" : "sr-only focus:not-sr-only"
          }
        >
          {state === "invalid"
            ? "Enter 2 to 100 characters to search."
            : state === "loading"
              ? "Loading…"
              : state === "error"
                ? "Sessions unavailable."
                : "Search complete."}
        </p>
        {state === "error" && (
          <div role="alert">
            Could not load sessions.{" "}
            <Button
              onClick={() => {
                notice.current?.focus();
                result.retry();
              }}
            >
              Try again
            </Button>
          </div>
        )}
        {data && (
          <>
            <Totals
              data={data}
              missing={
                owner && (
                  <a
                    className="underline"
                    href={address(path, missing)}
                    onClick={(event) => {
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      notice.current?.focus();
                      select(missing);
                    }}
                  >
                    Missing rate
                  </a>
                )
              }
            />
            {data.items.length ? (
              <Rows
                filters={address("", c)}
                data={data}
                workspaceId={workspaceId}
                owner={owner}
                names={names}
              />
            ) : (
              <EmptyState>
                {filtered ? "No sessions match these filters." : "No saved work in this period."}
              </EmptyState>
            )}
          </>
        )}
        <p ref={paging} tabIndex={-1} role="status" className="sr-only focus:not-sr-only">
          {state === "more"
            ? "Loading more sessions…"
            : state === "error"
              ? "Could not load sessions."
              : data?.nextCursor
                ? "More sessions available."
                : data
                  ? "End of results."
                  : ""}
        </p>
        {data?.nextCursor && (
          <Button
            className="justify-self-center"
            variant="outline"
            disabled={!ready}
            aria-disabled={state === "more"}
            onClick={() => {
              if (state !== "more") {
                paging.current?.focus();
                result.more();
              }
            }}
          >
            Show more
          </Button>
        )}
      </div>
    </>
  );
}
