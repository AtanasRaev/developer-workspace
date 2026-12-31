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
import {
  useContext,
  useRef,
  useState,
  useEffect,
  useEffectEvent,
  useTransition,
  type ReactNode,
} from "react";
import { Panel, Row } from "@/components/app/settings/panels";
import { ChangeDialog } from "@/components/app/projects/change-dialog";
import { ProjectFields } from "@/components/app/projects/project-dialog";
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
type Draft = { client?: string; rate?: Money; budget?: Money; edit?: boolean; links?: boolean };
type Dialog = "edit" | "archive";
type PersonalPart = "link" | "token";
type Part = Dialog | "client" | "rate" | "budget" | PersonalPart;
type Notice = { part: Part; text: string; error?: boolean };
const selectClass = "h-9 min-w-0 w-full rounded-lg border border-input bg-background px-2";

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
  const [dialog, setDialog] = useState<Dialog>();
  const [checking, setChecking] = useState(false);
  const [reading, setReading] = useState(false);
  const [linkQuestion, setLinkQuestion] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [saving, setSaving] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const operation = useRef<AbortController | null>(null);
  const sending = useRef(false);
  const ready = useHydrated();
  const busy = !ready || saving || refreshing || checking;
  const dirty = !archived && Object.values(draft).some((v) => v !== undefined && v !== false);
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
  function error(part: Part, message: string) {
    setNotice({ part, error: true, text: subjects[part] + ". " + message });
  }
  function feedback(part: Part) {
    return notice?.part === part ? <Feedback notice={notice} /> : null;
  }

  function lost() {
    const message = "You no longer have access to project settings.";
    deny?.(
      message,
      <main id="main-content">
        <p
          tabIndex={-1}
          role="alert"
          ref={(node) => {
            node?.focus();
          }}
        >
          {message}
        </p>
        <a className="underline" href="/app">
          Back to overview
        </a>
      </main>,
    );
  }

  async function verify(part: Part, signal: AbortSignal, background = false) {
    const result = await checkProject(api, userId, project, signal);
    if (signal.aborted || sending.current) return false;
    if (result === "expired") {
      deny?.("Your session ended. Sign in again.");
      return false;
    }
    if (result === "lost") {
      lost();
      return false;
    }
    if (result === "state") {
      setDialog(undefined);
      setDraft({});
      setLinkQuestion(false);
      setNotice({
        part: "archive",
        error: true,
        text: archived ? "The project was restored." : "The project was archived.",
      });
      refresh();
      return false;
    }
    if (result === "ok") return true;
    if (!background) {
      error(part, result === "changed" ? conflict : "Could not check the project. Try again.");
      if (result === "changed") refresh();
    }
    return false;
  }
  const monitor = useEffectEvent(() => {
    if (document.hidden || operation.current || sending.current || refreshing) return;
    const request = new AbortController();
    operation.current = request;
    void verify("archive", request.signal, true).finally(() => {
      if (operation.current === request) operation.current = null;
    });
  });
  useEffect(() => {
    const timer = window.setInterval(monitor, 5000);
    window.addEventListener("focus", monitor);
    document.addEventListener("visibilitychange", monitor);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", monitor);
      document.removeEventListener("visibilitychange", monitor);
      operation.current?.abort();
    };
  }, []);
  function begin() {
    operation.current?.abort();
    const request = new AbortController();
    operation.current = request;
    return request;
  }
  async function open(part: Dialog) {
    if (dialog || busy || linkQuestion) return;
    const request = begin();
    setDialog(part);
    setNotice(undefined);
    setReading(true);
    await verify(part, request.signal);
    if (!request.signal.aborted) {
      operation.current = null;
      setReading(false);
    }
  }
  function dismiss() {
    if (draft.edit && !window.confirm("Discard your changes to the project details?")) return;
    operation.current?.abort();
    operation.current = null;
    setDialog(undefined);
    update("edit");
    setNotice(undefined);
  }
  async function beforePersonalChange(part: PersonalPart) {
    if (dialog || busy || sending.current) return false;
    const request = begin();
    setChecking(true);
    setNotice(undefined);
    const allowed = await verify(part, request.signal);
    if (!request.signal.aborted) operation.current = null;
    if (allowed) sending.current = true;
    else setChecking(false);
    return allowed;
  }
  function afterPersonalChange() {
    sending.current = false;
    setChecking(false);
  }

  async function save(part: Exclude<Part, PersonalPart>, body: object) {
    if (busy || reading || sending.current) return;
    const request = begin();
    setSaving(true);
    setNotice(undefined);
    try {
      if (!(await verify(part, request.signal))) return;
      sending.current = true;
      const result = await saveProject(api, project, part, body);
      if (result.kind === "expired" || result.kind === "denied") {
        deny?.("Checking access…");
        return;
      }
      if (result.kind === "confirmed") {
        if (part === "archive") setDraft({});
        else update(part);
        setDialog(undefined);
        const text =
          result.revision === project.revision
            ? subjects[part] + ". No changes to save."
            : part === "archive"
              ? archived
                ? "Project restored."
                : "Project archived."
              : subjects[part] + " saved.";
        setNotice({ part, text });
      } else {
        if (part === "archive" && (result.kind === "unknown" || result.message === conflict))
          setDialog(undefined);
        error(part, result.message);
      }
      refresh();
    } finally {
      sending.current = false;
      operation.current = null;
      setSaving(false);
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
              <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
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
          {!archived && (
            <Button
              disabled={busy || linkQuestion}
              variant="outline"
              onClick={() => void open("edit")}
            >
              Edit project
            </Button>
          )}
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
                disabled={busy}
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
            {feedback("link")}
            <ManualLinksSection
              kind="repository"
              links={repositoryLinks}
              archived={archived}
              pagePath={pagePath}
              apiPath={api + "/repository-links"}
              beforeChange={() => beforePersonalChange("link")}
              afterChange={afterPersonalChange}
              onDraft={(dirty) => update("links", dirty)}
              onQuestion={setLinkQuestion}
            />
          </div>
          <div className="min-w-0 rounded-xl border bg-card p-5">
            {feedback("token")}
            <TerminalTokens
              apiPath={api + "/terminal-tokens"}
              archived={archived}
              tokens={terminalTokens}
              beforeChange={() => beforePersonalChange("token")}
              afterChange={afterPersonalChange}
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
          <Button
            variant="outline"
            disabled={busy || linkQuestion}
            onClick={() => void open("archive")}
          >
            {action}
          </Button>
        </Row>
      </Panel>
      {dialog && (
        <ChangeDialog
          modal={modal}
          title={dialog === "edit" ? "Edit project" : action + "?"}
          pending={saving}
          disabled={reading || refreshing}
          label={dialog === "edit" ? "Save changes" : action}
          dismiss={dismiss}
          submit={(e) => {
            e.preventDefault();
            if (dialog === "archive") {
              void save("archive", { archive: !archived });
              return;
            }
            const form = new FormData(e.currentTarget);
            const name = ProjectName.safeParse(form.get("name"));
            if (!name.success) return error("edit", "Enter a valid project name.");
            void save("edit", {
              name: name.data,
              color: form.get("color") || null,
              icon: form.get("icon") || null,
            });
          }}
        >
          <p>
            Current project <bdi>{project.name}</bdi> · {project.color ?? "Default color"} ·{" "}
            {project.icon ?? "Default icon"} · {project.id}
          </p>
          {dialog === "edit" ? (
            <ProjectFields
              project={project}
              disabled={saving}
              onChange={() => update("edit", true)}
            />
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
