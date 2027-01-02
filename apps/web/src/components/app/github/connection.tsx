"use client";
import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import type {
  GitHubRepositoryState as State,
  GitHubFlow,
  GitHubFlowWrite,
  GitHubRepositoryWrite,
  GitHubRepositoryResult,
  GITHUB_TEAM_SHARING,
} from "@devws/contracts";
import { githubRepositoryUrl } from "@devws/contracts/github-repository-values";
import { useRouter } from "next/navigation";
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffectEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AccessDenied } from "../workspace-access";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { EmptyState } from "@/components/ui/surfaces";
import { invalidatesConnection, Failure, message, request } from "./request";
import { visible } from "./display";
import { status, loss, reason } from "./status";

import { useRepositoryChange } from "@/lib/api/connection-status";
import type { Draft } from "./browser";
import type { Selection } from "./dialogs";
const Dialogs = lazy(() => import("./dialogs"));
const Browser = lazy(() => import("./browser"));

type Sharing = typeof GITHUB_TEAM_SHARING;
type Props = {
  projectId: string;
  api: string;
  archived: boolean;
  owner: boolean;
  userId: string;
  sharing?: Sharing;
  callback?: string;
};
type Choice = Extract<GitHubFlow, { status: "choose" }>;

function Choose({
  flow,
  sharing,
  save,
}: {
  flow: Choice;
  sharing?: Sharing;
  save: (input: GitHubFlowWrite) => void;
}) {
  const [id, select] = useState(flow.candidates[0]?.repositoryId);
  const [confirmed, confirm] = useState(false);
  const chosen = flow.candidates.find((c) => c.repositoryId === id);
  return (
    <div className="grid min-w-0 gap-3">
      <h2 className="text-lg font-semibold">Choose a repository</h2>
      <p>
        GitHub account <bdi>{visible(flow.githubLogin)}</bdi> · ID {flow.githubUserId}
      </p>
      <Select
        aria-label="Repository"
        value={id}
        onChange={(event) => {
          select(Number(event.target.value));
          confirm(false);
        }}
      >
        {flow.candidates.map((c) => (
          <option key={c.repositoryId} value={c.repositoryId}>
            {c.name} · {c.visibility} · {c.role}
          </option>
        ))}
      </Select>
      {chosen && (
        <>
          <strong>
            <bdi>{chosen.name}</bdi>
          </strong>
          {sharing && (
            <label className="flex items-start gap-3 rounded-lg border p-4">
              <input
                className="mt-1 shrink-0"
                type="checkbox"
                checked={confirmed}
                onChange={(event) => confirm(event.target.checked)}
              />
              {sharing.text}
            </label>
          )}
          <Button
            className="w-fit"
            disabled={!!sharing && !confirmed}
            onClick={() => {
              if (sharing && !confirmed) return;
              save({
                action: "choose",
                repositoryId: chosen.repositoryId,
                flowId: flow.flowId,
                ...(sharing ? { sharing: { confirmed: true, version: sharing.version } } : {}),
              });
            }}
          >
            Connect repository
          </Button>
        </>
      )}
    </div>
  );
}

function Discovery({
  flow,
  sharing,
  save,
}: {
  flow: GitHubFlow;
  sharing?: Sharing;
  save: (input: GitHubFlowWrite) => void;
}) {
  return (
    <div className="grid gap-3 rounded-xl border bg-card p-5">
      {flow.status === "pending" && (
        <p>Waiting for GitHub. Start again if authorization stopped.</p>
      )}
      {flow.status === "expired" && <p>The connection request expired. Start again.</p>}
      {flow.status === "failed" && <strong>Connection failed.</strong>}
      {"incomplete" in flow && flow.incomplete && <p>The repository list is incomplete.</p>}
      {"reason" in flow && flow.reason && <p>{reason[flow.reason]}</p>}
      {"omittedBelowWrite" in flow && flow.omittedBelowWrite && (
        <p>Some repositories need more access.</p>
      )}
      {flow.status === "install_required" && (
        <p>
          Install the GitHub App. Then return here and start again.{" "}
          {/^https:\/\/github\.com\/apps\/[a-z0-9-]+\/installations\/new$/.test(
            flow.installUrl,
          ) && (
            <a className="underline" href={flow.installUrl} rel="noreferrer">
              Install GitHub App
            </a>
          )}
        </p>
      )}
      {flow.status === "choose" && (
        <Choose key={flow.flowId} flow={flow} sharing={sharing} save={save} />
      )}
    </div>
  );
}

