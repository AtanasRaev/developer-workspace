"use client";
import type { ManualLinkItem } from "@devws/contracts";
import { RateHistory } from "./rate-history";
import { SavedHead } from "./saved-head";
import { useSettings } from "./use-settings";
import {
  ProjectName,
  ProjectRateAmount,
  SUPPORTED_PROJECT_CURRENCIES,
} from "@devws/contracts/project-values";

import { useMemo, useContext, useRef, useState, useEffect, type ReactNode } from "react";
import { Panel, Row } from "@/components/app/settings/panels";
import { ChangeDialog } from "@/components/app/projects/change-dialog";
import { hasSettingsBookmark, useProjectVisibility } from "../project-guard";
import {
  ProjectFields,
  useDraft,
  useProjectFields,
} from "@/components/app/projects/project-fields";
import { confirmed, type Saved, conflict, saveProject } from "./change";
import { SAVE_NO_SCRIPT } from "@/components/app/resource-mutation";
import { SavedNotice } from "@/components/app/finance-feedback";
import {
  UNKNOWN_RESULT,
  confirmDiscard,
  useLeaveWarning,
} from "@/components/app/work-history/use-leave-warning";
import { AccessDenied } from "@/components/app/workspace-access";
import { useHydrated } from "@/components/app/use-hydrated";
import { clientLabels, NO_CLIENT_LABEL } from "@/components/app/clients/client-labels";
import { ManualLinksSection } from "@/components/app/manual-links/manual-links-section";
import { TerminalTokens } from "@/components/app/projects/terminal-tokens";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Money = { amount: string; currency: string };
type Dialog = "edit" | "archive";
type Field = "client" | "rate" | "budget";
type Change = Dialog | Field;
type Part = Change | "link" | "token";
type Notice = { part: Part; text: string; error?: boolean };
const selectClass = "h-9 min-w-0 w-full rounded-lg border border-input bg-background px-2";
// Compare decimal strings exactly, including amounts beyond Number precision.
function decimal(amount: string) {
  const match = /^(\d+)\.(\d+)$/.exec(amount);
  if (!match) return amount;
  const fraction = match[2]!.replace(/0+$/, "");
  return match[1] + (fraction ? "." + fraction : "");
}
const sameMoney = (a: Money, b: Money) =>
  a.currency === b.currency && decimal(a.amount) === decimal(b.amount);

function updated<T extends { id: string }>(list: T[], item?: T | string) {
  if (!item) return list;
  if (typeof item === "string") return list.filter((row) => row.id !== item);
  return list.some((row) => row.id === item.id)
    ? list.map((row) => (row.id === item.id ? item : row))
    : [item, ...list];
}

function comparison(key: string, changed: boolean, text: string) {
  return (
    <div aria-live="polite">
      {changed && (
        <p role="alert" tabIndex={-1} id={"saved-" + key}>
          Saved now: <bdi>{text}</bdi>
        </p>
      )}
    </div>
  );
}

function Feedback({ notice }: { notice: Notice }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [notice]);
  return notice.error ? (
    <p role="alert" ref={ref} tabIndex={-1} className="text-destructive">
      {notice.text}
    </p>
  ) : (
    <SavedNotice result={notice}>{notice.text}</SavedNotice>
  );
}

function statusNotice(archived: boolean, userId: string): Notice | undefined {
  const change = typeof window !== "undefined" && history.state?.projectChange;
  const word = change?.userId === userId && change.word;
  const state = archived ? "archived" : "restored";
  if (word === state) return { part: "archive", text: "Project " + state + "." };
  if (word === "external-" + state)
    return { part: "archive", text: "The project was " + state + ".", error: true };
}

