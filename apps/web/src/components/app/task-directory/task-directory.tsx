"use client";
import { useLayoutEffect, useMemo, useState } from "react";
import type { TaskStatus } from "@devws/contracts/task-values";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/surfaces";
import { useDirectory } from "../use-directory";
import { useHydrated } from "../use-hydrated";
import { useWorkspaceDenial } from "../workspace-access";
import { Cards, Status, TaskTable } from "./results";
import {
  address,
  parse,
  query,
  statuses,
  taskPage,
  total,
  filters,
  type Controls,
  type Page,
  type Scope,
} from "./query";
import { Toolbar } from "./toolbar";

type Props = { initial: Controls; scope: Scope; first: (Page | null)[] };
type Current = Props & {
  controls: Controls;
  search: { text: string };
  select: (next: Controls) => void;
  changeText: (text: string) => void;
};

function useTasks(
  { controls, initial, scope, first, search }: Current,
  index: number,
  status?: TaskStatus,
) {
  const deny = useWorkspaceDenial();
  const request = useMemo(() => {
    const seed = controls === initial && !search.text ? first[index] : undefined;
    return {
      first: seed ?? { items: [], total: 0, nextCursor: null },
      search,
      initialState:
        seed === null ? ("error" as const) : seed === undefined ? ("loading" as const) : undefined,
    };
  }, [controls, initial, first, index, search]);
  return useDirectory<Page>(request, async (signal, previous) => {
    const input = query(
      controls,
      scope.personal,
      status,
      search.text,
      previous?.nextCursor ?? undefined,
    );
    const response = await fetch("/api/v1/tasks/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal,
    });
    if (!response.ok) {
      await deny(response, signal);
      throw new Error("Task search failed");
    }
    return taskPage((await response.json()).data, input, previous);
  });
}
type Result = ReturnType<typeof useTasks>;
function visible({ state }: Result) {
  return state === "ready" || state === "changed" || state === "more";
}

function Results({
  result,
  current,
  emptyTab,
}: {
  result: Result;
  current: Current;
  emptyTab?: boolean;
}) {
  const ready = useHydrated();
  const { page, state, retry, more } = result;
  const { controls, scope, search } = current;
  const { tab, view } = controls;
  const filtered =
    search.text.trim() || Object.keys(filters).some((key) => controls[key as keyof typeof filters]);
  const empty = {
    my: (
      <>
        You have no Personal tasks or Team tasks assigned to you.{" "}
        <a href={"/app/workspaces/" + scope.personal + "/projects"} className="underline">
          Open projects
        </a>
      </>
    ),
    personal: "You have no active Personal tasks.",
    team: "This Team has no active tasks.",
    all: "There are no active tasks in your workspaces.",
    archived: "There are no archived tasks in your workspaces.",
  };
  if (state === "loading") return <p role="status">Loading…</p>;
  if (state === "error")
    return (
      <div role="alert">
        Tasks unavailable.{" "}
        <Button disabled={!ready} onClick={retry}>
          Try again
        </Button>
      </div>
    );
  const Display = view === "board" ? Cards : TaskTable;
  return (
    <>
      {state === "changed" && <p role="status">The list changed. It starts from the beginning.</p>}
      {page.items.length ? (
        <Display items={page.items} tab={tab} />
      ) : (
        <EmptyState>
          {filtered
            ? "No matching tasks."
            : view === "board" && !emptyTab
              ? "No tasks in this column."
              : empty[tab]}
        </EmptyState>
      )}
      {page.nextCursor && (
        <Button
          className="justify-self-center"
          disabled={!ready || state === "more"}
          variant="outline"
          onClick={more}
        >
          {state === "more" ? "Loading…" : "Show more"}
        </Button>
      )}
    </>
  );
}

function List(current: Current) {
  const result = useTasks(current, 0);
  return <Directory current={current} results={[result]} />;
}
function Board(current: Current) {
  const todo = useTasks(current, 0, "TODO");
  const progress = useTasks(current, 1, "IN_PROGRESS");
  const done = useTasks(current, 2, "DONE");
  return <Directory current={current} results={[todo, progress, done]} />;
}
function Directory({ current, results }: { current: Current; results: Result[] }) {
  const { controls, scope, search, changeText, select } = current;
  const counts = results.find(visible)?.page.countsByStatus;
  // A column can restart on its own with a newer count.
  const count =
    controls.view === "board" && results.every(visible)
      ? results.reduce((sum, result) => sum + result.page.total, 0)
      : counts
        ? total(counts)
        : undefined;
  return (
    <>
      <Toolbar
        scope={scope}
        controls={controls}
        select={select}
        text={search.text}
        search={changeText}
        count={count}
      />
      {results[0]!.state === "invalid" ? (
        <p role="status">Enter 2 to 100 characters to search.</p>
      ) : controls.view === "list" ? (
        <Results current={current} result={results[0]!} />
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
          {results.map((result, index) => {
            const status = statuses[index]!;
            return (
              <section
                key={status}
                aria-labelledby={status}
                className="grid min-w-0 grid-cols-1 gap-3 rounded-xl bg-muted/50 p-3"
              >
                <h2 id={status} className="flex items-center gap-2 text-sm font-semibold">
                  <Status value={status} />
                  {visible(result) && (
                    <span className="rounded-full bg-card px-2 py-0.5 text-xs tabular-nums">
                      {result.page.total}
                    </span>
                  )}
                </h2>
                <Results current={current} result={result} emptyTab={index === 0 && count === 0} />
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
export function TaskDirectory(props: Props) {
  const { initial, scope } = props;
  const [controls, setControls] = useState(initial);
  const [search, setSearch] = useState({ text: "" });
  useLayoutEffect(() => {
    function restore() {
      if (location.pathname !== "/app/tasks") return;
      setControls(parse(Object.fromEntries(new URLSearchParams(location.search)), scope));
    }
    if (
      address(parse(Object.fromEntries(new URLSearchParams(location.search)), scope)) !==
      address(initial)
    )
      restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [initial, scope]);
  function select(next: Controls) {
    if (address(next) === address(controls)) return;
    history.pushState(null, "", address(next));
    setControls(next);
  }
  const View = controls.view === "list" ? List : Board;
  return (
    <main
      data-task-directory
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-5"
    >
      <View
        {...props}
        controls={controls}
        search={search}
        select={select}
        changeText={(text) => setSearch({ text })}
      />
    </main>
  );
}
