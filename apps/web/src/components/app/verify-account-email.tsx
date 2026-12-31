"use client";

import { type FormEvent, useLayoutEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useLeaveWarning } from "./work-history/use-leave-warning";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "./resource-mutation";

const path = "/api/v1/account/email-verification";

function readStatus(value: unknown) {
  if (
    typeof value !== "object" ||
    value === null ||
    !("status" in value) ||
    (value.status !== "sent" && value.status !== "verified")
  ) {
    throw new Error("Missing email verification status.");
  }
  return value.status;
}

export function VerifyAccountEmail({
  email,
  reloadLabel = "Reload invitations",
}: {
  email: string;
  reloadLabel?: string;
}) {
  const router = useRouter();
  const [checking, startCheck] = useTransition();
  const {
    issue,
    setIssue,
    pending: saving,
    refresh,
    submit,
  } = useApiMutation(readStatus, {
    unknownMessage: "Verification was not confirmed. Check the code or request a new one.",
  });
  const pending = saving || checking;
  const [message, setMessage] = useState("");

  const [typed, setTyped] = useState(false);
  useLeaveWarning(typed, "Your verification code will be lost.");
  const code = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (message && !pending && document.activeElement === document.body) code.current?.focus();
  }, [message, pending]);

  async function sendCode() {
    setMessage("");
    const failure = await submit(
      "POST",
      path,
      { action: "request" },
      "",
      () => setMessage("Code sent. Check your inbox. The code expires in 15 minutes."),
      (status) =>
        status === 409
          ? "Wait one minute before you request a new code. If your email is verified, reload this page."
          : undefined,
    );
    if (failure === "unknown") {
      setIssue({
        kind: "unknown",
        message:
          "Delivery was not confirmed. Check your inbox. You can request a new code after one minute.",
      });
    }
  }

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const value = new FormData(form).get("code");
    if (typeof value !== "string") return;
    setMessage("");
    const failure = await submit(
      "POST",
      path,
      { action: "confirm", code: value.trim() },
      "",
      () => {
        form.reset();
        setTyped(false);
        refresh();
      },
      () => "This code is invalid or expired. Check the code or request a new one.",
    );
    // Both the inbox and Account read the verification status on the server.
    // A verified account replaces this form and removes its leave warning.
    if (failure === "unknown") startCheck(() => router.refresh());
  }

  return (
    <section className="grid gap-3">
      <h2 className="font-semibold">Verify your email</h2>
      <p className="wrap-anywhere">Verify {email} before you can receive Team invitations.</p>
      <noscript>
        <p>{SAVE_NO_SCRIPT}</p>
      </noscript>
      <Button type="button" className="w-fit" onClick={sendCode} disabled={pending}>
        Send verification code
      </Button>
      <p role="status">{message}</p>
      <form method="post" action="/app" onSubmit={verifyCode} className="grid gap-3">
        <Label htmlFor="email-verification-code">Verification code</Label>
        <Input
          ref={code}
          onChange={(event) => setTyped(!!event.target.value)}
          id="email-verification-code"
          name="code"
          autoComplete="one-time-code"
          spellCheck={false}
          required
          maxLength={34}
          disabled={pending}
        />
        <Button type="submit" className="w-fit" disabled={pending}>
          Verify email
        </Button>
      </form>
      <MutationFeedback
        issue={checking ? null : issue}
        pending={pending}
        reloadLabel={reloadLabel}
        onReload={() => refresh()}
        reloadOnUnknown
      />
    </section>
  );
}
