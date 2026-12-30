"use client";
import { useContext, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Avatar, EmptyState } from "@/components/ui/surfaces";
import { directoryReader, isId } from "./directory-read";
import { agentNames, agentPath } from "./herdr-agent-labels";
import { formatHerdrTimestamp, shortHerdrId } from "./herdr-format";
import { type Name, type Change, requestFor, suggestions } from "./herdr-name-data";
import { roles, nameRefusal } from "./herdr-name-labels";
import { AgentTabs, readSummary, type Summary } from "./herdr-navigation";
import { useHerdrVisibility } from "./use-herdr-visibility";
import { useHydrated } from "./use-hydrated";
import { useLeaveWarning } from "./work-history/use-leave-warning";
import { AccessDenied, useWorkspaceDenial } from "./workspace-access";

type Snapshot = {
  names: Name[];
  offers: ReturnType<typeof suggestions>;
  unread: Summary["unread"];
  checked: string;
};
type Props = { initial: Snapshot; workspaceId: string; userId: string };
type Draft = { entry?: Name; name: string; role: Name["role"] };
type Question = { entry: Name; action: "archive" | "delete" };

function confirmed(change: Change, data: Name & { items?: unknown[] }) {
  if (change.action === "confirm") {
    const { items } = data;
    return (
      Array.isArray(items) &&
      items.length === change.items.length &&
      change.items.every((item, i) => {
        const row = items[i] as typeof item;
        return (
          row.deviceId === item.deviceId &&
          row.agentSessionId === item.agentSessionId &&
          row.firstStreamId === item.firstStreamId &&
          row.profileId === item.profileId &&
          row.assignmentRevision === item.assignmentRevision + 1
        );
      })
    );
  }
  if (change.action !== "create" && change.entry.id !== data.id) return false;
  if (change.action === "delete") return true;
  if (
    !isId(data.id) ||
    data.revision !== (change.action === "create" ? 1 : change.entry.revision + 1)
  )
    return false;
  if (change.action === "create" || change.action === "edit")
    return data.name === change.name.normalize("NFC").trim() && data.role === change.role;
  return change.action === "archive" ? !!data.archivedAt : data.archivedAt === null;
}

function returnFocus(node: HTMLElement | null) {
  if (node)
    return () => {
      if (node.contains(document.activeElement)) focusNames();
    };
}
function focusNames() {
  document.getElementById("names")?.focus();
}

// A refresh can move another action under the pointer. A press can span the whole delay.
const pointerDelayMs = 500;

const roleOptions = Object.entries(roles).map(([code, text]) => (
  <option key={code} value={code}>
    {text}
  </option>
));
const control = "flex flex-wrap items-center gap-2";
const panel = "grid min-w-0 gap-3 rounded-xl border bg-card p-4";
const heading = "text-lg font-semibold";
const rowStyle = "flex min-w-0 flex-wrap items-center gap-3 border-t py-3 last:pb-0";

