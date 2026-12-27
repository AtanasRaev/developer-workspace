import type { GitHubRepositoryState, GitHubCiStatus } from "@devws/contracts";
import { useSearchParams } from "next/navigation";
import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Search } from "@/components/ui/search";
import { Select } from "@/components/ui/select";
import { Tabs } from "@/components/ui/surfaces";
import { invalidatesConnection, message, request } from "./request";
import {
  type List,
  type View,
  type Row,
  readView,
  commitBranch,
  query,
  checkList,
  sha,
  shas,
  views,
  title,
  byTitle,
  updated,
} from "./model";
import { useChanges } from "./changes";
import { visible } from "./display";
import { Fields, columns, Glyph } from "./fields";
import styles from "./rows.module.css";

const Dialogs = lazy(() => import("./dialogs"));
type Data = { key: string; list?: List; ci?: GitHubCiStatus; error?: string };
type Props = { state: GitHubRepositoryState; api: string; owner: boolean; userId: string };
function go(to: Parameters<typeof query>[0]) {
  history.pushState(null, "", "?" + query(to));
}

type Recovery = {
  failedList?: { path: string; error: string };
  recheck: (failure?: Recovery["failedList"]) => void;
};
function useList(
  path: string,
  view: View,
  state: GitHubRepositoryState,
  { failedList, recheck }: Recovery,
) {
  const { revision, canVerify: pilot } = state;
  const invalidate = useEffectEvent(recheck);
  const [attempt, retry] = useState(0);
  const key = path + "#" + attempt;
  // Do not replay a failed request when the connection still has the same revision.
  const [result, set] = useState<Data>({
    key,
    error: failedList?.path === path ? failedList.error : undefined,
  });
  const blocked = !!result.error && result.key === key;
  if (result.key !== key) set({ key });
  useEffect(() => {
    if (blocked) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const list = checkList((await request<List>(path, { signal })).data, view);
        if (signal.aborted) return;
        set({ key, list });
        const ids = pilot ? [] : shas(list.items);
        if (!ids.length) return;
        const params = new URLSearchParams({ revision: String(revision), sha: ids.join(",") });
        const ci = await request<GitHubCiStatus>(
          path.slice(0, path.lastIndexOf("/")) + "/ci-status?" + params,
          { signal },
        )
          .then((r) => r.data)
          .catch(() => ({ status: "unavailable" as const, items: [] }));
        if (!signal.aborted) set({ key, list, ci });
      } catch (e) {
        if (signal.aborted) return;
        const error = message(e, views[view] + " are temporarily unavailable. Try again later.");
        if (invalidatesConnection(e)) invalidate({ path, error });
        else set({ key, error });
      }
    }
    queueMicrotask(() => {
      if (!signal.aborted) void load();
    });
    return () => controller.abort();
  }, [path, key, view, revision, pilot, blocked]);
  return { ...result, reload: () => retry((n) => n + 1) };
}

