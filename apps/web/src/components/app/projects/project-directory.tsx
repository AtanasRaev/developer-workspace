"use client";
import type { ProjectSearch, SearchProjectsInput } from "@devws/contracts";
import {
  Fragment,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Tabs, EmptyState } from "@/components/ui/surfaces";
import { OverviewLink } from "../overview-link";
import { useHydrated } from "../use-hydrated";
import { AccessDenied, useWorkspaceDenial } from "../workspace-access";
import {
  address,
  directoryControls,
  limit,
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
type Result = {
  request: { first: Page; archived: boolean; sort: Controls["sort"]; search: { text: string } };
  page: Page;
  state: "ready" | "changed" | "details" | "loading" | "more" | "error" | "invalid";
};
const seen = new WeakSet<Page>();
type Props = {
  workspace: { id: string; team: boolean; owner: boolean; name: string };
  initial: Controls;
  first: Page;
  readDetails: (ids: string[]) => Promise<Record<string, Details> | null>;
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
  const accessDenied = useContext(AccessDenied);
  const [controls, setControls] = useState(initial);
  const { list, sort, archived, period } = controls;
  const [action, open] = useState<Action>();
  const [search, setSearch] = useState({ text: "" });
  const { text } = search;
  const heading = useRef<HTMLHeadingElement>(null);
  const request = useMemo(
    () => ({ first, archived, sort, search }),
    [first, archived, sort, search],
  );

  // A server response supplies one unfiltered page, once. For every other
  // request hide the previous rows and totals before the browser paints.
  function start(previous?: Result): Result {
    const length = [...text.trim()].length;
    const direct =
      !seen.has(first) &&
      !text &&
      initial.archived === archived &&
      initial.sort === sort &&
      (!previous || (previous.page.items.length <= limit && previous.state !== "more"));
    const state = length === 1 || length > 100 ? "invalid" : direct ? "ready" : "loading";
    return { request, page: first, state };
  }
  const [result, setResult] = useState<Result>(() => start());
  if (result.request !== request) setResult(start(result));
  const { page, state } = result;

  function clearNotice() {
    setResult((value) => (value.state === "changed" ? { ...value, state: "ready" } : value));
  }

  useLayoutEffect(() => {
    function fromAddress() {
      if (location.pathname !== path) return;
      clearNotice();
      setControls(
        directoryControls(Object.fromEntries(new URLSearchParams(location.search)), owner),
      );
    }
    fromAddress();
    window.addEventListener("popstate", fromAddress);
    return () => window.removeEventListener("popstate", fromAddress);
  }, [path, owner]);

  function select(next: Controls) {
    history.replaceState(null, "", address(path, next));
    setControls(next);
  }

  useEffect(() => {
    function restore(event: PageTransitionEvent) {
      if (event.persisted) setSearch((value) => ({ ...value }));
    }
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  useEffect(() => {
    function checklist() {
      if (owner && !archived && location.hash === "#create-project-name") {
        open({ kind: "create" });
        history.replaceState(null, "", location.pathname + location.search);
      }
    }
    window.addEventListener("hashchange", checklist);
    const frame = requestAnimationFrame(checklist);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", checklist);
    };
  }, [owner, archived]);

  const read = useEffectEvent(async (controller: AbortController) => {
    let append = state === "more" ? page : undefined;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    // The server action does not take a signal. Release the UI even if it never returns.
    function stop() {
      if (!controller.signal.aborted) setResult({ request, page, state: "error" });
    }
    signal.addEventListener("abort", stop);
    async function find(body: SearchProjectsInput): Promise<ProjectSearch> {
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
    try {
      const results = (cursor?: string) =>
        Promise.all([
          find(query(controls, text, cursor)),
          cursor
            ? undefined
            : find({ ...query({ ...controls, archived: !archived }, text), limit: 1 }),
        ]);
      let [active, other] = await results(append?.nextCursor ?? undefined);
      signal.throwIfAborted();
      const restart =
        append &&
        !active.nextCursor &&
        new Set([...append.items, ...active.items].map((p) => p.id)).size !== append.total;
      if (restart) {
        append = undefined;
        [active, other] = await results();
        signal.throwIfAborted();
      }
      const found = {
        items: active.items,
        total: active.total ?? page.total,
        other: other?.total ?? page.other,
        nextCursor: active.nextCursor,
      };
      // Next can queue the details action behind a pending navigation.
      // Keep the search results usable while those reports load.
      if (!append) {
        setResult({ request, page: found, state: "details" });
      }
      const ids = active.items.map((p) => p.id);
      const extra: Record<string, Details> | null = ids.length ? await readDetails(ids) : {};
      if (signal.aborted) return;
      if (extra === null) {
        accessDenied?.("Checking access…");
        return;
      }
      const rows = active.items.map((p) => ({ ...p, ...extra[p.id] }));
      const items = append ? [...append.items.filter((p) => !ids.includes(p.id)), ...rows] : rows;
      setResult({ request, page: { ...found, items }, state: restart ? "changed" : "ready" });
    } catch {
      if (!signal.aborted) setResult({ request, page, state: "error" });
    } finally {
      signal.removeEventListener("abort", stop);
      controller.abort();
    }
  });
  const pending = state === "loading" || state === "more" || state === "details";
  useLayoutEffect(() => {
    seen.add(first);
    if (!pending) return;
    const controller = new AbortController();
    const delay = setTimeout(() => void read(controller), request.search.text ? 250 : 0);
    return () => {
      clearTimeout(delay);
      controller.abort();
    };
  }, [first, request, pending]);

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
          select(next);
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
  const waiting = state === "loading" || state === "invalid" || state === "error";
  const count = (other: boolean) => (waiting ? "…" : other ? page.other : page.total);
  const viewClass =
    "flex items-center gap-1.5 rounded-md px-3 py-1.5 hover:text-foreground aria-current:bg-card aria-current:text-accent-foreground aria-current:shadow-sm";
  return (
    <main
      onClickCapture={state === "changed" ? clearNotice : undefined}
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
            onChange={(event) => setSearch({ text: event.target.value })}
          />
        </label>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {period && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Completed sessions only</span>
              {choices(periods, "period", period)}
            </div>
          )}
          {choices(sorts, "sort", sort)}
        </div>
      </div>
      {team && (
        <p className="text-sm text-muted-foreground">
          Only people who share their status and project appear here. Others may also be working.
        </p>
      )}
      {state === "changed" && <p role="status">The list changed. It starts from the beginning.</p>}
      {state === "invalid" ? (
        <p role="status">Enter 2 to 100 characters to search.</p>
      ) : state === "error" ? (
        <div role="alert">
          Projects unavailable. <Button onClick={() => setSearch({ text })}>Try again</Button>
        </div>
      ) : state === "loading" ? (
        <p role="status">Loading…</p>
      ) : page.items.length ? (
        <>
          <Results
            loading={state === "details"}
            items={page.items}
            team={team}
            path={path}
            period={period}
            open={open}
          />
          {page.nextCursor && (
            <Button
              className="justify-self-center"
              variant="outline"
              disabled={!ready || state === "more" || state === "details"}
              onClick={() => setResult({ ...result, state: "more" })}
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
          close={(mode) => {
            open(undefined);
            if (mode === "cancel") return;
            heading.current?.focus();
            if (mode === "recent") {
              const next: Controls = { ...controls, archived: false, sort: "updated" };
              select(next);
            }
            setSearch({ text: mode === "recent" ? "" : text });
          }}
        />
      )}
    </main>
  );
}
