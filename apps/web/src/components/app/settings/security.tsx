"use client";
import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { readAuthError } from "@/modules/identity/auth-errors";
import { SESSION_EXPIRED } from "../session-keep-alive";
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

export function Security({ email }: { email: string }) {
  const ready = useHydrated();
  const dialog = useRef<HTMLDialogElement>(null);
  const error = useRef<HTMLParagraphElement>(null);
  const [action, setAction] = useState<Action>();
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState("");
  const [result, setResult] = useState<Partial<Record<Action, string>>>({});
  const [expired, setExpired] = useState(false);
  const changing = useRef(false);
  const changed = !!result.password;

  useLayoutEffect(() => {
    if (action) dialog.current?.showModal();
  }, [action]);
  useLayoutEffect(() => {
    if (issue && !pending) error.current?.focus();
  }, [issue, pending]);
  useLayoutEffect(() => {
    // A request from the frame can finish after the password response.
    function onExpired(event: Event) {
      if (!changed && !changing.current) return;
      event.preventDefault();
      setExpired(true);
    }
    window.addEventListener(SESSION_EXPIRED, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED, onExpired);
  }, [changed]);

  function close() {
    dialog.current?.close();
    setAction(undefined);
    setIssue("");
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || pending) return;
    const form = event.currentTarget;
    let body: object | undefined;
    if (action === "password") {
      const data = new FormData(form);
      const currentPassword = String(data.get("currentPassword"));
      const newPassword = String(data.get("newPassword"));
      if (newPassword.length < 15 || newPassword.length > 128)
        return setIssue("Use 15 to 128 characters for the new password.");
      if (newPassword !== data.get("repeat")) return setIssue("The new passwords do not match.");
      body = { currentPassword, newPassword, revokeDevices: data.has("revokeDevices") };
      changing.current = true;
    } else if (action === "reset") body = { email };
    else if (action === "here") body = {};
    setPending(true);
    setIssue("");
    try {
      const response = await fetch(actions[action].path, {
        method: "POST",
        ...(body && {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      });
      if (response.status === 401) {
        setExpired(true);
        close();
        return;
      }
      if (!response.ok) {
        setIssue(await refusal(response, action));
        return;
      }
      if (action === "here") {
        window.location.replace("/sign-in");
        return;
      }
      if (action === "password") {
        form.reset();
        // A failed session check cannot undo a confirmed password change.
        const session = await fetch("/api/v1/me", { cache: "no-store" }).catch(() => null);
        if (session?.status === 401) setExpired(true);
        setResult({
          password:
            session?.ok || session?.status === 401
              ? "Password changed."
              : "Password changed. We could not check this session. Use your new password to sign in again.",
        });
      } else {
        setResult((previous) => ({
          ...previous,
          [action]:
            action === "reset"
              ? "Reset link requested. Check your inbox."
              : "Other sessions signed out.",
        }));
      }
      close();
    } catch {
      setIssue(
        action === "password"
          ? "We could not confirm the change. If you need to sign in again, try your new password."
          : "We could not confirm the request. Check your connection and try again.",
      );
    } finally {
      changing.current = false;
      setPending(false);
    }
  }
  function row(key: Action) {
    const { title, hint, label } = actions[key];
    return (
      <Row
        title={title}
        hint={hint}
        feedback={
          <p role="status" className="text-accent-foreground empty:hidden">
            {!expired && result[key]}
          </p>
        }
      >
        <Button variant="outline" disabled={!ready || expired} onClick={() => setAction(key)}>
          {label}
        </Button>
      </Row>
    );
  }

  return (
    <>
      {expired && (
        <p role="alert" tabIndex={-1} ref={(node) => node?.focus()}>
          {changed ? "Password changed. Sign in with your new password." : "Your session ended."}{" "}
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