export default function Browser({
  state,
  failedList,
  recheck,
  setChanging,
  ...props
}: Props & Recovery & { setChanging: (active: boolean) => void }) {
  const loadButton = useRef<HTMLButtonElement>(null);
  const current = readView(new URLSearchParams(useSearchParams()));
  const { view, page, branch, state: filter } = current;
  const path = props.api + "/github-repository/" + view + "?" + query(current, state.revision);
  const { list, error, ci, reload } = useList(path, view, state, { failedList, recheck });
  const changes = useChanges(() => {
    if (
      loadButton.current?.closest("section")?.contains(document.activeElement) &&
      document.activeElement?.closest("li,[data-retry]")
    )
      loadButton.current.focus();
    reload();
  }, recheck);
  const busy = !!changes.pending || !!changes.outcome?.retry;
  useLayoutEffect(() => {
    if (!busy) return;
    setChanging(true);
    return () => setChanging(false);
  }, [busy, setChanging]);
  const [dialog, open] = useState<{
    row: Row;
    link: boolean;
    trigger: HTMLElement;
    path: string;
  }>();
  if (dialog && dialog.path !== path) open(undefined);
  function status(row: Row) {
    const id = sha(row);
    return !id || state.canVerify
      ? null
      : !ci
        ? undefined
        : ci.status === "available"
          ? (ci.items.find((i) => i.sha === id)?.ci ?? null)
          : null;
  }
  const pending = !list && !error;
  const name = views[view];
  const limit = list?.limitReached;
  const next = !!list?.hasNext && !limit && page < 50;
  const permission = state.capabilities?.[view === "pull-requests" ? "pullRequests" : view];
  const empty = page === 1 && !next && !list?.filteredPullRequests;
  const summary = pending
    ? "Loading " + name.toLowerCase() + "…"
    : error
      ? ""
      : list?.items.length
        ? name + " page " + page
        : (empty ? "" : name + " page " + page + ". ") +
          "No " +
          (view === "pull-requests" && filter !== "all" ? filter + " " : "") +
          name.toLowerCase() +
          (empty
            ? view === "commits" && !branch
              ? " on the default branch."
              : "."
            : " on this page.");
  return (
    <div className="min-w-0 rounded-xl border bg-card text-sm">
      <div className="px-4">
        <Tabs label="GitHub views">
          {(Object.keys(views) as View[]).map((v) => (
            <a
              key={v}
              className="flex items-center gap-2 text-sm"
              href={"?" + query({ view: v })}
              aria-current={view === v ? "page" : undefined}
              onClick={(e) => {
                if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                go({ view: v });
              }}
            >
              <Glyph view={v} />
              {views[v]}
            </a>
          ))}
        </Tabs>
      </div>
      <section aria-label={name} className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 px-4 pt-4">
          {view === "pull-requests" && (
            <Select
              aria-label="Pull request state"
              value={filter}
              onChange={(e) => go({ view, state: e.target.value })}
            >
              <option value="open">Open</option>
              <option value="closed">Closed</option>
              <option value="all">All</option>
            </Select>
          )}
          {view === "commits" && <BranchFilter key={branch} branch={branch} />}
          <Button
            variant="outline"
            ref={loadButton}
            aria-disabled={pending}
            onClick={() => {
              if (!pending) {
                if (!error && page !== 1) go({ ...current, page: 1 });
                else reload();
              }
            }}
          >
            {error
              ? "Retry loading " + name.toLowerCase()
              : view === "commits"
                ? page === 1
                  ? "Reload"
                  : "Back to first page"
                : "Load " + name.toLowerCase()}
          </Button>
          <span className="text-xs text-muted-foreground">
            {view === "branches" && "Compared with the default branch. "}Live view. Items can move
            between pages.
          </span>
        </div>
        {permission && permission !== "available" && (
          <p className="px-4 pt-2 text-warning">
            {permission === "unknown"
              ? "The saved permission is unknown."
              : "The last check did not find the required permission."}{" "}
            GitHub checks access when you load the list.
          </p>
        )}
        <p role="status" className={list?.items.length ? "sr-only" : "p-4"}>
          {summary}
        </p>
        {error && (
          <p role="alert" className="p-4 text-destructive">
            {error}
          </p>
        )}
        {!dialog && changes.pending && (
          <p role="status">{changes.pending.method === "POST" ? "Saving link…" : "Removing…"}</p>
        )}
        {!dialog && changes.outcome && (
          <div className="p-4">
            <p role={changes.outcome.error ? "alert" : "status"}>{changes.outcome.text}</p>
            {changes.outcome.retry && (
              <>
                <p className="wrap-anywhere">{changes.outcome.retry.description}</p>
                <Button
                  data-retry
                  onClick={() => {
                    loadButton.current?.focus();
                    void changes.send(changes.outcome!.retry!);
                  }}
                >
                  {changes.outcome.retry.retryLabel}
                </Button>
              </>
            )}
          </div>
        )}
        {list && (
          <Results
            key={path}
            list={list}
            status={status}
            view={view}
            repository={state.name}
            open={(row, link, trigger) => {
              if (busy) return;
              changes.clear();
              open({ row, link, trigger, path });
            }}
            busy={busy}
          />
        )}
        {dialog && (
          <Suspense fallback={<p role="status">Opening…</p>}>
            <Dialogs
              {...props}
              row={dialog.row}
              link={dialog.link}
              changes={changes}
              revision={state.revision}
              repository={state.name}
              view={view}
              ci={status(dialog.row)}
              close={() => {
                open(undefined);
                if (!changes.outcome?.retry) changes.clear();
                (dialog.trigger.isConnected ? dialog.trigger : loadButton.current)?.focus();
              }}
              commits={(branch) => go({ view: "commits", branch })}
            />
          </Suspense>
        )}
        <nav
          aria-label={name + " pages"}
          className="flex flex-wrap items-center justify-end gap-3 border-t p-3"
        >
          {limit && <span className="mr-auto">GitHub page limit reached.</span>}
          <Button
            variant="outline"
            aria-disabled={pending || page === 1}
            className="aria-disabled:opacity-50"
            onClick={() => !pending && page > 1 && go({ ...current, page: page - 1 })}
          >
            Previous
          </Button>
          <span>Page {page}</span>
          <Button
            variant="outline"
            aria-disabled={!next}
            className="aria-disabled:opacity-50"
            onClick={() => next && go({ ...current, page: page + 1 })}
          >
            Next
          </Button>
        </nav>
      </section>
    </div>
  );
}
function BranchFilter({ branch }: { branch: string }) {
  const [value, set] = useState(branch);
  return (
    <form
      className="flex min-w-0 flex-wrap gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        go({ view: "commits", branch: commitBranch(value) });
        set(commitBranch(value));
      }}
    >
      <Input
        className="w-52 max-w-full"
        value={value}
        aria-label="Commit branch"
        placeholder="Default branch"
        onChange={(e) => set(e.target.value)}
      />
      {visible(value) !== value && <bdi className="wrap-anywhere">{visible(value)}</bdi>}
      <Button type="submit" variant="outline">
        Show commits
      </Button>
      {branch && (
        <Button variant="outline" onClick={() => go({ view: "commits" })}>
          Default branch
        </Button>
      )}
    </form>
  );
}

