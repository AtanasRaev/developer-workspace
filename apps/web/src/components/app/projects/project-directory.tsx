"use client";
import { PageHead } from "@/components/app/shell/page-head";

import { apiFetch } from "@/lib/api/client";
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
import { Tabs } from "@/components/ui/surfaces";
import { useDirectory } from "../use-directory";

import { useHydrated } from "../use-hydrated";
import { AccessDenied, useWorkspaceDenial } from "../workspace-access";
import {
  address,
  directoryControls,
  projectDetails,
  query,
  filters,
  periods,
  sorts,
  type Action,
  type Controls,
  type Project,
  type Reports,
} from "./directory";
import { Grid, ProjectTable, Footer } from "./results";
import { Menu } from "@/components/ui/menu";
import "./projects.css";
import { workspaceDenied } from "./workspace-denied";
import { ProjectDialog, type Created } from "./project-dialog";

type Page = { items: Project[]; nextCursor: string | null; total: number; other: number };
type Props = {
  workspace: { id: string; team: boolean; owner: boolean; name: string };
  initial: Controls;
  first: Page;
};
export function ProjectDirectory({ workspace: { id, team, owner }, initial, first }: Props) {
  const path = "/app/workspaces/" + id + "/projects";
  const ready = useHydrated();
  const deny = useWorkspaceDenial();
  const accessDenied = useContext(AccessDenied);
  const [controls, setControls] = useState(initial);
  const { list, sort, archived, period, filter } = controls;
  const [created, setCreated] = useState<Created>();
  const [action, open] = useState<Action>();
  const [search, setSearch] = useState({ text: "" });
  const { text } = search;
  const heading = useRef<HTMLHeadingElement>(null);
  const request = useMemo(
    () => ({ first, archived, sort, filter, search }),
    [first, archived, sort, filter, search],
  );

  const api = "/api/v1/workspaces/" + id + "/";
  const {
    page,
    state,
    more,
    retry,
    clearNotice: clearChange,
  } = useDirectory(request, findPage, loadDetails);

  const notice = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    notice.current?.focus();
  }, [created]);

  function clearNotice() {
    setCreated(undefined);
    clearChange();
  }
  const clearOnRestore = useEffectEvent(clearNotice);

  useLayoutEffect(() => {
    function fromAddress() {
      if (location.pathname !== path) return;
      clearOnRestore();
      const params = new URLSearchParams(location.search);
      const next = directoryControls(Object.fromEntries(params), owner);
      if (params.has("filter") && !next.filter) {
        params.delete("filter");
        history.replaceState(null, "", path + (params.size ? "?" + params : "") + location.hash);
      }
      setControls(next);
    }
    fromAddress();
    window.addEventListener("popstate", fromAddress);
    return () => window.removeEventListener("popstate", fromAddress);
  }, [path, owner]);

  function select(next: Controls) {
    if (filter !== next.filter) history.pushState(null, "", address(path, next));
    else history.replaceState(null, "", address(path, next));
    setControls(next);
  }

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

  async function findPage(signal: AbortSignal, previous?: Page): Promise<Page> {
    async function find(body: SearchProjectsInput): Promise<ProjectSearch> {
      const response = await apiFetch(api + "projects/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) {
        if (response.status === 403 && controls.filter === "budget" && !signal.aborted) {
          history.replaceState(null, "", address(path, { ...controls, filter: undefined }));
          accessDenied?.("Checking access…");
        } else await deny(response, signal);
        throw new Error("Search failed");
      }
      return (await response.json()).data;
    }
    const cursor = previous?.nextCursor ?? undefined;
    const [active, other] = await Promise.all([
      find(query(controls, text, cursor)),
      cursor ? undefined : find({ ...query({ ...controls, archived: !archived }, text), limit: 1 }),
    ]);
    return {
      items: active.items,
      total: active.total ?? previous!.total,
      other: other?.total ?? previous!.other,
      nextCursor: active.nextCursor,
    };
  }

  function loadDetails(
    found: Page,
    signal: AbortSignal,
    update: (page: Page, waiting: boolean) => void,
  ) {
    const ids = found.items.map((p) => p.id);
    const reports: Reports = {
      ...(!owner && { figures: null, budgets: null }),
      ...(!team && { statuses: null }),
    };
    function publish() {
      if (signal.aborted) return;
      const extra = projectDetails(ids, reports);
      const items = found.items.map((p) => ({ ...p, ...extra[p.id] }));
      const waiting =
        reports.budgets === undefined ||
        (ids.length > 0 && (reports.figures === undefined || reports.statuses === undefined));
      update({ ...found, items }, waiting);
    }

    async function report(key: keyof Reports, route: string) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      try {
        const response = await apiFetch(api + route, { signal: deadline, cache: "no-store" });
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
    if (owner) void report("budgets", "project-budgets");
    if (ids.length) {
      if (owner) {
        const params = new URLSearchParams(ids.map((id) => ["projectId", id]));
        void report("figures", "project-figures?" + params);
      }
      if (team) void report("statuses", "work-status/shared");
    }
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
          const menu = event.currentTarget.closest("details");
          if (menu) {
            menu.open = false;
            menu.querySelector("summary")?.focus({ preventScroll: true });
          }
          select(next);
        }}
      >
        {label}
      </a>
    );
  }
  function choices<Type extends string>(
    labels: Record<Type, string>,
    field: "sort" | "period" | "filter",
    choice: Type,
  ) {
    const title = { sort: "Sort", period: "Tracked time", filter: "Filter" }[field];
    return (
      <div className={"project-" + field}>
        <Menu
          label={title}
          summary={
            <summary
              aria-label={title + ": " + labels[choice]}
              data-selected={field === "filter" && !!filter}
              className="flex min-h-[34px] list-none items-center gap-2 rounded-md border bg-card px-2.5 hover:bg-muted"
            >
              <Icon
                name={field === "period" ? "calendar" : field}
                className="size-4 text-muted-foreground"
              />
              {choice === "all" ? "Filter" : labels[choice]}
              {field !== "filter" && (
                <Icon name="down" className="size-3.5 text-muted-foreground" />
              )}
            </summary>
          }
        >
          {(Object.keys(labels) as Type[]).map((key) =>
            key === "budget" && !owner ? null : (
              <Fragment key={key}>
                {link({ [field]: key === "all" ? undefined : key }, key === choice, labels[key])}
              </Fragment>
            ),
          )}
        </Menu>
      </div>
    );
  }
  const waiting = state === "loading" || state === "invalid" || state === "error";
  const count = (other: boolean) => (waiting ? "…" : other ? page.other : page.total);
  const viewClass =
    "flex items-center gap-1.5 rounded px-3 py-1 hover:text-foreground aria-[current=page]:bg-border aria-[current=page]:text-foreground aria-[current=page]:shadow-sm [&_svg]:size-4";
  return (
    <main
      onClickCapture={created || state === "changed" ? clearNotice : undefined}
      data-project-directory
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-4"
    >
      <PageHead
        title="Projects"
        headingRef={heading}
        actions={
          owner &&
          !archived && (
            <Button disabled={!ready} onClick={() => open({ kind: "create" })}>
              <Icon name="plus" /> New project
            </Button>
          )
        }
      />
      <Tabs label="Project lists">
        {link(
          { archived: false },
          !archived,
          <>
            <Icon name="folders" />
            Active{" "}
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs">{count(archived)}</span>
          </>,
        )}
        {link(
          { archived: true },
          archived,
          <>
            <Icon name="archive" />
            Archived{" "}
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs">{count(!archived)}</span>
          </>,
        )}
      </Tabs>
      <div className="project-tools flex min-w-0 flex-wrap items-center gap-2.5 text-[13px]">
        <nav aria-label="View" className="flex rounded-lg border p-[3px] text-muted-foreground">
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
              <Icon name="list" />
              List
            </>,
            viewClass,
          )}
        </nav>
        <label className="relative w-[245px] min-w-0 max-sm:order-last max-sm:w-full">
          <Icon name="search" className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input
            type="search"
            className="h-[34px] border-border bg-card pl-9 text-sm"
            placeholder="Search projects…"
            title="Search by name or repository"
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
        {choices(filters, "filter", filter ?? "all")}
        <div className="ml-auto flex flex-wrap justify-end gap-2.5">
          {period && choices(periods, "period", period)}
          {choices(sorts, "sort", sort)}
        </div>
      </div>
      {created && (
        <p
          role="status"
          tabIndex={-1}
          ref={notice}
          className="rounded-xl border bg-card p-4 text-sm"
        >
          {created.message}{" "}
          <a
            className="font-medium text-accent-foreground underline"
            href={path + "/" + created.id}
          >
            Open project<span className="sr-only"> {created.name}</span>
          </a>
        </p>
      )}
      {state === "changed" && <p role="status">The list changed. It starts from the beginning.</p>}
      {list && (
        <ProjectTable
          items={waiting ? [] : page.items}
          team={team}
          path={path}
          period={period}
          open={open}
          sort={sort}
          link={link}
        />
      )}
      {waiting || !page.items.length ? (
        <div className="grid min-h-[219px] place-content-center justify-items-center gap-3 rounded-xl border border-dashed p-4 text-center text-sm text-muted-foreground">
          {state === "invalid" ? (
            <p role="status">Enter 2 to 100 characters to search.</p>
          ) : state === "error" ? (
            <div role="alert">
              Projects unavailable. <Button onClick={retry}>Try again</Button>
            </div>
          ) : state === "loading" ? (
            <p role="status">Loading…</p>
          ) : (
            <>
              <Icon name="folders" className="size-7" />
              <p role="status">
                {filter || text.trim()
                  ? "No matching projects. Try a different name or repository."
                  : archived
                    ? "No archived projects."
                    : owner
                      ? "No active projects. Create a project to add tasks and track time."
                      : "No active projects. Ask the workspace owner to create a project."}
              </p>
              {(filter || text.trim()) && (
                <Button
                  variant="outline"
                  onClick={() => {
                    select({ ...controls, filter: undefined });
                    setSearch({ text: "" });
                    heading.current?.focus();
                  }}
                >
                  Show all projects
                </Button>
              )}
            </>
          )}
        </div>
      ) : (
        <>
          {!list && <Grid items={page.items} team={team} path={path} period={period} open={open} />}
          <Footer count={page.items.length} total={page.total} team={team} owner={owner} />
          {page.nextCursor && (
            <Button
              className="justify-self-center"
              variant="outline"
              disabled={!ready || state === "more" || state === "details"}
              onClick={more}
            >
              {state === "more" ? "Loading…" : "Show more"}
            </Button>
          )}
        </>
      )}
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
              const next: Controls = {
                ...controls,
                filter: undefined,
                archived: false,
                sort: "updated",
              };
              select(next);
            }
            setSearch({ text: mode === "reload" ? text : "" });
          }}
        />
      )}
    </main>
  );
}
