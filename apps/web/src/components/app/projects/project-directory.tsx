"use client";
import Link from "next/link";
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
  projectDetails,
  query,
  periods,
  sorts,
  type Action,
  type Controls,
  type Project,
  type Reports,
} from "./directory";
import { Grid, ProjectTable } from "./results";
import { Menu } from "./menus";
import { workspaceDenied } from "./workspace-denied";
import { ProjectDialog, type Created } from "./project-dialog";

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
};
export function ProjectDirectory({ workspace: { id, team, owner, name }, initial, first }: Props) {
  const path = "/app/workspaces/" + id + "/projects";
  const ready = useHydrated();
  const deny = useWorkspaceDenial();
  const accessDenied = useContext(AccessDenied);
  const [controls, setControls] = useState(initial);
  const { list, sort, archived, period } = controls;
  const [created, setCreated] = useState<Created>();
  const [action, open] = useState<Action>();
  const [search, setSearch] = useState({ text: "" });
  const { text } = search;
  const heading = useRef<HTMLHeadingElement>(null);
  const request = useMemo(
    () => ({ first, archived, sort, search }),
    [first, archived, sort, search],
  );

  // A restored page can reuse the same server response. Later responses can
  // predate a write, so only a fresh mount may display the server rows.
  const [result, setResult] = useState<Result>(() => ({
    request,
    page: first,
    state: seen.has(first) ? "loading" : "ready",
  }));
  if (result.request !== request) {
    const length = [...text.trim()].length;
    setResult({
      request,
      page: first,
      state: length === 1 || length > 100 ? "invalid" : "loading",
    });
  }
  const { page, state } = result;

  const notice = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    notice.current?.focus();
  }, [created]);

  function clearNotice() {
    setCreated(undefined);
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
    const api = "/api/v1/workspaces/" + id + "/";
    async function find(body: SearchProjectsInput): Promise<ProjectSearch> {
      const response = await fetch(api + "projects/search", {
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
      const ids = active.items.map((p) => p.id);
      const previous = append?.items.filter((p) => !ids.includes(p.id)) ?? [];
      const reports: Reports = {
        ...(!owner && { figures: null, budgets: null }),
        ...(!team && { statuses: null }),
      };
      function publish() {
        if (controller.signal.aborted) return;
        const extra = projectDetails(ids, reports);
        const items = [...previous, ...found.items.map((p) => ({ ...p, ...extra[p.id] }))];
        const waiting =
          ids.length &&
          (reports.figures === undefined ||
            reports.budgets === undefined ||
            reports.statuses === undefined);
        setResult({
          request,
          page: { ...found, items },
          state: waiting ? "details" : restart ? "changed" : "ready",
        });
      }

      async function report(key: keyof Reports, route: string) {
        const deadline = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
        try {
          const response = await fetch(api + route, { signal: deadline, cache: "no-store" });
          if (!response.ok && (await workspaceDenied(response)) && !deadline.aborted) {
            accessDenied?.("Checking access…");
            return;
          }
          reports[key] = response.ok ? ((await response.json()).data ?? null) : null;
        } catch {
          reports[key] = null;
        }
        publish();
      }
      publish();
      if (ids.length) {
        if (owner) {
          const params = new URLSearchParams(ids.map((id) => ["projectId", id]));
          void report("figures", "project-figures?" + params);
          void report("budgets", "project-budgets");
        }
        if (team) void report("statuses", "work-status/shared");
      }
    } catch {
      if (!controller.signal.aborted) setResult({ request, page, state: "error" });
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
      onClickCapture={created || state === "changed" ? clearNotice : undefined}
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
              setCreated(undefined);
              setSearch({ text: event.target.value });
            }}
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
      {created && (
        <p
          role="status"
          tabIndex={-1}
          ref={notice}
          className="rounded-xl border bg-card p-4 text-sm"
        >
          {created.message}{" "}
          <Link
            className="font-medium text-accent-foreground underline"
            href={path + "/" + created.id}
          >
            Open project<span className="sr-only"> {created.name}</span>
          </Link>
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
          <Results items={page.items} team={team} path={path} period={period} open={open} />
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
            if (mode === "cancel") {
              if (
                document.activeElement === document.body ||
                document.activeElement?.closest("dialog")
              )
                heading.current?.focus();
              return;
            }
            if (typeof mode === "object") setCreated(mode);
            else heading.current?.focus();
            if (mode !== "reload") {
              const next: Controls = { ...controls, archived: false, sort: "updated" };
              select(next);
            }
            setSearch({ text: mode === "reload" ? text : "" });
          }}
        />
      )}
    </main>
  );
}