function Results({
  list,
  status,
  view,
  repository,
  open,
  busy,
}: {
  view: View;
  list: List;
  status: (row: Row) => import("./model").CI | undefined;
  repository: string | null;
  open: (row: Row, link: boolean, trigger: HTMLElement) => void;
  busy: boolean;
}) {
  const [search, find] = useState("");
  const [sort, order] = useState("");
  const [filter, select] = useState("");
  const rows = list.items.filter((row) => {
    const linked = !!(row.linkedWork.tasks.length || row.linkedWork.sessions.length);
    const text = [
      title(row),
      sha(row),
      "author" in row ? row.author?.login : row.lastCommit?.author?.login,
      "draft" in row
        ? [row.headBranch, row.baseBranch, ...row.reviewers.map((a) => a.login)].join(" ")
        : "",
      "labels" in row ? row.labels.map((l) => l.name).join(" ") : "",
      "assignees" in row ? row.assignees.map((a) => a.login).join(" ") : "",
    ].join(" ");
    return (
      (!filter || linked === (filter === "linked")) &&
      text.toLowerCase().includes(search.trim().toLowerCase())
    );
  });
  if (sort === "title") rows.sort(byTitle);
  if (sort === "recent") rows.sort((a, b) => (updated(b) ?? "").localeCompare(updated(a) ?? ""));
  if (!list.items.length) return null;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 p-4 pb-2">
        <Search
          label="Search this page"
          placeholder={"Search " + views[view].toLowerCase()}
          value={search}
          onChange={(e) => find(e.target.value)}
        />
        <Select
          aria-label="DevAxis work filter"
          value={filter}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">All work</option>
          <option value="linked">Linked</option>
          <option value="unlinked">Unlinked</option>
        </Select>
        <Select aria-label="Sort this page" value={sort} onChange={(e) => order(e.target.value)}>
          <option value="">GitHub order</option>
          <option value="recent">Most recent</option>
          <option value="title">A to Z</option>
        </Select>
        <p className="basis-full text-xs text-muted-foreground">
          Search, work filter and sort apply only to this page.
        </p>
      </div>
      {!rows.length ? (
        <p className="p-4">
          No matches on this page.{" "}
          <Button
            variant="outline"
            onClick={() => {
              select("");
              order("");
              find("");
            }}
          >
            Clear search and filters
          </Button>
        </p>
      ) : (
        <div className={styles.results}>
          <div className={styles.row} data-view={view} aria-hidden="true">
            {columns[view].map((label) => (
              <strong key={label}>{label}</strong>
            ))}
          </div>
          <ul aria-label={views[view]}>
            {rows.map((row) => (
              <li
                key={"number" in row ? row.number : "name" in row ? row.name : row.sha}
                className={styles.row}
                data-view={view}
              >
                <Fields
                  row={row}
                  repository={repository}
                  busy={busy}
                  view={view}
                  ci={status(row)}
                  open={(link, trigger) => open(row, link, trigger)}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
