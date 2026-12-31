"use client";
import type {
  ClientItem,
  ProjectDetailItem,
  ProjectRateItem,
  ManualLinkItem,
  TerminalTokenSummary,
} from "@devws/contracts";
import {
  ProjectName,
  ProjectRateAmount,
  SUPPORTED_PROJECT_CURRENCIES,
} from "@devws/contracts/project-values";
import { useRouter } from "next/navigation";
import { useContext, useRef, useState, useEffect, useTransition, type ReactNode } from "react";
import { Panel, Row } from "@/components/app/settings/panels";
import { ChangeDialog } from "@/components/app/projects/change-dialog";
import { useProjectVisibility } from "../project-guard";
import { ProjectFields, useProjectFields } from "@/components/app/projects/project-dialog";
import { checkProject, conflict, saveProject } from "./change";
import { SAVE_NO_SCRIPT } from "@/components/app/resource-mutation";
import { SavedNotice } from "@/components/app/finance-feedback";
import { useLeaveWarning } from "@/components/app/work-history/use-leave-warning";
import { AccessDenied } from "@/components/app/workspace-access";
import { useHydrated } from "@/components/app/use-hydrated";
import { clientLabel, NO_CLIENT_LABEL } from "@/components/app/clients/client-labels";
import { ManualLinksSection } from "@/components/app/manual-links/manual-links-section";
import { TerminalTokens } from "@/components/app/projects/terminal-tokens";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Money = { amount: string; currency: string };
type Draft = { client?: string; rate?: Money; budget?: Money; links?: boolean };
type Dialog = "edit" | "archive";
type PersonalPart = "link" | "token";
type Part = Dialog | "client" | "rate" | "budget" | PersonalPart;
type Phase = "reading" | "open" | "saving";
type Activity = { part: Part; phase: Phase; link?: ManualLinkItem };
type Notice = { part: Part; text: string; error?: "failed" | "conflict" | "automatic" | "unknown" };
const selectClass = "h-9 min-w-0 w-full rounded-lg border border-input bg-background px-2";

function Feedback({ notice }: { notice: Notice }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (notice.error !== "automatic") ref.current?.focus();
  }, [notice]);
  return notice.error ? (
    <p role="alert" ref={ref} tabIndex={-1} className="text-destructive">
      {notice.text}
    </p>
  ) : (
    <SavedNotice result={notice}>{notice.text}</SavedNotice>
  );
}

