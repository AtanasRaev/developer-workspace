"use client";
import { useRouter } from "next/navigation";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogWorking } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ProjectMark } from "@/components/ui/project-mark";
import { Select } from "@/components/ui/select";
import { Badge } from "@/components/ui/surfaces";
import type { PersonalTokens } from "@/modules/terminal-tokens/settings";
import { projectNames } from "../projects/project-names";
import { changeToken } from "../projects/token-change";
import { SESSION_EXPIRED } from "../session-keep-alive";
import { useHydrated } from "../use-hydrated";
import { Panel, Row } from "./panels";

const permissions = [
  {
    title: "Timer start",
    hint: "Check the timer state and start a timer for this project.",
    input: { control: false },
  },
  {
    title: "Timer control",
    hint: "Start, check, pause, resume and stop the timer. Stopped time is non-billable.",
    input: { control: true },
  },
  {
    title: "Task read",
    hint: "List and read tasks in this project.",
    input: { purpose: "TASK_READ" },
  },
] as const;
type Token = PersonalTokens["tokens"][number];
type Action =
  | { kind: "create" }
  | { kind: "issued"; name: string }
  | { kind: "revoke"; name: string; token: Token };
const archiveNotice = "Restoring this archived project revokes its active tokens.";

function permission(token: Token) {
  return permissions[token.purpose === "TASK_READ" ? 2 : token.control ? 1 : 0];
}

export function TokenPermissions() {
  return (
    <Panel title="Token permissions" icon="settings">
      {permissions.map(({ title, hint }) => (
        <Row key={title} title={title} hint={hint} />
      ))}
      <p className="px-5 py-4">
        You can see a new token only once.{" "}
        <a className="underline underline-offset-4" href="/getting-started">
          CLI setup instructions
        </a>
      </p>
    </Panel>
  );
}

function refusal(code?: string) {
  if (code === "terminal_token_limit")
    return "This project has reached the active token limit. Revoke a token first.";
  if (code === "timer_project_archived")
    return "This project is archived. You cannot create a token for it.";
  return "The server refused the request.";
}

