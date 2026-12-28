"use client";
import { type FormEvent, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { readAuthError } from "@/modules/identity/auth-errors";
import { SESSION_EXPIRED, shouldRedirectOnExpiry } from "../session-keep-alive";
import { useHydrated } from "../use-hydrated";
import { Panel, Row } from "./panels";

const actions = {
  password: {
    title: "Change password",
    label: "Change password",
    hint: "Use your current password to set a new one.",
    notice: "All other sessions end. This browser stays signed in. All open reset links expire.",
    path: "/api/v1/account/password",
  },
  reset: {
    title: "Password reset",
    label: "Send reset link",
    hint: "Completing a reset signs you out everywhere and revokes CLI tokens and AI agent device enrollments.",
    notice:
      "Requesting the link changes nothing. After a reset, you must create new CLI tokens and enroll your agent devices again.",
    path: "/api/auth/request-password-reset",
  },
  here: {
    title: "This session",
    label: "Sign out here",
    hint: "Your other sessions stay active.",
    notice: "You will need to sign in again in this browser.",
    path: "/api/auth/sign-out",
  },
  others: {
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

async function refusal(response: Response, action: Action) {
  if (action === "reset" || action === "here") return (await readAuthError(response)).message;
  if (response.status === 429) return "Too many attempts. Wait one minute and try again.";
  if (response.status === 400) {
    const body = await response.json().catch(() => null);
    if (body?.error?.code === "WRONG_CURRENT_PASSWORD") return "The current password is incorrect.";
    if (body?.error?.code === "PASSWORD_UNCHANGED") return "Choose a different new password.";
  }
  return "The server did not confirm the change. Try again.";
}

type PasswordState = {
  phase: "idle" | "pending" | "pending-expired" | "ended";
  confirmed: boolean;
};
type PasswordOutcome =
  | { kind: "confirmed" }
  | { kind: "refused"; message: string }
  | { kind: "ended" }
  | { kind: "unknown" };

async function passwordOutcome(response: Response | null): Promise<PasswordOutcome> {
  if (!response || response.status >= 500) return { kind: "unknown" };
  if (response.status === 200) return { kind: "confirmed" };
  if (response.status === 401) return { kind: "ended" };
  return { kind: "refused", message: await refusal(response, "password") };
}

export function Security({ email }: { email: string }) {
  const ready = useHydrated();
  const dialog = useRef<HTMLDialogElement>(null);
  const error = useRef<HTMLParagraphElement>(null);
  const [action, setAction] = useState<Action>();
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState("");
  const [result, setResult] = useState<Partial<Record<Action, string>>>({});
  const [notice, setNotice] = useState("");
  const alert = useRef<HTMLParagraphElement>(null);
  // Frame requests can finish between a response and the next render.
  // Keep the session history independent of the visible row messages.
  const password = useRef<PasswordState>({ phase: "idle", confirmed: false });

  useLayoutEffect(() => {
    if (action) dialog.current?.showModal();
  }, [action]);
  useLayoutEffect(() => {
    if (issue && !pending) error.current?.focus();
  }, [issue, pending]);
  useLayoutEffect(() => {
    if (notice) alert.current?.focus();
  }, [notice]);

  function close() {
    dialog.current?.querySelector("form")?.reset();
    dialog.current?.close();
    setAction(undefined);
    setIssue("");
  }

  function endSession(message?: string) {
    const state = password.current;
    if (state.phase === "ended") {
      // The workspace switch can open again. Let the sidebar close first.
      queueMicrotask(() => alert.current?.focus());
      return;
    }
    state.phase = "ended";
    close();
    setNotice(
      message ??
        (state.confirmed
          ? "Password changed. Sign in with your new password."
          : "Your session ended."),
    );
  }

  const onExpired = useEffectEvent((event: Event) => {
    const state = password.current;
    if (state.phase === "idle" && !state.confirmed) return;
    event.preventDefault();
    if (state.phase === "pending" || state.phase === "pending-expired") {
      state.phase = "pending-expired";
      dialog.current?.querySelector("form")?.reset();
      return;
    }
    endSession();
  });
  useLayoutEffect(() => {
    window.addEventListener(SESSION_EXPIRED, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED, onExpired);
  }, []);

  async function checkSession(attempt: PasswordState) {
    const session = await fetch("/api/v1/me", {
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (session?.status === 401) {
      shouldRedirectOnExpiry();
    } else if (!session?.ok && password.current === attempt && attempt.phase === "idle") {
      setResult((previous) => ({
        ...previous,
        password:
          "Password changed. We could not check this session. Use your new password to sign in again.",
      }));
    }
  }

  function finishPassword(outcome: PasswordOutcome) {
    const state = password.current;
    const expired = state.phase === "pending-expired";
    state.phase = "idle";
    switch (outcome.kind) {
      case "confirmed":
        state.confirmed = true;
        if (expired) endSession();
        else {
          close();
          setResult((previous) => ({ ...previous, password: "Password changed." }));
        }
        void checkSession(state);
        break;
      case "ended":
        endSession();
        break;
      case "refused":
        if (expired) {
          close();
          state.phase = "ended";
          window.location.replace("/sign-in");
        } else setIssue(outcome.message);
        break;
      case "unknown":
        if (expired)
          endSession(
            "We could not confirm the change. Try your new password first, then your old password.",
          );
        else
          setIssue(
            "We could not confirm the change. If you need to sign in again, try your new password.",
          );
        break;
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || pending) return;
    setResult((previous) => ({ ...previous, [action]: undefined }));
    const form = event.currentTarget;
    let body: object | undefined;
    if (action === "password") {
      password.current = { phase: "idle", confirmed: password.current.confirmed };
      const data = new FormData(form);
      const currentPassword = String(data.get("currentPassword"));
      const newPassword = String(data.get("newPassword"));
      if (newPassword.length < 15 || newPassword.length > 128)
        return setIssue("Use 15 to 128 characters for the new password.");
      if (newPassword !== data.get("repeat")) return setIssue("The new passwords do not match.");
      body = { currentPassword, newPassword, revokeDevices: data.has("revokeDevices") };
      password.current.phase = "pending";
    } else if (action === "reset") body = { email };
    else if (action === "here") body = {};
    setPending(true);
    setIssue("");
    const response = await fetch(actions[action].path, {
      method: "POST",
      ...(body && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    }).catch(() => null);
    if (action === "password") {
      finishPassword(await passwordOutcome(response));
    } else if (!response) {
      setIssue("We could not confirm the request. Check your connection and try again.");
    } else if (response.status === 401) {
      endSession();
    } else if (!response.ok) {
      setIssue(await refusal(response, action));
    } else if (action === "here") {
      window.location.replace("/sign-in");
    } else {
      setResult((previous) => ({
        ...previous,
        [action]:
          action === "reset"
            ? "Reset link requested. Check your inbox."
            : "Other sessions signed out.",
      }));
      close();
    }
    setPending(false);
  }
  function row(key: Action) {
    const { title, hint, label } = actions[key];
    return (
      <Row
        title={title}
        hint={hint}
        feedback={
          <p role="status" className="text-accent-foreground empty:hidden">
            {!notice && result[key]}
          </p>
        }
      >
        <Button variant="outline" disabled={!ready || !!notice} onClick={() => setAction(key)}>
          {label}
        </Button>
      </Row>
    );
  }

  return (
    <>
      {notice && (
        <p role="alert" tabIndex={-1} ref={alert}>
          {notice}{" "}
          <a className="underline" href="/sign-in">
            Sign in
          </a>
        </p>
      )}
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
              <Button type="submit" disabled={pending}>
                {pending ? "Working…" : actions[action].label}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}