export function ProjectSettings({
  userId,
  workspaceId,
  project,
  clients,
  currentRate,
  preferredCurrency,
  repositoryLinks,
  terminalTokens,
  pagePath,
  children,
}: {
  userId: string;
  workspaceId: string;
  project: ProjectDetailItem;
  clients: ClientItem[];
  currentRate?: ProjectRateItem;
  preferredCurrency?: string;
  repositoryLinks?: ManualLinkItem[];
  terminalTokens?: TerminalTokenSummary[];
  pagePath: string;
  children: ReactNode;
}) {
  const api = "/api/v1/workspaces/" + workspaceId + "/projects/" + project.id;
  const archived = !!project.archivedAt;
  const router = useRouter();
  const deny = useContext(AccessDenied);
  const [refreshing, start] = useTransition();
  const [draft, setDraft] = useState<Draft>({});
  const [latest, setLatest] = useState<ProjectDetailItem>();
  const details = latest && latest.revision > project.revision ? latest : project;
  const fields = useProjectFields(details);
  const [activity, setActivity] = useState<Activity>();
  const [notice, setNotice] = useState<Notice>();
  const modal = useRef<HTMLDialogElement>(null);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);
  const ready = useHydrated();
  const busy = !ready || refreshing || !!activity;
  const dialog =
    activity?.part === "edit" || activity?.part === "archive" ? activity.part : undefined;
  const saving = activity?.phase === "saving";
  const reading = activity?.phase === "reading";
  const working = reading || saving || (refreshing && notice?.error !== "automatic");
  const dirty =
    !archived && (fields.dirty || Object.values(draft).some(Boolean) || draft.client === "");
  useLeaveWarning(dirty, "Unsaved project settings will be lost.");
  const action = archived ? "Restore project" : "Archive project";
  const subjects = {
    edit: "Project details",
    rate: "Hourly rate",
    budget: "Project budget",
    client: "Client",
    archive: action,
    link: "Repository link",
    token: "Terminal token",
  };
  function update<Key extends keyof Draft>(part: Key, value?: Draft[Key]) {
    setDraft((previous) => ({ ...previous, [part]: value }));
  }
  function refresh() {
    start(() => router.refresh());
  }
  function error(part: Part, message: string, reason?: "automatic" | "unknown") {
    setNotice({
      part,
      error: reason ?? (message === conflict ? "conflict" : "failed"),
      text: subjects[part] + ". " + message,
    });
  }
  function feedback(part: Part) {
    return notice?.part === part ? <Feedback notice={notice} /> : null;
  }

  function lost() {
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

  async function verify(part: Part, signal: AbortSignal, background = false) {
    const result = await checkProject(api, userId, part === "edit" ? details : project, signal);
    if (signal.aborted) return false;
    if (result === "expired") return deny?.("Your session ended. Sign in again.");
    if (result === "lost") return lost();
    if (result === "state") {
      setActivity(undefined);
      setDraft({});
      fields.reset();
      setNotice({
        part: "archive",
        error: "failed",
        text: archived ? "The project was restored." : "The project was archived.",
      });
      refresh();
      return false;
    }
    if (result === "ok") return true;
    if (result === "unknown") {
      if (!background) error(part, "Could not check the project. Try again.");
    } else if (!background || part === "edit") {
      if (part === "edit") setLatest(result);
      error(part, conflict, background ? "automatic" : undefined);
      refresh();
    }
    return false;
  }
  const cancelCheck = useProjectVisibility(
    async (signal) => {
      if (!operation.current && !refreshing) await verify(dialog ?? "archive", signal, true);
    },
    dirty || activity?.phase === "open" ? "editing" : "idle",
  );

  async function begin(part: Part, phase: "reading" | "saving") {
    if (operation.current || working) return false;
    cancelCheck();
    const request = new AbortController();
    operation.current = request;
    setActivity({ part, phase, link: activity?.link });
    setNotice(undefined);
    const allowed = await verify(part, request.signal);
    if (request.signal.aborted) return false;
    if (phase === "saving" && allowed) return true;
    operation.current = null;
    setActivity((current) => current && (phase === "reading" ? { part, phase: "open" } : activity));
    return false;
  }
  // Keep the modal opener focusable so the browser can restore focus on Cancel.
  function opener(part: Dialog) {
    return (
      <Button
        variant="outline"
        disabled={busy && dialog !== part}
        aria-disabled={dialog === part}
        className="aria-disabled:bg-muted aria-disabled:text-muted-foreground"
        onClick={() => !busy && void begin(part, "reading")}
      >
        {part === "edit" ? "Edit project" : action}
      </Button>
    );
  }
  function dismiss() {
    if (fields.dirty && !window.confirm("Discard your changes to the project details?")) return;
    cancelCheck();
    operation.current?.abort();
    operation.current = null;
    setActivity(undefined);
    fields.reset();
    setNotice(undefined);
  }
  function finish() {
    operation.current = null;
    setActivity((current) => current && activity);
  }

  async function save(part: Exclude<Part, PersonalPart>, body: object) {
    if (!(await begin(part, "saving"))) return;
    try {
      if (part === "edit" && !fields.dirty) {
        setActivity(undefined);
        fields.reset();
        setNotice({ part, text: "Project details. No changes to save." });
        return;
      }
      const target = part === "edit" ? details : project;
      const result = await saveProject(api, target, part, body);
      if (result.kind === "denied") return lost();
      if (result.kind === "expired") {
        deny?.("Checking access…");
        return;
      }
      if (result.kind === "confirmed") {
        if (part === "archive") setDraft({});
        else if (part === "edit") fields.reset();
        else update(part);
        setActivity(undefined);
        const text =
          result.revision === target.revision
            ? subjects[part] + ". No changes to save."
            : part === "archive"
              ? archived
                ? "Project restored."
                : "Project archived."
              : subjects[part] + " saved.";
        setNotice({ part, text });
      } else {
        if (part === "archive" && (result.kind === "unknown" || result.message === conflict))
          setActivity(undefined);
        error(part, result.message, result.kind === "unknown" ? "unknown" : undefined);
      }
      refresh();
    } finally {
      finish();
    }
  }

  function money(part: "rate" | "budget", current: Money | null | undefined) {
    const rate = part === "rate";
    const value = draft[part] ?? {
      amount: current?.amount ?? "",
      currency: current?.currency ?? preferredCurrency ?? "",
    };
    const label = rate ? "Hourly rate" : "Budget amount";
    return (
      <section aria-labelledby={rate ? "current-hourly-rate" : "project-budget"}>
        <Row
          title={
            <span id={rate ? "current-hourly-rate" : "project-budget"}>
              {rate ? "Current hourly rate" : "Project budget"}
            </span>
          }
          hint={
            current ? (
              <span className="tabular-nums">
                {current.amount} {current.currency}
              </span>
            ) : rate ? (
              "No hourly rate set."
            ) : (
              "No budget set."
            )
          }
          feedback={feedback(part)}
        >
          {!archived && (
            <form
              method="post"
              className="grid min-w-0 grow basis-96 gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (rate && !ProjectRateAmount.safeParse(value.amount).success)
                  return error(part, "Enter a valid rate and select a currency.");
                void save(part, rate ? value : { budget: value });
              }}
            >
              <fieldset
                disabled={!ready || (activity?.part === part && saving)}
                className="grid min-w-0 gap-3 sm:grid-cols-2"
              >
                <label className="grid gap-2">
                  {label}
                  <Input
                    value={value.amount}
                    required
                    autoComplete="off"
                    maxLength={rate ? 20 : undefined}
                    inputMode="decimal"
                    aria-describedby={part + "-hint"}
                    onChange={(e) => update(part, { ...value, amount: e.target.value })}
                  />
                </label>
                <label className="grid gap-2">
                  {rate ? "Currency" : "Budget currency"}
                  <select
                    aria-label={rate ? "Currency" : "Budget currency"}
                    required
                    className={selectClass}
                    value={value.currency}
                    onChange={(e) => update(part, { ...value, currency: e.target.value })}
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
                {!rate && current && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={(e) => {
                      if (e.detail > 1) return;
                      if (
                        !draft.budget ||
                        window.confirm("Discard your changes and clear the budget?")
                      )
                        void save("budget", { budget: null });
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
  const client = clients.find((c) => c.id === project.clientId);
  return (
    <>
      <noscript>{SAVE_NO_SCRIPT}</noscript>
      <Panel title="Project details" icon="settings">
        <Row
          title="Name, color and icon"
          hint={<bdi className="wrap-anywhere">{project.name}</bdi>}
          feedback={!dialog && feedback("edit")}
        >
          {!archived && opener("edit")}
        </Row>
        <Row
          title={<span id="client">Assigned client</span>}
          hint={
            <bdi className="wrap-anywhere">{client ? clientLabel(client) : NO_CLIENT_LABEL}</bdi>
          }
          feedback={feedback("client")}
        >
          {!archived && (
            <form
              className="grid min-w-0 grow basis-96 justify-items-start gap-3"
              method="post"
              onSubmit={(e) => {
                e.preventDefault();
                void save("client", { clientId: (draft.client ?? project.clientId) || null });
              }}
            >
              <select
                aria-label="Client"
                className={selectClass}
                disabled={!ready || (activity?.part === "client" && saving)}
                value={draft.client ?? project.clientId ?? ""}
                onChange={(e) => update("client", e.target.value)}
              >
                <option value="">{NO_CLIENT_LABEL}</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {clientLabel(c)}
                  </option>
                ))}
              </select>
              <Button
                type="submit"
                onClick={(e) => {
                  if (e.detail > 1) e.preventDefault();
                }}
                disabled={busy}
              >
                Save client
              </Button>
            </form>
          )}
        </Row>
      </Panel>
      <Panel title="Rates and budget" icon="clients">
        {money("rate", currentRate)}
        <div className="px-5 py-4">{children}</div>
        {money("budget", project.budget)}
      </Panel>
      {repositoryLinks && terminalTokens && (
        <div key={String(archived)} className="grid min-w-0 items-start gap-5 xl:grid-cols-2">
          <div
            id="repository-links"
            tabIndex={-1}
            className="min-w-0 rounded-xl border bg-card p-5"
          >
            {!activity?.link && feedback("link")}
            <ManualLinksSection
              kind="repository"
              links={repositoryLinks}
              archived={archived}
              pagePath={pagePath}
              apiPath={api + "/repository-links"}
              busy={busy}
              removal={{
                link: activity?.link,
                disabled: refreshing,
                feedback: feedback("link"),
                ask: (link) => {
                  cancelCheck();
                  setNotice(undefined);
                  setActivity({ part: "link", phase: "open", link });
                },
                dismiss,
              }}
              beforeChange={() => begin("link", "saving")}
              afterChange={finish}
              refreshPage={() => {
                cancelCheck();
                refresh();
              }}
              onDraft={(dirty) => update("links", dirty)}
            />
          </div>
          <div className="min-w-0 rounded-xl border bg-card p-5">
            {feedback("token")}
            <TerminalTokens
              apiPath={api + "/terminal-tokens"}
              archived={archived}
              tokens={terminalTokens}
              busy={busy}
              beforeChange={() => begin("token", "saving")}
              afterChange={() => {
                finish();
                refresh();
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
          disabled={working}
          label={dialog === "edit" ? "Save changes" : action}
          dismiss={dismiss}
          submit={(e) => {
            e.preventDefault();
            if (dialog === "archive") {
              void save("archive", { archive: !archived });
              return;
            }
            if (!ProjectName.safeParse(fields.value.name).success)
              return error("edit", "Enter a valid project name.");
            void save("edit", fields.patch);
          }}
        >
          {dialog === "edit" ? (
            <>
              <div aria-live="polite">
                <ProjectFields
                  fields={fields}
                  disabled={saving}
                  compare={notice?.error === "conflict" || notice?.error === "automatic"}
                />
              </div>
              {notice?.error === "unknown" && (
                <p>
                  Saved name: <bdi>{project.name}</bdi>
                </p>
              )}
            </>
          ) : (
            <p>
              {archived
                ? "Restoring this project revokes its active tokens."
                : "Stop all running and paused timers first. The project becomes read-only. Its tasks, time entries and repository history stay available. Restoring it revokes its active tokens."}{" "}
              {dirty && "This will discard your unsaved changes."}
            </p>
          )}
          {reading && <p>Checking project…</p>}
          {feedback(dialog)}
        </ChangeDialog>
      )}
    </>
  );
}