export function TokenList({ workspaceId, projects, tokens, hasMore }: PersonalTokens) {
  const names = useMemo(() => {
    const byId = new Map(projects.map((project) => [project.id, project]));
    for (const { project } of tokens) {
      if (!byId.has(project.id)) byId.set(project.id, project);
    }
    return projectNames([...byId.values()]);
  }, [projects, tokens]);
  const ready = useHydrated();
  const router = useRouter();
  const [refreshing, refresh] = useTransition();
  const [action, setAction] = useState<Action>();
  const [projectId, setProjectId] = useState("");
  const [index, setIndex] = useState(0);
  const selected = permissions[index]!;
  const revoke = action?.kind === "revoke" ? action.token : undefined;
  const issued = action?.kind === "issued";
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const attachInput = useCallback((field: HTMLInputElement | null) => {
    if (!field) return;
    input.current = field;
    return () => {
      field.value = "";
      input.current = null;
    };
  }, []);
  const operation = useRef<AbortController | null>(null);
  const disabled = !ready || pending || refreshing;

  function close() {
    operation.current?.abort();
    operation.current = null;
    if (input.current) input.current.value = "";
    dialog.current?.close();
    setAction(undefined);
    setPending(false);
    setCopyStatus("");
  }

  useLayoutEffect(() => {
    window.addEventListener("pagehide", close);
    window.addEventListener(SESSION_EXPIRED, close);
    return () => {
      window.removeEventListener("pagehide", close);
      window.removeEventListener(SESSION_EXPIRED, close);
      operation.current?.abort();
    };
  }, []);
  useLayoutEffect(() => {
    if (action?.kind === "issued") input.current?.select();
    else if (action) dialog.current?.showModal();
    else if (opener.current) {
      // The dialog content must be gone before focus can leave it.
      if (opener.current.disabled || !opener.current.isConnected) result.current?.focus();
      else {
        opener.current.focus();
        opener.current = null;
      }
    }
  }, [action]);
  useLayoutEffect(() => {
    if (action || disabled) return;
    if (opener.current?.isConnected && document.activeElement === result.current) {
      opener.current.focus();
    }
    opener.current = null;
  }, [action, disabled]);

  async function submit() {
    if (operation.current || disabled) return;
    const controller = new AbortController();
    operation.current = controller;
    setMessage("");
    setPending(true);
    const id = revoke?.project.id ?? projectId;
    const path = `/api/v1/workspaces/${workspaceId}/projects/${id}/terminal-tokens`;
    const outcome = await changeToken(
      path,
      revoke ? { id: revoke.id } : selected.input,
      controller.signal,
    );
    if (controller.signal.aborted) return;
    operation.current = null;
    setPending(false);
    if (outcome.kind === "expired") {
      close();
      window.location.replace("/sign-in");
      return;
    }
    if (outcome.kind === "issued" && input.current) {
      // Keep the secret only in the open dialog's uncontrolled input, outside React state.
      input.current.value = outcome.token;
      setMessage("Token created.");
      setAction({ kind: "issued", name: names.get(projectId)! });
    } else {
      close();
      setMessage(
        outcome.kind === "revoked"
          ? "Token revoked."
          : outcome.kind === "refused"
            ? refusal(outcome.code)
            : "We could not confirm the change. Check the list before you try again.",
      );
    }
    refresh(() => router.refresh());
  }

  async function copy() {
    const field = input.current;
    if (!field) return;
    field.select();
    setCopyStatus("Copying…");
    try {
      await navigator.clipboard.writeText(field.value);
      if (field.isConnected && field.value) setCopyStatus("Copied.");
    } catch {
      if (field.isConnected && field.value)
        setCopyStatus("Press Ctrl+C or ⌘C to copy the selected token.");
    }
  }

  return (
    <>
      <Row
        title="Personal workspace only"
        hint={
          projects.length
            ? "Each token grants one permission for one project and expires after 30 days."
            : "Create or restore a project before you issue a CLI token."
        }
        feedback={
          <p
            tabIndex={-1}
            ref={result}
            role="status"
            className="text-accent-foreground empty:hidden"
          >
            {message}
          </p>
        }
      >
        {projects.length > 0 && (
          <Button
            disabled={disabled}
            onClick={(event) => {
              opener.current = event.currentTarget;
              setIndex(0);
              setProjectId(projects[0]!.id);
              setAction({ kind: "create" });
            }}
          >
            Create token
          </Button>
        )}
      </Row>
      {!tokens.length && <p className="px-5 py-4 text-muted-foreground">No CLI tokens.</p>}
      {tokens.map((token) => (
        <Row
          key={token.id}
          title={<ProjectMark {...token.project} name={names.get(token.project.id)!} />}
          hint={
            <>
              {permission(token).title} · {token.id.slice(0, 8)}
              <br />
              Expiry{" "}
              <time dateTime={token.expiresAt}>
                {token.expiresAt.slice(0, 16).replace("T", " ")} UTC
              </time>
              {token.project.archived && <span className="block">{archiveNotice}</span>}
            </>
          }
        >
          <Badge>{token.state}</Badge>
          {token.state === "Active" && (
            <Button
              variant="outline"
              disabled={disabled}
              onClick={(event) => {
                opener.current = event.currentTarget;
                setAction({ kind: "revoke", name: names.get(token.project.id)!, token });
              }}
            >
              Revoke
            </Button>
          )}
        </Row>
      ))}
      {hasMore && (
        <p className="px-5 py-4">
          Only the first {tokens.length} tokens appear here. Open a project to see its tokens.
        </p>
      )}
      <Dialog
        ref={dialog}
        aria-labelledby="token-title"
        aria-describedby="token-notice"
        onCancel={(event) => {
          event.preventDefault();
          if (!pending) close();
        }}
      >
        {action && (
          <div className="grid min-w-0 gap-4 text-sm">
            <h2 className="text-lg font-semibold" id="token-title">
              {revoke ? "Revoke CLI token?" : issued ? "Copy your token now" : "Create CLI token"}
            </h2>
            <p className="wrap-anywhere text-muted-foreground" id="token-notice">
              {action.kind === "revoke" ? (
                <>
                  {action.name} · {permission(action.token).title} · {action.token.id.slice(0, 8)}.{" "}
                  {action.token.project.archived
                    ? archiveNotice
                    : "The CLI will lose access immediately."}{" "}
                  You cannot undo this change.
                </>
              ) : action.kind === "issued" ? (
                <>
                  {action.name} · {selected.title}. You cannot see this token again after you close
                  the dialog.
                </>
              ) : (
                "Select a Personal project and one permission. The token expires after 30 days."
              )}
            </p>
            {action.kind === "create" && (
              <>
                <label className="grid gap-2">
                  Project
                  <Select
                    value={projectId}
                    disabled={pending}
                    onChange={(event) => setProjectId(event.target.value)}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {names.get(p.id)}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="grid gap-2">
                  Permission
                  <Select
                    value={index}
                    disabled={pending}
                    aria-describedby="permission-hint"
                    onChange={(event) => setIndex(Number(event.target.value))}
                  >
                    {permissions.map((p, i) => (
                      <option key={p.title} value={i}>
                        {p.title}
                      </option>
                    ))}
                  </Select>
                </label>
                <p id="permission-hint" className="text-muted-foreground">
                  {selected.hint}
                </p>
              </>
            )}
            <div hidden={!issued}>
              <Input
                ref={attachInput}
                aria-label="New CLI token"
                readOnly
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
              />
              <p role="status" className="mt-2">
                {copyStatus}
              </p>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={pending} onClick={close}>
                {issued ? "Close" : "Cancel"}
              </Button>
              {issued ? (
                <Button disabled={copyStatus === "Copying…"} onClick={copy}>
                  Copy token
                </Button>
              ) : pending ? (
                <DialogWorking />
              ) : (
                <Button disabled={disabled} onClick={submit}>
                  {revoke ? "Revoke token" : "Create token"}
                </Button>
              )}
            </div>
          </div>
        )}
      </Dialog>
    </>
  );
}
