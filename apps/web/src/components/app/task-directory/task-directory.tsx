"use client";
import { useLayoutEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/surfaces";
import { useTasks, type Props, type Result } from "./use-tasks";
import { useHydrated } from "../use-hydrated";
import { Cards, Status, TaskTable } from "./results";
import { address, nextAddress, parse, statuses, total, filters, type Controls } from "./query";
import { useActions, type Actions } from "./actions";
import { Toolbar } from "./toolbar";

type Current = Props & {
  controls: Controls;
  search: { text: string };
  select: (next: Controls) => void;
  changeText: (text: string) => void;
};

function visible({ state }: Result) {
  return state === "ready" || state === "changed" || state === "more";
}

function Results({
  actions,
  result,
  current,
  emptyTab,
}: {
  actions: Actions;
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
        You have no active Personal tasks and no active Team tasks assigned to you.{" "}
        <a href={"/app/workspaces/" + scope.personal + "/projects"} className="underline">
          Open projects
        </a>
      </>
    ),
    personal: "You have no active Personal tasks.",
    team: "This Team has no active tasks.",
    all: "There are no active tasks in your workspaces.",
    archived: controls.team
      ? "There are no archived tasks in this Team."
      : "There are no archived tasks in your workspaces.",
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
        <Display actions={actions} items={page.items} tab={tab} />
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

function Directory(current: Current) {
  const { results, conflict, reload } = useTasks(current);
  const actions = useActions(current, results, reload);
  const { controls, scope, search, changeText, select } = current;
  const counts = results[0]!.page.countsByStatus;
  const count =
    conflict || !results.every(visible)
      ? undefined
      : controls.view === "board"
        ? results.reduce((sum, result) => sum + result.page.total, 0)
        : counts
          ? total(counts)
          : undefined;
  return (
    <main
      onClick={actions.waitForSave}
      data-task-directory
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 grid-cols-1 gap-5 [&_a[aria-busy]]:before:content-['Waiting…_']"
    >
      <Toolbar
        scope={scope}
        controls={controls}
        select={select}
        text={search.text}
        search={changeText}
        create={actions.create}
        count={count}
      />
      {actions.feedback}
      {results[0]!.state === "invalid" ? (
        <p role="status">Enter 2 to 100 characters to search.</p>
      ) : controls.view === "list" ? (
        <Results actions={actions} current={current} result={results[0]!} />
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
          {results.map((result, index) => {
            const status = statuses[index]!;
            return (
              <section
                key={status}
                {...actions.column(status)}
                aria-labelledby={status}
                className="grid min-w-0 grid-cols-1 gap-3 rounded-xl bg-muted/50 p-3 data-target:ring-2 data-target:ring-ring"
              >
                <h2 id={status} className="flex items-center gap-2 text-sm font-semibold">
                  <Status value={status} />
                  {visible(result) && (
                    <span className="rounded-full bg-card px-2 py-0.5 text-xs tabular-nums">
                      {result.page.total}
                    </span>
                  )}
                </h2>
                <Results
                  actions={actions}
                  current={current}
                  result={result}
                  emptyTab={index === 0 && count === 0}
                />
              </section>
            );
          })}
        </div>
      )}
    </main>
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
    history.pushState(
      null,
      "",
      nextAddress(controls, next, scope, new URLSearchParams(location.search)),
    );
    setControls({ ...next, unavailableAssignee: false });
  }

  return (
    <Directory
      {...props}
      controls={controls}
      search={search}
      select={select}
      changeText={(text) => setSearch({ text })}
    />
  );
}