export function ProjectSettings({
  userId,
  workspaceId,
  initial,
  cursor,
  preferredCurrency,
  pagePath,
  children,
}: {
  userId: string;
  workspaceId: string;
  initial: Saved;
  cursor?: string;
  preferredCurrency?: string;
  pagePath: string;
  children: ReactNode;
}) {
  const api = "/api/v1/workspaces/" + workspaceId + "/projects/" + initial.project.id;
  const archived = !!initial.project.archivedAt;
  const action = (archived ? "Restore" : "Archive") + " project";
  const subjects = {
    edit: "Project details",
    rate: "Hourly rate",
    budget: "Project budget",
    client: "Client",
    archive: action,
    link: "Repository link",
    token: "Terminal token",
  };
  const deny = useContext(AccessDenied);
  const { saved, operation, check, automatic, finish, refresh, failed } = useSettings(
    initial,
    api,
    userId,
    cursor,
    refuse,
  );
  const { project, currentRate, clients, repositoryLinks, terminalTokens } = saved;
  const labels = useMemo(() => clientLabels(clients), [clients]);
  const fields = useProjectFields(project);
  const empty = { amount: "", currency: preferredCurrency ?? "" };
  const draft = {
    client: useDraft(project.clientId ?? ""),
    rate: useDraft<Money>(currentRate ?? empty, sameMoney),
    budget: useDraft<Money>(project.budget ?? empty, sameMoney),
  };
  const [links, setLinks] = useState<boolean | "unknown">(false);
  const [unconfirmed, setUnconfirmed] = useState<Partial<Record<Change, boolean>>>({});
  const uncertain =
    links === "unknown" ||
    !!(
      (fields.dirty && unconfirmed.edit) ||
      (draft.budget.dirty && unconfirmed.budget) ||
      (draft.rate.dirty && unconfirmed.rate) ||
      (draft.client.dirty && unconfirmed.client)
    );
  const dirty = !!links || fields.dirty || Object.values(draft).some((d) => d.dirty);
  const reload = useLeaveWarning(dirty, "Unsaved project settings will be lost.", uncertain);
  const [question, ask] = useState<Dialog | ManualLinkItem>();
  const dialog = typeof question === "string" ? question : undefined;
  const removal = typeof question === "object" ? question : undefined;
  const [pending, setPending] = useState<Part | "reading">();
  const saving = !!pending && pending !== "reading";
  const ready = useHydrated();
  useEffect(() => {
    // The browser can look for the mark before the section arrives.
    if (!ready || !hasSettingsBookmark() || window.scrollY) return;
    const navigation = performance.getEntriesByType("navigation")[0] as
      PerformanceNavigationTiming | undefined;
    if (navigation?.type === "back_forward" || navigation?.type === "reload") return;
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, [ready]);
  const busy = !ready || !!pending || !!question;
  const modal = useRef<HTMLDialogElement>(null);
  const [notice, setNotice] = useState(() => statusNotice(archived, userId));
  const focus = useRef<{ key: string; part: Change } | null>(null);
  useEffect(() => {
    if (!pending && focus.current) {
      const { key, part } = focus.current;
      focus.current = null;
      const line = document.getElementById("saved-" + key);
      if (line) line.focus();
      else error(part, conflict);
    }
  });
  const [source, setSource] = useState<Part>();
  useEffect(() => {
    if (history.state?.projectChange)
      history.replaceState({ ...history.state, projectChange: undefined }, "");
  }, []);
  const cancel = useProjectVisibility(automatic, dirty || question ? "editing" : "idle");

  function error(part: Part, message: string) {
    setNotice({ part, error: true, text: subjects[part] + ". " + message });
  }
  function feedback(part: Part) {
    return (
      <>
        {ready && notice?.part === part && <Feedback notice={notice} />}
        {failed && source === part && (
          <div role="status">
            Could not load the current values.{" "}
            <Button variant="outline" disabled={!!pending} onClick={() => retry(part)}>
              Try again
            </Button>
          </div>
        )}
      </>
    );
  }
  function retry(part: Part, update?: (s: Saved) => Saved) {
    cancel();
    setSource(part);
    refresh(update);
  }
  function reloadStatus(external = false) {
    const change = archived ? "restored" : "archived";
    // A deferred read can see our confirmed change before the new document loads.
    if (
      external &&
      history.state?.projectChange?.userId === userId &&
      history.state.projectChange.word === change
    )
      return;
    history.replaceState(
      { ...history.state, projectChange: { userId, word: (external ? "external-" : "") + change } },
      "",
    );
    reload();
  }
  function refuse(reason: "state" | "expired" | "lost") {
    if (reason === "state") return reloadStatus(true);
    if (reason === "expired") return deny?.("Your session ended. Sign in again.");
    const message = "You no longer have access to project settings.";
    deny?.(
      message,
      <main id="main-content">
        <p tabIndex={-1} role="alert" ref={(node) => node?.focus()}>
          {message}
        </p>
        <a className="underline" href="/app">
          Back to overview
        </a>
      </main>,
    );
  }
  function end() {
    finish();
    setPending(undefined);
  }
  async function begin(part: Part, open = false) {
    if (operation.current) return;
    cancel();
    setNotice(undefined);
    setPending(open ? "reading" : part);
    const read = check();
    const request = operation.current;
    const next = await read;
    if (operation.current !== request) return;
    if (!next) error(part, "Could not check the project. Try again.");
    if (!next || open) end();
    return next;
  }
  function opener(part: Dialog) {
    return (
      <Button
        variant="outline"
        disabled={busy && dialog !== part}
        aria-disabled={dialog === part}
        className="aria-disabled:bg-muted aria-disabled:text-muted-foreground"
        onClick={() => {
          if (busy) return;
          ask(part);
          void begin(part, true);
        }}
      >
        {part === "edit" ? "Edit project" : action}
      </Button>
    );
  }
  function dismiss() {
    if (
      fields.dirty &&
      !confirmDiscard(!!unconfirmed.edit, "Discard your changes to the project details?")
    )
      return;
    if (!removal) end();
    ask(undefined);
    fields.reset();
    setUnconfirmed((previous) => ({ ...previous, edit: false }));
    setNotice(undefined);
  }
  function prepare(part: Change, next: Saved, clear: boolean): { key?: string; body?: object } {
    if (part === "archive") return { body: { archive: !archived } };
    if (part === "edit") {
      const { key, patch } = fields.changes(next.project);
      return { key, body: Object.keys(patch).length ? patch : undefined };
    }
    if (clear) {
      if (!next.project.budget) return {};
      if (!sameMoney(project.budget ?? empty, next.project.budget)) return { key: part };
      return { body: { budget: null } };
    }
    const status =
      part === "client"
        ? draft.client.against(next.project.clientId ?? "")
        : part === "rate"
          ? draft.rate.against(next.currentRate ?? empty)
          : draft.budget.against(next.project.budget ?? empty);
    if (!status) return {};
    if (status === "conflict") return { key: part };
    if (part === "client") return { body: { clientId: draft.client.value || null } };
    const { amount, currency } = draft[part].value;
    return { body: part === "rate" ? { amount, currency } : { budget: { amount, currency } } };
  }
  function complete(part: Change, unchanged: boolean) {
    setUnconfirmed((previous) => ({ ...previous, [part]: false }));
    if (part === "edit") fields.reset();
    else if (part !== "archive") draft[part].reset();
    ask(undefined);
    setNotice({ part, text: subjects[part] + (unchanged ? ". No changes to save." : " saved.") });
  }
  async function save(part: Change, clear = false) {
    let target = await begin(part);
    if (!target) return;
    try {
      for (let attempt = 0; ; attempt++) {
        const { key, body } = prepare(part, target, clear);
        if (key) {
          focus.current = { key, part };
          return;
        }
        if (!body) return complete(part, true);
        const result = await saveProject(api, target.project, part, body);
        if (result.kind === "denied") return refuse("lost");
        if (result.kind === "expired") return refuse("expired");
        if (result.kind === "confirmed") {
          if (part === "archive") return reloadStatus();
          complete(part, result.revision === target.project.revision);
          retry(part, (s) => confirmed(s, part, body, result.revision, !!cursor));
          return;
        }
        if (!attempt && result.kind === "refused" && result.message === conflict) {
          const latest = await check();
          if (latest && latest.project.revision > target.project.revision) {
            target = latest;
            continue;
          }
        }
        if (part === "archive" && (result.kind === "unknown" || result.message === conflict))
          ask(undefined);
        if (result.kind === "unknown")
          setUnconfirmed((previous) => ({ ...previous, [part]: true }));
        error(part, result.message);
        retry(part);
        return;
      }
    } finally {
      end();
    }
  }
  function row(part: Field, hint: string, controls: ReactNode) {
    const [id, title] =
      part === "client"
        ? [part, "Assigned client"]
        : part === "rate"
          ? ["current-hourly-rate", "Current hourly rate"]
          : ["project-budget", subjects.budget];
    function submit() {
      if (part === "rate" && !ProjectRateAmount.safeParse(draft.rate.value.amount).success)
        return error(part, "Enter a valid rate and select a currency.");
      return save(part);
    }
    return (
      <section aria-labelledby={id}>
        <Row
          title={<span id={id}>{title}</span>}
          hint={<bdi className="wrap-anywhere tabular-nums">{hint}</bdi>}
          feedback={feedback(part)}
        >
          {!archived && (
            <form
              method="post"
              className="grid min-w-0 grow basis-96 gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              {controls}
              {comparison(part, draft[part].changed, hint)}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  onClick={(e) => {
                    if (e.detail > 1) e.preventDefault();
                  }}
                  disabled={busy}
                >
                  Save {part}
                </Button>
                {part === "budget" && project.budget && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={(e) => {
                      if (e.detail > 1) return;
                      if (
                        !draft.budget.dirty ||
                        window.confirm(
                          unconfirmed.budget
                            ? UNKNOWN_RESULT + " Clear the budget?"
                            : "Discard your changes and clear the budget?",
                        )
                      )
                        void save("budget", true);
                    }}
                  >
                    Clear budget
                  </Button>
                )}
              </div>
            </form>
          )}
        </Row>
      </section>
    );
  }
  function money(part: "rate" | "budget", current?: Money | null) {
    const rate = part === "rate";
    const value = draft[part].value;
    const currencyLabel = rate ? "Currency" : "Budget currency";
    const hint = current
      ? current.amount + " " + current.currency
      : rate
        ? "No hourly rate set."
        : "No budget set.";
    return row(
      part,
      hint,
      <>
        <fieldset
          disabled={!ready || pending === part}
          className="grid min-w-0 gap-3 sm:grid-cols-2"
        >
          <label className="grid gap-2">
            {rate ? "Hourly rate" : "Budget amount"}
            <Input
              value={value.amount}
              required
              autoComplete="off"
              maxLength={rate ? 20 : undefined}
              inputMode="decimal"
              aria-describedby={part + "-hint"}
              onChange={(e) => draft[part].edit({ ...value, amount: e.target.value })}
            />
          </label>
          <label className="grid gap-2">
            {currencyLabel}
            <select
              aria-label={currencyLabel}
              required
              className={selectClass}
              value={value.currency}
              onChange={(e) => draft[part].edit({ ...value, currency: e.target.value })}
            >
              <option value="">Select a currency</option>
              {SUPPORTED_PROJECT_CURRENCIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        </fieldset>
        <p className="text-muted-foreground" id={part + "-hint"}>
          {rate
            ? "Use up to four decimal places, for example 25.50."
            : "Use up to two decimal places. For JPY and KRW, use a whole amount."}
        </p>
      </>,
    );
  }
  const client = clients.find((c) => c.id === project.clientId);
  return (
    <>
      <SavedHead
        value={{
          project,
          client:
            (client && labels.get(client.id)) ??
            (project.clientId ? "Client unavailable" : undefined),
        }}
      >
        {children}
      </SavedHead>
      <noscript>{SAVE_NO_SCRIPT}</noscript>
      <Panel title="Project details" icon="settings">
        <Row
          title="Name, color and icon"
          hint={<bdi className="wrap-anywhere">{project.name}</bdi>}
          feedback={!dialog && feedback("edit")}
        >
          {!archived && opener("edit")}
        </Row>
        {row(
          "client",
          client ? labels.get(client.id)! : NO_CLIENT_LABEL,
          <select
            aria-label="Client"
            className={selectClass}
            disabled={!ready || pending === "client"}
            value={draft.client.value}
            onChange={(e) => draft.client.edit(e.target.value)}
          >
            <option value="">{NO_CLIENT_LABEL}</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {labels.get(c.id)}
              </option>
            ))}
          </select>,
        )}
      </Panel>
      <Panel title="Rates and budget" icon="clients">
        {money("rate", currentRate)}
        <div className="px-5 py-4">
          <RateHistory rates={saved.rates} pagePath={pagePath} cursor={cursor} />
        </div>
        {money("budget", project.budget)}
      </Panel>
      {repositoryLinks && terminalTokens && (
        <div className="grid min-w-0 items-start gap-5 xl:grid-cols-2">
          <div
            id="repository-links"
            tabIndex={-1}
            className="min-w-0 rounded-xl border bg-card p-5"
          >
            {!removal && feedback("link")}
            <ManualLinksSection
              kind="repository"
              links={repositoryLinks}
              archived={archived}
              pagePath={pagePath}
              apiPath={api + "/repository-links"}
              busy={busy}
              removal={{
                link: removal,
                feedback: feedback("link"),
                ask: (link) => {
                  setNotice(undefined);
                  ask(link);
                },
                dismiss,
              }}
              beforeChange={async () => !!(await begin("link"))}
              afterChange={end}
              refreshPage={(item) =>
                retry("link", (s) => ({ ...s, repositoryLinks: updated(s.repositoryLinks!, item) }))
              }
              onDraft={setLinks}
            />
          </div>
          <div className="min-w-0 rounded-xl border bg-card p-5">
            {feedback("token")}
            <TerminalTokens
              apiPath={api + "/terminal-tokens"}
              archived={archived}
              tokens={terminalTokens}
              busy={busy}
              beforeChange={async () => !!(await begin("token"))}
              afterChange={(token) => {
                retry("token", (s) => ({
                  ...s,
                  terminalTokens: updated(s.terminalTokens!, token),
                }));
                end();
              }}
            />
          </div>
        </div>
      )}
      <Panel title="Project status" icon="grid-2x2">
        <Row
          title={archived ? "Archived project" : "Active project"}
          hint="An archived project is read-only."
          feedback={!dialog && feedback("archive")}
        >
          {opener("archive")}
        </Row>
      </Panel>
      {dialog && (
        <ChangeDialog
          modal={modal}
          title={dialog === "edit" ? "Edit project" : action + "?"}
          pending={saving}
          disabled={!!pending}
          label={dialog === "edit" ? "Save changes" : action}
          dismiss={dismiss}
          submit={(e) => {
            e.preventDefault();
            if (dialog === "archive") {
              void save("archive");
              return;
            }
            if (!ProjectName.safeParse(fields.value.name).success)
              return error("edit", "Enter a valid project name.");
            void save("edit");
          }}
        >
          {dialog === "edit" ? (
            <ProjectFields
              fields={fields}
              disabled={saving}
              compare={(key, text) => comparison(key, fields.changed[key], text)}
            />
          ) : (
            <p>
              {archived
                ? "Restoring this project revokes its active tokens."
                : "Stop all running and paused timers first. The project becomes read-only. Its tasks, time entries and repository history stay available. Restoring it revokes its active tokens."}{" "}
              {dirty &&
                (uncertain
                  ? UNKNOWN_RESULT + " This will discard your local changes."
                  : "This will discard your unsaved changes.")}
            </p>
          )}
          {pending === "reading" && <p>Checking project…</p>}
          {feedback(dialog)}
        </ChangeDialog>
      )}
    </>
  );
}