export function AgentNames({ initial, workspaceId, userId }: Props) {
  const [page, setPage] = useState(initial);
  const { offers, names, checked, unread } = page;
  const [selected, select] = useState<string[]>([]);
  const [search, searchFor] = useState("");
  const [role, filterRole] = useState("");
  const [archived, showArchived] = useState(false);
  const [draft, edit] = useState<Draft>();
  const [discard, setDiscard] = useState(false);
  const [question, ask] = useState<Question>();
  const [message, tell] = useState("");
  const [target, setTarget] = useState<{
    id: string;
    name: string;
    next?: string;
    previous?: string;
  }>();
  const pendingFocus = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = useRef(false);
  const queued = useRef(false);
  const deny = useContext(AccessDenied);
  const denied = useWorkspaceDenial();
  const ready = useHydrated();
  const blocked = !ready || busy || failed;
  const dirty =
    !!draft &&
    (draft.name !== (draft.entry?.name ?? "") ||
      draft.role !== (draft.entry?.role ?? "UNSPECIFIED"));
  useLeaveWarning(dirty);
  useHerdrVisibility(userId, "", false, () => {});
  const api = "/api/v1/workspaces/" + workspaceId + "/";
  const path = api + "herdr-profiles";
  const chosen = offers.filter((row) => selected.includes(row.key));
  const results = names.filter(
    (p) =>
      !!p.archivedAt === archived &&
      (!role || role === p.role) &&
      p.name
        .normalize("NFKC")
        .toLowerCase()
        .includes(search.trim().normalize("NFKC").toLowerCase()),
  );
  const stale =
    draft?.entry &&
    !names.some((p) => p.id === draft.entry?.id && p.revision === draft.entry.revision);

  const list = JSON.stringify([
    offers.map((o) => o.key),
    results.map((p) => [p.id, p.revision, p.liveSession]),
  ]);
  const previousList = useRef(list);
  const allowPointerAt = useRef(0);
  const pressedAt = useRef(0);
  useLayoutEffect(() => {
    if (previousList.current === list) return;
    previousList.current = list;
    allowPointerAt.current = performance.now() + pointerDelayMs;
  }, [list]);

  const pointerGuard = {
    onPointerDownCapture() {
      pressedAt.current = performance.now();
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (
        event.detail &&
        pressedAt.current < allowPointerAt.current &&
        (event.target as Element).closest("button")
      )
        event.stopPropagation();
    },
  };

  const resultRow =
    target &&
    (results.find((p) => p.id === target.id) ??
      results.find((p) => p.id === target.next) ??
      results.find((p) => p.id === target.previous) ??
      results[0]);
  const rowResult = target && (
    <p id="name-result" role="status" className="basis-full scroll-my-2 empty:hidden">
      {!busy && message && (
        <>
          <bdi>{target.name}</bdi>: {message}
        </>
      )}
    </p>
  );
  useLayoutEffect(() => {
    if (busy || !pendingFocus.current) return;
    pendingFocus.current = false;
    const heading = document.getElementById(resultRow ? "name-" + resultRow.id : "names");
    if (!heading?.closest("[data-name-row]")?.contains(document.activeElement)) heading?.focus();
    document.getElementById("name-result")?.scrollIntoView({ block: "nearest" });
  }, [busy, resultRow, message]);

  async function save(change: Change) {
    const { method, suffix, body } = requestFor(change);
    const signal = AbortSignal.timeout(30000);
    const response = await fetch(path + suffix, {
      method,
      signal,
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (await denied(response.clone(), signal)) return;
    const { data, error } = await response.json();
    if (error && [400, 404, 409, 429].includes(response.status)) {
      const reason =
        response.status === 400 && change.action === "confirm"
          ? "Check the latest suggestions and select the runs again."
          : response.status === 429
            ? "Wait a minute and try again."
            : nameRefusal(error.details?.[0]?.code ?? error.code, response.status);
      tell(
        "Nothing was saved. " +
          reason +
          (change.action === "confirm"
            ? " Only unchanged suggestions stay selected after a refresh."
            : ""),
      );
      return;
    }
    if (
      response.status !== (change.action === "create" ? 201 : 200) ||
      error ||
      !data ||
      !confirmed(change, data)
    )
      throw new Error();
    if (change.action === "edit") setTarget((t) => t && { ...t, name: data.name });
    if (change.action === "edit" || change.action === "create") close();
    if (change.action === "confirm") select([]);
    tell(
      change.action === "confirm"
        ? "Selected names assigned."
        : change.action === "delete"
          ? "Name deleted."
          : "Name saved.",
    );
  }

  async function readPage() {
    const read = directoryReader(AbortSignal.timeout(30000), deny);
    async function list(url: string) {
      const response = await read(url, { redirect: "error" });
      const { data, error } = await response.json();
      if (response.status !== 200 || error || !Array.isArray(data)) throw new Error();
      return data;
    }
    const [names, devices, summary] = await Promise.all([
      list(path + "?archived=all"),
      list(api + "herdr-devices"),
      readSummary(read, workspaceId),
    ]);
    const offers = suggestions(devices);
    select((keys) => keys.filter((key) => offers.some((row) => row.key === key)));
    setPage({ names, offers, unread: summary.unread, checked: new Date().toISOString() });
  }

  async function refresh(change?: Change) {
    if (running.current) {
      if (!change) queued.current = true;
      return;
    }
    if (change && blocked) return;
    running.current = true;
    setBusy(true);
    ask(undefined);
    if (change) {
      tell("");
      if (change.action === "create" || change.action === "confirm") {
        setTarget(undefined);
      } else {
        const { id, name } = change.entry;
        const index = results.findIndex((p) => p.id === id);
        setTarget({ id, name, next: results[index + 1]?.id, previous: results[index - 1]?.id });
        pendingFocus.current = true;
      }
      try {
        await save(change);
      } catch {
        tell("The server did not confirm the change. Check the list before you try again.");
      }
    }
    do {
      queued.current = false;
      try {
        await readPage();
        setFailed(false);
      } catch {
        setFailed(true);
      }
    } while (queued.current);
    running.current = false;
    setBusy(false);
  }

  function runLink({ deviceId, agentSessionId }: NonNullable<Name["liveSession"]>) {
    return (
      <a
        className="font-medium text-accent-foreground underline"
        href={agentPath(workspaceId, deviceId, agentSessionId) + "?durable=true"}
      >
        {shortHerdrId(agentSessionId)}
      </a>
    );
  }

  function open(entry?: Name) {
    if (blocked || draft) return;
    ask(undefined);
    tell("");
    edit({ entry, name: entry?.name ?? "", role: entry?.role ?? "UNSPECIFIED" });
  }

  function close() {
    edit(undefined);
    setDiscard(false);
    focusNames();
  }

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 gap-5 text-sm wrap-anywhere [&_button[aria-disabled=true]]:bg-muted [&_button[aria-disabled=true]]:text-muted-foreground"
    >
      <header>
        <h1 className="text-title font-semibold tracking-tight">AI agents</h1>
        <AgentTabs workspaceId={workspaceId} unread={unread} names />
      </header>
      <div className={control + " justify-between"}>
        <p className="text-muted-foreground">
          Checked at <time dateTime={checked}>{formatHerdrTimestamp(checked)}</time>
        </p>
        <Button variant="outline" aria-disabled={!ready} onClick={() => void refresh()}>
          Refresh
        </Button>
      </div>
      <div role="status" className="empty:hidden">
        {busy ? "Checking…" : !target && message}
      </div>
      {failed && (
        <p role="alert">The list may be out of date. Select Refresh before you make a change.</p>
      )}
      {!!offers.length && (
        <section className={panel} ref={returnFocus} {...pointerGuard}>
          <h2 className={heading} tabIndex={-1}>
            Same agent as before?
          </h2>
          <p>Select up to 10 runs. Open an agent to dismiss a suggestion.</p>
          {offers.map(
            ({ key, item, device, suggestion: { profile, agentType, previousAgentType } }) => {
              const checked = selected.includes(key);
              const reason = checked
                ? ""
                : chosen.some((s) => s.item.profileId === profile.id)
                  ? "Another selected run uses this name. A name can be in use only once."
                  : chosen.length >= 10
                    ? "Select at most 10 runs."
                    : "";
              return (
                <div key={key} className={rowStyle}>
                  <label className="flex min-w-0 flex-1 basis-52 items-center gap-3">
                    <input
                      autoComplete="off"
                      type="checkbox"
                      className="size-5 shrink-0 accent-primary"
                      checked={checked}
                      aria-disabled={blocked || !!reason}
                      onChange={() => {
                        if (!blocked && !reason)
                          select(checked ? selected.filter((k) => k !== key) : [...selected, key]);
                      }}
                    />
                    <span>
                      <bdi className="font-semibold">{profile.name}</bdi> · {roles[profile.role]}
                      <span className="block text-muted-foreground">
                        {device} ·{" "}
                        {previousAgentType !== agentType && (
                          <>Previously {agentNames[previousAgentType]}, now </>
                        )}
                        {agentNames[agentType]}
                        <span className="sr-only"> · {shortHerdrId(item.agentSessionId)}</span>
                      </span>
                      {reason && <span className="block">{reason}</span>}
                    </span>
                  </label>
                  {runLink(item)}
                </div>
              );
            },
          )}
          <Button
            className="justify-self-start"
            aria-disabled={blocked || !chosen.length}
            onClick={() => {
              if (chosen.length)
                void refresh({ action: "confirm", items: chosen.map((s) => s.item) });
            }}
          >
            Confirm selected ({chosen.length})
          </Button>
        </section>
      )}
      <section className={panel}>
        {!resultRow && rowResult}
        <div className={control + " justify-between"}>
          <h2 id="names" tabIndex={-1} className={heading}>
            Names
          </h2>
          <Button aria-disabled={blocked || !!draft} onClick={() => open()}>
            New name
          </Button>
        </div>
        <p className="text-muted-foreground">A role is a label. It gives no access rights.</p>
        {draft && (
          <div className="grid gap-3 rounded-lg border p-3">
            <h3 className="font-semibold">
              {draft.entry ? "Edit " + draft.entry.name : "New name"}
            </h3>
            <p>
              {draft.entry
                ? "The new name appears everywhere, including earlier alerts and history."
                : "The new name will not be assigned to an agent."}
            </p>
            <label>
              Name
              <Input
                autoComplete="off"
                ref={focusInput}
                readOnly={busy}
                value={draft.name}
                onChange={(e) => {
                  setDiscard(false);
                  edit({ ...draft, name: e.target.value });
                }}
              />
            </label>
            <label className="grid gap-1">
              Role
              <Select
                autoComplete="off"
                value={draft.role}
                onChange={(e) => {
                  if (busy) return;
                  setDiscard(false);
                  edit({ ...draft, role: e.target.value as Name["role"] });
                }}
              >
                {roleOptions}
              </Select>
            </label>
            {stale && (
              <p role="alert">
                This entry changed. Copy your text, cancel this edit and check the list.
              </p>
            )}
            {discard ? (
              <div className={control}>
                Discard your changes?
                <Button
                  variant="outline"
                  ref={focusInput}
                  onClick={() => {
                    setDiscard(false);
                    focusNames();
                  }}
                >
                  Keep editing
                </Button>
                <Button onClick={close}>Discard changes</Button>
              </div>
            ) : (
              <div className={control}>
                <Button
                  aria-disabled={blocked || !dirty || !!stale || !draft.name.trim()}
                  onClick={() => {
                    if (!stale && dirty && draft.name.trim())
                      void refresh(
                        draft.entry
                          ? { ...draft, entry: draft.entry, action: "edit" }
                          : { ...draft, action: "create" },
                      );
                  }}
                >
                  Save name
                </Button>
                <Button
                  variant="outline"
                  aria-disabled={busy}
                  onClick={() => {
                    if (busy) return;
                    if (dirty) setDiscard(true);
                    else close();
                  }}
                >
                  Cancel
                </Button>
              </div>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-0 flex-1 basis-48">
            Search names
            <Input
              type="search"
              autoComplete="off"
              value={search}
              onChange={(e) => {
                ask(undefined);
                searchFor(e.target.value);
              }}
            />
          </label>
          <label className="grid">
            Filter by role
            <Select
              autoComplete="off"
              value={role}
              onChange={(e) => {
                ask(undefined);
                filterRole(e.target.value);
              }}
            >
              <option value="">All roles</option>
              {roleOptions}
            </Select>
          </label>
          <div className="flex gap-1 rounded-lg border p-1">
            {["Active", "Archived"].map((label, i) => (
              <button
                type="button"
                className="min-h-8 rounded-md px-3 font-medium aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                key={label}
                aria-pressed={archived === !!i}
                onClick={() => {
                  ask(undefined);
                  showArchived(!!i);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {!names.length ? (
          <EmptyState>No names yet. Select New name to add one.</EmptyState>
        ) : (
          !results.length && <EmptyState>No names match these filters.</EmptyState>
        )}
        {results.map((entry) => {
          const { id, name, role, archivedAt, liveSession } = entry;
          const action = question?.entry === entry && question.action;
          const locked = blocked || !!draft;
          function prompt(action: Question["action"]) {
            if (!locked) {
              tell("");
              ask({ entry, action });
            }
          }
          return (
            <div data-name-row {...pointerGuard} className={rowStyle} key={id}>
              <Avatar name={name} />
              <div className="min-w-0 flex-1 basis-40">
                <h3 id={"name-" + id} tabIndex={-1} className="font-semibold">
                  <bdi>{name}</bdi>
                </h3>
                <p className="text-muted-foreground">{roles[role]}</p>
              </div>
              <div className="flex-1 basis-40">
                {liveSession ? <>In use · {runLink(liveSession)}</> : "Not in use"}
                {archivedAt && (
                  <p>
                    Archived since{" "}
                    <time dateTime={archivedAt}>{formatHerdrTimestamp(archivedAt)}</time>
                  </p>
                )}
              </div>
              <a
                className="underline underline-offset-4"
                href={`/app/workspaces/${workspaceId}/herdr-monitoring/history?period=month&profileId=${id}`}
              >
                History<span className="sr-only"> for {name}</span>
              </a>
              {action ? (
                <div className="grid basis-full gap-3 rounded-lg bg-muted p-3">
                  <p ref={focusInput} tabIndex={-1}>
                    {action === "delete" ? (
                      <>Delete {name}? This cannot be undone.</>
                    ) : (
                      <>
                        Archive {name}? Any agent using this name loses it from now on. Earlier
                        history keeps the name.
                      </>
                    )}
                  </p>
                  <div className={control}>
                    <Button
                      variant="outline"
                      onClick={() => {
                        flushSync(() => ask(undefined));
                        document.getElementById(action + "-" + id)?.focus();
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      aria-label={(action === "archive" ? "Archive name " : "Delete name ") + name}
                      onClick={() => {
                        document.getElementById("name-" + id)?.focus();
                        void refresh({ action, entry });
                      }}
                    >
                      {action === "archive" ? "Archive name" : "Delete name"}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className={control}>
                  <Button
                    aria-label={"Edit " + name}
                    variant="outline"
                    aria-disabled={locked}
                    onClick={() => open(entry)}
                  >
                    Edit
                  </Button>
                  {archivedAt ? (
                    <Button
                      aria-label={"Restore " + name}
                      variant="outline"
                      aria-disabled={locked}
                      onClick={() => {
                        if (!locked) void refresh({ action: "restore", entry });
                      }}
                    >
                      Restore
                    </Button>
                  ) : (
                    <Button
                      id={"archive-" + id}
                      aria-label={"Archive " + name}
                      variant="outline"
                      aria-disabled={locked}
                      onClick={() => prompt("archive")}
                    >
                      Archive
                    </Button>
                  )}
                  {!liveSession && (
                    <Button
                      id={"delete-" + id}
                      aria-label={"Delete " + name}
                      variant="outline"
                      aria-disabled={locked}
                      ref={returnFocus}
                      onClick={() => prompt("delete")}
                    >
                      Delete
                    </Button>
                  )}
                </div>
              )}
              {resultRow === entry && rowResult}
            </div>
          );
        })}
      </section>
    </main>
  );
}
function focusInput(node: HTMLElement | null) {
  node?.focus();
}
