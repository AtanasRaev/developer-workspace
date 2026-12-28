"use client";
import type { ProjectSearch, SearchProjectsInput } from "@devws/contracts";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Tabs, EmptyState } from "@/components/ui/surfaces";
import { OverviewLink } from "../overview-link";
import { useHydrated } from "../use-hydrated";
import { useWorkspaceDenial } from "../workspace-access";
import {
  address,
  query,
  periods,
  sorts,
  type Action,
  type Controls,
  type Project,
  type Details,
} from "./directory";
import { Grid, ProjectTable } from "./results";
import { Menu } from "./menus";
import { ProjectDialog } from "./project-dialog";

type Page = { items: Project[]; nextCursor: string | null; total: number; other: number };
type Props = {
  workspace: { id: string; team: boolean; owner: boolean; name: string };
  initial: Controls;
  first: Page;
  readDetails: (ids: string[]) => Promise<Record<string, Details>>;
};
export function ProjectDirectory({
  workspace: { id, team, owner, name },
  initial,
  first,
  readDetails,
}: Props) {
  const path = "/app/workspaces/" + id + "/projects";
  const ready = useHydrated();
  const deny = useWorkspaceDenial();
  const [controls, setControls] = useState(initial);
  const { list, sort, archived, period } = controls;
  const [page, setPage] = useState(first);
  const [action, open] = useState<Action>();
  const [text, setText] = useState("");
  const [state, setState] = useState<"ready" | "loading" | "more" | "error" | "invalid">("ready");
  const current = useRef<AbortController | null>(null);
  const delay = useRef<ReturnType<typeof setTimeout>>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    function checklist() {
      if (owner && !initial.archived && location.hash === "#create-project-name") {
        open({ kind: "create" });
        history.replaceState(null, "", location.pathname + location.search);
      }
    }
    window.addEventListener("hashchange", checklist);
    const frame = requestAnimationFrame(checklist);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", checklist);
      current.current?.abort();
      clearTimeout(delay.current);
    };
  }, [owner, initial.archived]);

  function load(next: Controls, value: string, more = false, wait = 0) {
    clearTimeout(delay.current);
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    const { signal } = request;
    const length = [...value.trim()].length;
    if (length === 1 || length > 100) {
      setState("invalid");
      return;
    }
    setState(more ? "more" : "loading");
    async function search(body: SearchProjectsInput): Promise<ProjectSearch> {
      const response = await fetch(path.replace("/app/", "/api/v1/") + "/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        await deny(response, signal);
        throw new Error("Search failed");
      }
      return (await response.json()).data;
    }
    delay.current = setTimeout(async () => {
      try {
        const [active, other] = await Promise.all([
          search(query(next, value, more ? (page.nextCursor ?? undefined) : undefined)),
          more
            ? undefined
            : search({ ...query({ ...next, archived: !next.archived }, value), limit: 1 }),
        ]);
        if (signal.aborted) return;
        const ids = active.items.map((p) => p.id);
        const extra: Record<string, Details> = ids.length
          ? await readDetails(ids).catch(() => ({}))
          : {};
        if (signal.aborted) return;
        const rows = active.items.map((p) => ({ ...p, ...extra[p.id] }));
        setPage({
          items: more ? [...page.items.filter((p) => !ids.includes(p.id)), ...rows] : rows,
          total: active.total ?? page.total,
          other: other?.total ?? page.other,
          nextCursor: active.nextCursor,
        });
        setState("ready");
      } catch {
        if (!signal.aborted) setState("error");
      }
    }, wait);
  }
  function link(
    change: Partial<Controls>,
    selected: boolean,
    label: ReactNode,
    className?: string,
  ) {
    const next = { ...controls, ...change };
    const href = address(path, next);
    return (
      <a
        href={href}
        className={className}
        aria-current={selected ? "page" : undefined}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          history.replaceState(null, "", href);
          setControls(next);
          if (next.archived !== archived || next.sort !== sort) load(next, text);
        }}
      >
        {label}
      </a>
    );
  }
  function choices<Type extends string>(
    labels: Record<Type, string>,
    field: "sort" | "period",
    choice: Type,
  ) {
    return (
      <Menu
        alignStart={field === "period"}
        title={(field === "sort" ? "Sort: " : "Tracked time: ") + labels[choice]}
        button={
          <>
            {labels[choice]} <Icon name="down" className="size-3" />
          </>
        }
      >
        {(Object.keys(labels) as Type[]).map((key) => (
          <Fragment key={key}>{link({ [field]: key }, key === choice, labels[key])}</Fragment>
        ))}
      </Menu>
    );
  }
  const Results = list ? ProjectTable : Grid;
  const waiting = state !== "ready" && state !== "more";
  const count = (other: boolean) => (waiting ? "…" : other ? page.other : page.total);
  const viewClass =
    "flex items-center gap-1.5 rounded-md px-3 py-1.5 hover:text-foreground aria-current:bg-card aria-current:text-accent-foreground aria-current:shadow-sm";
  return (
    <main
      data-project-directory
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 tabIndex={-1} ref={heading} className="text-title font-semibold tracking-tight">
            Projects
          </h1>
          {team && <p className="text-sm wrap-anywhere text-muted-foreground">{name}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          {owner && (
            <>
              <a
                href={path.replace(/projects$/, "clients")}
                className="flex items-center gap-2 hover:underline"
              >
                <Icon name="clients" />
                Clients
              </a>
              {!archived && (
                <Button disabled={!ready} onClick={() => open({ kind: "create" })}>
                  <Icon name="plus" />
                  New project
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      <Tabs label="Project lists">
        {link(
          { archived: false },
          !archived,
          <>
            Active{" "}
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{count(archived)}</span>
          </>,
        )}
        {link(
          { archived: true },
          archived,
          <>
            Archived{" "}
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{count(!archived)}</span>
          </>,
        )}
      </Tabs>
      <div className="flex min-w-0 flex-wrap items-center gap-3 text-sm">
        <nav
          aria-label="View"
          className="flex rounded-lg bg-muted p-1 font-medium text-muted-foreground"
        >
          {link(
            { list: false },
            !list,
            <>
              <Icon name="grid-2x2" />
              Grid
            </>,
            viewClass,
          )}
          {link(
            { list: true },
            list,
            <>
              <Icon name="menu" />
              List
            </>,
            viewClass,
          )}
        </nav>
        <label className="relative min-w-0 grow basis-60">
          <Icon name="search" className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input
            type="search"
            className="pl-9"
            placeholder="Search by name or repository"
            aria-label="Search projects"
            autoComplete="off"
            disabled={!ready}
            value={text}
            onChange={(event) => {
              const value = event.target.value;
              setText(value);
              load(controls, value, false, 250);
            }}
          />
        </label>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {period && choices(periods, "period", period)}
          {choices(sorts, "sort", sort)}
        </div>
      </div>
      {team && (
        <p className="text-sm text-muted-foreground">
          Only people who share their status and project appear here. Others may also be working.
        </p>
      )}
      {state === "invalid" ? (
        <p role="status">Enter 2 to 100 characters to search.</p>
      ) : state === "error" ? (
        <div role="alert">
          Projects unavailable. <Button onClick={() => load(controls, text)}>Try again</Button>
        </div>
      ) : state === "loading" ? (
        <p role="status">Loading…</p>
      ) : page.items.length ? (
        <>
          <Results items={page.items} team={team} path={path} period={period} open={open} />
          {page.nextCursor && (
            <Button
              className="justify-self-center"
              variant="outline"
              disabled={!ready || state === "more"}
              onClick={() => load(controls, text, true)}
            >
              {state === "more" ? "Loading…" : "Show more"}
            </Button>
          )}
        </>
      ) : (
        <EmptyState>
          {text.trim()
            ? "No matching projects. Try a different name or repository."
            : archived
              ? "No archived projects."
              : owner
                ? "No active projects. Create a project to add tasks and track time."
                : "No active projects. Ask the workspace owner to create a project."}
        </EmptyState>
      )}
      <OverviewLink className="w-fit text-sm text-muted-foreground underline">
        Back to overview
      </OverviewLink>
      {action && (
        <ProjectDialog
          action={action}
          path={path}
          team={team}
          close={() => open(undefined)}
          reload={() => {
            open(undefined);
            requestAnimationFrame(() => heading.current?.focus());
            load(controls, text);
          }}
        />
      )}
    </main>
  );
}
