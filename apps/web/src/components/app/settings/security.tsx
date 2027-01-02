"use client";
import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { sessionChanged } from "@/lib/account-events";
import { apiFetch } from "@/lib/api/client";
import {
  type FormEvent,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogWorking } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authErrorMessage, readAuthError } from "@/modules/identity/auth-errors";
import { ExpiredSession, SESSION_EXPIRED, shouldRedirectOnExpiry } from "../session-keep-alive";
import { useHydrated } from "../use-hydrated";
import { Panel, Row } from "./panels";

const actions = {
  password: {
    success: "Password changed. Use your new password the next time you sign in.",
    title: "Change password",
    label: "Change password",
    hint: "Use your current password to set a new one.",
    notice: "All other sessions end. This browser stays signed in. All open reset links expire.",
    path: "/api/v1/account/password",
  },
  reset: {
    success: "Reset link requested. Check your inbox.",
    title: "Password reset",
    label: "Send reset link",
    hint: "Completing a reset signs you out everywhere and revokes CLI tokens and AI agent device enrollments.",
    notice:
      "Requesting the link changes nothing. After a reset, you must create new CLI tokens and enroll your agent devices again.",
    path: "/api/auth/request-password-reset",
  },
  here: {
    success: "Signed out here.",
    title: "This session",
    label: "Sign out here",
    hint: "Your other sessions stay active.",
    notice: "You will need to sign in again in this browser.",
    path: "/api/auth/sign-out",
  },
  others: {
    success: "Other sessions signed out.",
    title: "Other sessions",
    label: "Sign out other sessions",
    hint: "Keep this browser signed in.",
    notice:
      "This ends all your other DevAxis sessions. Your CLI tokens and agent devices stay connected.",
    path: "/api/v1/account/sessions/revoke-others",
  },
};
type Action = keyof typeof actions;
const fields = [
  ["currentPassword", "Current password", "current-password"],
  ["newPassword", "New password", "new-password"],
  ["repeat", "Confirm new password", "new-password"],
] as const;

type Result = { kind: "pending" | "confirmed" | "unknown" | "refused"; message: string };
type View = { expired: boolean; rows: Partial<Record<Action, Result>> };

function refusal(response: Response, action: Action) {
  if (response.status === 401) return "Your session ended.";
  if (action === "reset" || action === "here")
    return authErrorMessage({
      status: response.status,
      retryAfter: response.headers.get("x-retry-after"),
    });
  if (response.status === 429) return "Too many attempts. Wait one minute and try again.";
  return "The server refused the request. Try again.";
}