export function Connection({
  projectId,
  api,
  archived: initialArchive,
  owner,
  userId,
  sharing,
  callback,
}: Props) {
  const path = api + "/github-repository";
  const [state, setState] = useState<State>();
  const [flow, setFlow] = useState<GitHubFlow>();
  const [question, ask] = useState<{
    name: State["name"];
    revision: number;
    confirmation?: string;
    change?: boolean;
  }>();
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState("");
  const [disabled, setDisabled] = useState(false);
  const [dialog, open] = useState<Selection>();
  const [pending, setPending] = useState(true);
  const [generation, reload] = useState(0);
  const [returned, setReturned] = useState(callback);
  const section = useRef<HTMLElement>(null);
  const trigger = useRef<"preview" | "change" | "disconnect">("preview");
  const router = useRouter();
  const deny = useContext(AccessDenied);
  const [archiveReported, setArchiveReported] = useState(false);
  const archived = initialArchive || archiveReported;
  const action = useRef<AbortController | null>(null);
  const refreshNeeded = useRef<"dialog" | "page">(undefined);
  const focusAfterArchive = archiveReported && !dialog;
  useLayoutEffect(() => {
    if (focusAfterArchive) section.current?.focus();
  }, [focusAfterArchive]);
  const restrict = useCallback(
    (error: unknown) => {
      if (!(error instanceof Failure)) return false;
      if (error.denial) {
        // The document reload replaces the usual refresh on departure.
        action.current?.abort();
        action.current = null;
        refreshNeeded.current = undefined;
        if (!deny) throw new Error("Missing workspace frame");
        deny(error.denial);
        return true;
      }
      if (error.code === "github_archived" || error.code === "link_archived") {
        setArchiveReported(true);
        if (refreshNeeded.current !== "dialog") open(undefined);
      } else return false;
      ask(undefined);
      setFlow(undefined);
      setPending(false);
      router.refresh();
      return true;
    },
    [router, deny],
  );
  const accept = useRepositoryChange(projectId, () => {
    if (action.current) return false;
    router.refresh();
    refresh(undefined, true);
    return true;
  });
  const [failedList, fail] = useState<{ path: string; error: string }>();
  const dismiss = useEffectEvent((event: Event) => {
    if (refreshNeeded.current === "dialog") {
      refreshNeeded.current = "page";
      if (event.type === "popstate") dialog?.onHistory();
    }
    open(undefined);
  });
  const operation = useRef<GitHubFlowWrite["action"] | GitHubRepositoryWrite["action"]>(undefined);
  useLayoutEffect(() => {
    const pathname = location.pathname;
    function cancel() {
      if (action.current && operation.current !== "start" && operation.current !== "preview")
        refreshNeeded.current = "page";
      action.current?.abort();
      action.current = null;
    }
    function leave(event: MouseEvent) {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
        return;
      const link = event.target instanceof Element && event.target.closest("a");
      if (link && !link.target && action.current && operation.current === "start") {
        cancel();
        setPending(false);
      }
    }
    function navigate(event: PopStateEvent) {
      dismiss(event);
      if (action.current && location.pathname === pathname) {
        cancel();
        refresh();
      }
    }
    window.addEventListener("popstate", navigate);
    window.addEventListener("pagehide", dismiss);
    document.addEventListener("click", leave, true);
    window.addEventListener("pagehide", cancel);
    // The project header reloads a restored document. A second read here would race it.
    return () => {
      cancel();
      if (refreshNeeded.current) router.refresh();
      window.removeEventListener("popstate", navigate);
      window.removeEventListener("pagehide", dismiss);
      document.removeEventListener("click", leave, true);
      window.removeEventListener("pagehide", cancel);
    };
  }, [path, router]);
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.has("github")) {
      url.searchParams.delete("github");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const { data } = await request<State>(path, { signal });
        if (signal.aborted) return;
        accept(data);
        setState(data);
        if (owner && !archived && data.status === "disconnected") {
          const { data: result } = await request<GitHubFlow>(path + "/flow", { signal });
          if (!signal.aborted && (result.status !== "expired" || returned)) setFlow(result);
        }
      } catch (e) {
        if (signal.aborted || restrict(e)) return;
        if (e instanceof Failure && e.code === "github_binding_unavailable") setDisabled(true);
        else setError(message(e, "The connection is temporarily unavailable. Try again later."));
      } finally {
        if (!signal.aborted) setPending(false);
      }
    }
    queueMicrotask(() => {
      if (!signal.aborted) void load();
    });
    return () => controller.abort();
  }, [path, owner, archived, generation, returned, restrict, accept]);
  function refresh(failure?: { path: string; error: string }, fromBar = false) {
    fail(failure);
    if (!fromBar) {
      ask(undefined);
      setDraft(undefined);
    }
    setPending(true);
    setError("");
    setState(undefined);
    setFlow(undefined);
    setDisabled(false);
    setReturned(undefined);
    reload((n) => n + 1);
  }
  async function save(input: GitHubFlowWrite | GitHubRepositoryWrite) {
    if (!owner || action.current || pending || !!dialog) return;
    const controller = new AbortController();
    action.current = controller;
    operation.current = input.action;
    const origin = location.href;
    setPending(true);
    setError("");

    ask(undefined);
    try {
      const isFlow = input.action === "start" || input.action === "choose";
      const { data } = await request<GitHubRepositoryResult & { authorizeUrl?: string }>(
        path + (isFlow ? "/flow" : ""),
        { method: "POST", body: input, signal: controller.signal },
      );
      if (action.current !== controller) return;
      if (input.action === "start") {
        if (location.href !== origin) {
          setPending(false);
          return;
        }
        if (!data.authorizeUrl?.startsWith("https://github.com/login/oauth/authorize?"))
          throw new Error();
        changeDocument("assign", data.authorizeUrl);
        return;
      }
      if (input.action === "preview") {
        if (!data.preview?.name || !data.preview.confirmation) throw new Error();
        ask({ ...data.preview, revision: input.revision });
      } else {
        if (data.state) accept(data.state, true);
        router.refresh();
        refresh();
        return;
      }
    } catch (e) {
      if (action.current !== controller || restrict(e)) return;
      if (invalidatesConnection(e)) {
        router.refresh();
        refresh();
        return;
      }
      setError(
        message(
          e,
          e instanceof Failure && e.status === 503
            ? "GitHub verification is temporarily unavailable. Try again later."
            : "The server did not confirm the action. Reload the page to check the connection.",
        ),
      );
      if (input.action !== "preview") setFlow(undefined);
    } finally {
      if (action.current === controller) action.current = null;
    }
    setPending(false);
  }
  const disconnected = state?.status === "disconnected";
  const url = state?.status === "verified" ? githubRepositoryUrl(state.name, state.url) : null;
  function cancel() {
    ask(undefined);
    requestAnimationFrame(() => document.getElementById("gh-" + trigger.current)?.focus());
  }
  return (
    <>
      <section
        ref={section}
        tabIndex={-1}
        aria-label="GitHub App repository"
        aria-busy={pending}
        className="grid min-w-0 gap-3 text-sm wrap-anywhere"
      >
        {state && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid min-w-0 gap-1">
              <div className="flex flex-wrap items-center gap-3 text-base font-semibold">
                {url ? (
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    referrerPolicy="no-referrer"
                    className="hover:underline"
                  >
                    {state.name}
                  </a>
                ) : (
                  state.name
                )}
                <span
                  className={
                    url
                      ? "rounded-md bg-success/10 px-2 py-1 text-xs text-success"
                      : "text-muted-foreground"
                  }
                >
                  {status[state.status]}
                </span>
              </div>
              {state.verifiedAt && (
                <p className="text-xs text-muted-foreground">
                  Last verified{" "}
                  <time dateTime={state.verifiedAt}>
                    {new Date(state.verifiedAt).toUTCString()}
                  </time>
                </p>
              )}
            </div>
            {owner && !question && (
              <div className="flex flex-wrap gap-2">
                {disconnected && !archived && !pending && (
                  <>
                    {!disabled && (
                      <Button onClick={() => void save({ action: "start" })}>
                        {flow ? "Start again" : "Connect GitHub"}
                      </Button>
                    )}
                    {state.canVerify && (
                      <Button
                        variant="outline"
                        id="gh-preview"
                        onClick={() => {
                          trigger.current = "preview";
                          void save({ action: "preview", revision: state.revision });
                        }}
                      >
                        Review repository
                      </Button>
                    )}
                  </>
                )}
                {!disconnected && (
                  <>
                    {!archived && (state.canVerify || state.capabilities?.canCheck) && (
                      <Button
                        disabled={pending || !!dialog}
                        variant="outline"
                        onClick={() => void save({ action: "check", revision: state.revision })}
                      >
                        Check access
                      </Button>
                    )}
                    {!archived && (
                      <Button
                        variant="outline"
                        disabled={pending || !!dialog}
                        id="gh-change"
                        onClick={() => {
                          trigger.current = "change";
                          ask({ name: state.name, revision: state.revision, change: true });
                        }}
                      >
                        Change repository
                      </Button>
                    )}
                    <Button
                      disabled={pending || !!dialog}
                      variant="outline"
                      id="gh-disconnect"
                      onClick={() => {
                        trigger.current = "disconnect";
                        ask({ name: state.name, revision: state.revision });
                      }}
                    >
                      Disconnect
                    </Button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
        {owner && question && (
          <div className="grid gap-2 rounded-xl border bg-card p-4">
            <p>
              {question.confirmation ? (
                <>
                  Connect <bdi>{question.name}</bdi> to this project?
                </>
              ) : (
                <>
                  Disconnect <bdi>{question.name}</bdi>? Tasks, sessions and saved links stay in
                  this project. To withdraw access on GitHub, remove the installation there.{" "}
                  {question.change && "Then connect the new repository."}
                </>
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!!dialog || pending}
                autoFocus
                onClick={() =>
                  void save(
                    question.confirmation
                      ? {
                          action: "connect",
                          confirmation: question.confirmation,
                          revision: question.revision,
                        }
                      : { action: "disconnect", revision: question.revision },
                  )
                }
              >
                {question.confirmation ? "Connect repository" : "Confirm disconnect"}
              </Button>
              <Button variant="outline" onClick={cancel}>
                Cancel
              </Button>
            </div>
          </div>
        )}
        {pending && <p role="status">Loading GitHub connection…</p>}
        {error && (
          <div className="flex flex-wrap items-center gap-2">
            <p
              role="alert"
              tabIndex={-1}
              ref={(node) => {
                node?.focus();
              }}
            >
              {error}
            </p>
            <Button variant="outline" onClick={() => refresh()}>
              Reload connection
            </Button>
          </div>
        )}
        {returned === "failed" && !flow && !pending && (
          <p>GitHub could not complete this connection.</p>
        )}
        {archived && (
          <EmptyState>
            This project is archived. GitHub lists are unavailable. Saved links stay on tasks and
            completed sessions.
          </EmptyState>
        )}
        {disabled && <EmptyState>The GitHub App is not configured.</EmptyState>}
        {state?.status === "binding_changed" && (
          <EmptyState>
            The configured installation changed or is unavailable.
            {owner && " Disconnect before you connect again."}
          </EmptyState>
        )}
        {state?.status === "access_lost" && (
          <EmptyState>
            {state.lossReason
              ? loss[state.lossReason]
              : "GitHub did not confirm repository access."}
          </EmptyState>
        )}
        {disconnected && !archived && !disabled && !error && !flow && !pending && (
          <EmptyState>
            {owner
              ? "Connect a repository to see its pull requests, commits, branches and issues."
              : "The Team Owner can connect a repository to this project."}
          </EmptyState>
        )}
        {owner && flow && !pending && !question && (
          <Discovery flow={flow} sharing={sharing} save={save} />
        )}
        <noscript>Enable JavaScript to use GitHub.</noscript>
      </section>
      {state && url && !archived && !pending && !error && (
        <Suspense fallback={<p role="status">Loading GitHub items…</p>}>
          <Browser
            draft={draft}
            remember={setDraft}
            updateDialog={open}
            open={(selection) => {
              if (refreshNeeded.current) refreshNeeded.current = "page";
              open(selection);
            }}
            restrict={restrict}
            failedList={failedList}
            recheck={(failure) => {
              if (!failure) section.current?.focus();
              router.refresh();
              refresh(failure);
            }}
            key={state.revision}
            api={api}
            state={state}
            owner={owner}
            userId={userId}
          />
        </Suspense>
      )}
      {dialog && (
        <Suspense fallback={<p role="status">Opening…</p>}>
          <Dialogs
            {...dialog}
            archived={archived}
            onWrite={() => {
              refreshNeeded.current = "dialog";
            }}
            close={archived ? () => open(undefined) : dialog.close}
          />
        </Suspense>
      )}
    </>
  );
}
