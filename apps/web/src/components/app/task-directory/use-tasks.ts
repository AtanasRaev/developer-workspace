import { useContext, useLayoutEffect, useRef, useState } from "react";
import type { Pagination, WorkspaceListItem, SearchTasksInput } from "@devws/contracts";
import { workspaceDenied } from "../projects/workspace-denied";
import { AccessDenied } from "../workspace-access";
import {
  query,
  statuses,
  taskPage,
  type Controls,
  type Page,
  type Scope,
  type Task,
} from "./query";

type Membership = Pick<WorkspaceListItem, "id" | "type" | "role">;
export type Props = {
  initial: Controls;
  scope: Scope;
  first: (Page | null)[];
  memberships: Membership[];
};
type Column = {
  page: Page;
  state: "ready" | "changed" | "loading" | "more" | "error" | "invalid";
};
export type Result = Column & { more: () => void; retry: () => void };
const empty: Page = { items: [], total: 0, nextCursor: null };
const seen = new WeakSet<Props["first"]>();

async function checkMemberships(expected: Membership[], read: (url: string) => Promise<Response>) {
  const params = new URLSearchParams({ limit: "100" });
  const current = new Map<string, Membership>();
  for (;;) {
    const response = await read("/api/v1/workspaces?" + params);
    const { data, pagination }: { data: Membership[]; pagination: Pagination } =
      await response.json();
    for (const workspace of data) current.set(workspace.id, workspace);
    if (!pagination.nextCursor) break;
    params.set("cursor", pagination.nextCursor);
  }
  return (
    current.size === expected.length &&
    expected.every(({ id, type, role }) => {
      const workspace = current.get(id);
      return workspace?.type === type && workspace.role === role;
    })
  );
}

// All searches in this read share one membership check and one deadline.
function beginSearch(
  memberships: Membership[],
  signal: AbortSignal,
  deny: ((notice: string) => void) | null,
) {
  async function read(url: string, init?: RequestInit) {
    const response = await fetch(url, { ...init, cache: "no-store", signal });
    if (!response.ok) {
      if ((await workspaceDenied(response)) && !signal.aborted)
        deny?.(response.status === 401 ? "You are signed out. Sign in again." : "Checking access…");
      throw new Error("Task search failed");
    }
    return response;
  }
  const access = checkMemberships(memberships, read).then((matches) => {
    signal.throwIfAborted();
    if (!matches) {
      deny?.("Checking access…");
      throw new Error("Workspace memberships changed");
    }
  });
  return async (input: SearchTasksInput, previous?: Page) => {
    const [body] = await Promise.all([
      read("/api/v1/tasks/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      }).then((response) => response.json()),
      access,
    ]);
    return taskPage(body.data, input, previous);
  };
}

// A later response can still contain an older revision of a moved task.
function reconcile(columns: Column[], latest?: number) {
  const newest = new Map<string, Task>();
  const counts = columns.find(({ page }) => page.countsByStatus)?.page.countsByStatus;
  let conflict = columns.some(
    ({ page }) =>
      page.countsByStatus &&
      statuses.some((status) => page.countsByStatus![status] !== counts?.[status]),
  );
  columns.forEach(({ page }, index) => {
    for (const task of page.items) {
      const other = newest.get(task.id);
      if (other) conflict = true;
      if (
        !other ||
        task.revision > other.revision ||
        (task.revision === other.revision && index === latest)
      )
        newest.set(task.id, task);
    }
  });
  if (conflict)
    columns = columns.map(({ page, state }) => ({
      state,
      page: { ...page, items: page.items.filter((task) => newest.get(task.id) === task) },
    }));
  return { columns, conflict };
}

export function useTasks({
  controls,
  scope,
  first,
  memberships,
  search,
}: Props & { controls: Controls; search: { text: string } }) {
  const deny = useContext(AccessDenied);
  const [seed] = useState(() => ({
    controls,
    search,
    first,
    ...reconcile(first.map((page) => ({ page: page ?? empty, state: page ? "ready" : "error" }))),
    restored: seen.has(first),
  }));
  const [result, setResult] = useState({ columns: seed.columns, conflict: seed.conflict });
  const run = useRef<(index?: number) => void>(() => {});
  useLayoutEffect(() => {
    seen.add(first);
    const targets = controls.view === "board" ? statuses : [undefined];
    const length = [...search.text.trim()].length;
    const invalid = length === 1 || length > 100;
    const initial =
      seed.controls === controls &&
      seed.search === search &&
      seed.first === first &&
      !seed.restored;
    let columns: Column[] = initial
      ? seed.columns
      : targets.map(() => ({ page: empty, state: invalid ? "invalid" : "loading" }));
    let conflict = initial && seed.conflict;
    let controller = new AbortController();
    function replace(index: number, next: Column) {
      return columns.map((column, i) => (i === index ? next : column));
    }
    function publish() {
      setResult({ columns, conflict });
    }

    // One controller per set of results. Restarting cancels outstanding pages in every column.
    function start(more?: number, restart?: number, deadline = AbortSignal.timeout(30_000)) {
      if (more === undefined) {
        controller.abort();
        controller = new AbortController();
        conflict = false;
        columns = targets.map(() => ({ page: empty, state: "loading" }));
      } else {
        columns = replace(more, { page: columns[more]!.page, state: "more" });
      }
      publish();
      const lifetime = controller.signal;
      const signal = AbortSignal.any([lifetime, deadline]);
      const find = beginSearch(memberships, signal, deny);
      async function load(index: number) {
        const previous = more === undefined ? undefined : columns[index]!.page;
        const input = query(
          controls,
          scope.personal,
          targets[index],
          search.text,
          previous?.nextCursor ?? undefined,
        );
        try {
          const page = await find(input, previous);
          signal.throwIfAborted();
          if (previous) {
            const ids = new Set(page.items.map((task) => task.id));
            page.items = [...previous.items.filter((task) => !ids.has(task.id)), ...page.items];
            if (!page.nextCursor && page.items.length !== previous.total) {
              start(undefined, index, deadline);
              return;
            }
          }
          const next = reconcile(
            replace(index, { page, state: restart === index ? "changed" : "ready" }),
            index,
          );
          if (next.conflict && restart === undefined) {
            start(undefined, index, deadline);
            return;
          }
          columns = next.columns;
          conflict ||= next.conflict;
        } catch {
          if (lifetime.aborted) return;
          columns = replace(index, { page: empty, state: "error" });
        }
        publish();
      }
      if (more === undefined) targets.forEach((_, index) => void load(index));
      else void load(more);
    }
    run.current = start;
    function restore(event: PageTransitionEvent) {
      if (event.persisted && !invalid) start();
    }
    window.addEventListener("pageshow", restore);
    publish();
    const timer =
      invalid || (initial && !conflict)
        ? undefined
        : setTimeout(() => start(undefined, conflict ? 0 : undefined), search.text ? 250 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
      window.removeEventListener("pageshow", restore);
    };
  }, [controls, search, first, scope, memberships, deny, seed]);
  return {
    conflict: result.conflict,
    results: result.columns.map((column, index) => ({
      ...column,
      more: () => run.current(index),
      retry: () => run.current(),
    })),
  };
}