export function Security({ email }: { email: string }) {
  const ready = useHydrated();
  const dialog = useRef<HTMLDialogElement>(null);
  const error = useRef<HTMLParagraphElement>(null);
  const [action, setAction] = useState<Action>();
  const [issue, setIssue] = useState("");
  const alert = useRef<HTMLParagraphElement>(null);
  const detail = useRef<AbortController | null>(null);
  const frameExpired = useContext(ExpiredSession);
  const [view, setView] = useState<View>({ expired: false, rows: {} });
  const pending = !!action && view.rows[action]?.kind === "pending";
  // A frame response can arrive before React renders the latest result.
  const latest = useRef(view);
  function publish(next: View) {
    latest.current = next;
    setView(next);
  }
  function record(key: Action, result?: Result) {
    const state = latest.current;
    publish({ ...state, rows: { ...state.rows, [key]: result } });
  }

  useLayoutEffect(() => {
    if (action) dialog.current?.showModal();
  }, [action]);
  useLayoutEffect(() => {
    if (issue && !pending) error.current?.focus();
  }, [issue, pending]);
  useLayoutEffect(() => {
    if (view.expired && frameExpired) alert.current?.focus();
  }, [view.expired, frameExpired]);

  function close() {
    detail.current?.abort();
    dialog.current?.querySelector("form")?.reset();
    dialog.current?.close();
    setAction(undefined);
    setIssue("");
  }

  function expire(event?: Event) {
    close();
    const { rows, expired } = latest.current;
    if (!Object.values(rows).some((result) => result && result.kind !== "refused")) {
      if (!event) changeDocument("replace", "/sign-in");
      return;
    }
    event?.preventDefault();
    if (!expired) publish({ rows, expired: true });
  }
  const onExpired = useEffectEvent((event: Event) => expire(event));
  useLayoutEffect(() => {
    window.addEventListener(SESSION_EXPIRED, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED, onExpired);
  }, []);

  async function checkSession() {
    const session = await apiFetch("/api/v1/me", {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (session?.status === 401 && dialog.current && shouldRedirectOnExpiry())
      changeDocument("replace", "/sign-in");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || pending) return;
    detail.current?.abort();
    function rejectPassword(message: string) {
      record("password", { kind: "refused", message });
      setIssue(message);
    }
    const form = event.currentTarget;
    let body: object | undefined;
    if (action === "password") {
      const data = new FormData(form);
      const currentPassword = String(data.get("currentPassword"));
      const newPassword = String(data.get("newPassword"));
      if (newPassword.length < 15 || newPassword.length > 128)
        return rejectPassword("Use 15 to 128 characters for the new password.");
      if (newPassword !== data.get("repeat"))
        return rejectPassword("The new passwords do not match.");
      body = { currentPassword, newPassword, revokeDevices: data.has("revokeDevices") };
    } else if (action === "reset") body = { email };
    else if (action === "here") body = {};
    record(action, { kind: "pending", message: "Working…" });
    const controller = new AbortController();
    setIssue("");
    const path = actions[action].path;
    const send = path.startsWith("/api/auth/") ? fetch : apiFetch;
    const response = await send(path, {
      method: "POST",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
      ...(body && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    }).catch(() => null);
    if (!response || response.status >= 500) {
      const message =
        action === "password"
          ? "We could not confirm the change. When you sign in, try the new password first, then the previous one."
          : "We could not confirm the request. Check your connection and try again.";
      record(action, { kind: "unknown", message });
      if (!latest.current.expired) setIssue(message);
      return;
    }
    if (response.ok) {
      record(action, { kind: "confirmed", message: actions[action].success });
      close();
      if (action === "password") void checkSession();
      if (action === "here") sessionChanged();
      if (action === "here" && !latest.current.expired) changeDocument("replace", "/sign-in");
      return;
    }

    // The status settles the request. Only an open dialog needs the error detail.
    let message = refusal(response, action);
    record(action, { kind: "refused", message });
    detail.current = controller;
    if (latest.current.expired) return expire();
    if (response.status === 401) {
      if (shouldRedirectOnExpiry()) changeDocument("replace", "/sign-in");
      return;
    }
    setIssue(message);
    if (response.status === 429) return;
    if (action === "reset" || action === "here") message = (await readAuthError(response)).message;
    else if (response.status === 400) {
      const body = await response.json().catch(() => null);
      if (body?.error?.code === "WRONG_CURRENT_PASSWORD")
        message = "The current password is incorrect.";
      if (body?.error?.code === "PASSWORD_UNCHANGED") message = "Choose a different new password.";
    }
    if (!controller.signal.aborted) {
      record(action, { kind: "refused", message });
      setIssue(message);
    }
  }
  function row(key: Action) {
    const { title, hint, label } = actions[key];
    return (
      <Row
        title={title}
        hint={view.expired ? null : hint}
        feedback={
          <p role="status" className="text-accent-foreground empty:hidden">
            {view.rows[key]?.message}
          </p>
        }
      >
        <Button variant="outline" disabled={!ready || view.expired} onClick={() => setAction(key)}>
          {label}
        </Button>
      </Row>
    );
  }

  if (view.expired)
    return (
      <>
        <p id="session-expired-notice" role="alert" tabIndex={-1} ref={alert}>
          Your session ended. Sign in again to continue.{" "}
          <a className="underline" href="/sign-in">
            Sign in
          </a>
        </p>
        {(Object.keys(actions) as Action[]).map(
          (key) => view.rows[key] && <div key={key}>{row(key)}</div>,
        )}
      </>
    );

  return (
    <>
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-2">
        <Panel title="Password" icon="settings">
          {row("password")}
          {row("reset")}
        </Panel>
        <Panel title="Sessions" icon="device">
          {row("here")}
          {row("others")}
        </Panel>
      </div>
      <Dialog
        ref={dialog}
        aria-labelledby="security-title"
        aria-describedby="security-notice"
        onCancel={(event) => {
          event.preventDefault();
          if (!pending) close();
        }}
      >
        {action && (
          <form
            method="post"
            action="/app/settings?tab=security"
            onSubmit={submit}
            className="grid gap-4"
          >
            <h2 className="text-lg font-semibold" id="security-title">
              {actions[action].label}
            </h2>
            <p className="text-sm wrap-anywhere text-muted-foreground" id="security-notice">
              {action === "reset" && <>Send a reset link to {email}? </>}
              {actions[action].notice}
            </p>
            {action === "password" && (
              <>
                <input type="hidden" name="username" autoComplete="username" value={email} />
                {fields.map(([name, label, autocomplete]) => (
                  <div key={name} className="grid gap-2">
                    <Label htmlFor={name}>{label}</Label>
                    <Input
                      id={name}
                      name={name}
                      type="password"
                      autoComplete={autocomplete}
                      required
                      disabled={pending}
                      aria-describedby={name === "newPassword" ? "password-length" : undefined}
                    />
                    {name === "newPassword" && (
                      <p id="password-length" className="text-sm text-muted-foreground">
                        Use 15 to 128 characters.
                      </p>
                    )}
                  </div>
                ))}
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" name="revokeDevices" disabled={pending} />
                  Also disconnect CLI tokens and agent devices
                </label>
              </>
            )}
            <p
              role="alert"
              ref={error}
              tabIndex={-1}
              className="text-sm text-destructive empty:hidden"
            >
              {issue}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" disabled={pending} onClick={close}>
                Cancel
              </Button>
              {pending ? <DialogWorking /> : <Button type="submit">{actions[action].label}</Button>}
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}
