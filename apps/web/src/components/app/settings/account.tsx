"use client";
import { confirmDiscard, useLeaveWarning } from "@/components/app/work-history/use-leave-warning";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Avatar, Badge } from "@/components/ui/surfaces";
import { useApiMutation } from "../resource-mutation";
import { useHydrated } from "../use-hydrated";
import { VerifyAccountEmail } from "../verify-account-email";
import { Panel, Row } from "./panels";

function savedName(data: unknown) {
  if (!data || typeof data !== "object" || !("name" in data) || typeof data.name !== "string")
    throw new Error("Missing display name.");
  return data.name;
}

export function Account({
  name,
  email,
  verified,
  createdAt,
}: {
  name: string;
  email: string;
  verified: boolean;
  createdAt: string;
}) {
  const ready = useHydrated();
  const { submit, issue, setIssue, pending, refresh } = useApiMutation(savedName);
  const [saved, setSaved] = useState(name);
  const [draft, setDraft] = useState(name);
  const [message, setMessage] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const badge = useRef<HTMLSpanElement>(null);
  const wasVerified = useRef(verified);
  const wasPending = useRef(false);
  useLayoutEffect(() => {
    if (!wasVerified.current && verified) badge.current?.focus();
    wasVerified.current = verified;
    if (wasPending.current && !pending && document.activeElement === document.body)
      input.current?.focus();
    wasPending.current = pending;
  }, [pending, verified]);
  const dirty = draft !== saved;
  useLeaveWarning(dirty, "Your unsaved display name will be lost.", issue?.kind === "unknown");
  const invalid = dirty && !draft.trim();
  return (
    <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Card className="min-w-0 gap-0 overflow-hidden py-0">
        <div className="relative isolate flex items-center gap-4 bg-accent px-5 py-8">
          <svg
            className="absolute inset-0 -z-10 size-full text-primary opacity-20"
            aria-hidden="true"
            viewBox="0 0 480 120"
            preserveAspectRatio="none"
            fill="none"
            stroke="currentColor"
          >
            {Array.from({ length: 22 }, (_, i) => (
              <path
                key={i}
                d={`M-20 ${20 + i * 6} Q120 ${160 - i * 4} 260 ${70 + i * 3} T510 ${i * 5 - 30}`}
              />
            ))}
          </svg>
          <div className="shrink-0 rounded-full bg-card p-1">
            <Avatar name={saved || email} />
          </div>
          <div className="min-w-0 wrap-anywhere">
            <h2 className="text-xl font-semibold">{saved || "Your account"}</h2>
            <p className="text-sm">{email}</p>
          </div>
        </div>
        <form
          method="post"
          action="/app/settings"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!dirty || invalid || pending) return;
            setMessage("");
            await submit(
              "PATCH",
              "/api/v1/me",
              { name: draft },
              "",
              (value) => {
                setSaved(value);
                setDraft(value);
                setMessage("Display name saved.");
                refresh();
              },
              () => "Use 1 to 200 characters. Remove any control characters.",
            );
          }}
        >
          <div className="grid gap-5 p-5">
            <div className="grid gap-2">
              <Label htmlFor="display-name">Display name</Label>
              <Input
                ref={input}
                id="display-name"
                name="name"
                autoComplete="name"
                value={draft}
                disabled={!ready || pending}
                aria-invalid={invalid || issue?.kind === "invalid"}
                aria-describedby="name-hint name-error"
                onChange={(event) => {
                  setDraft(event.target.value);
                  setIssue(null);
                  setMessage("");
                }}
              />
              <p id="name-hint" className="text-sm text-muted-foreground">
                Your teammates can see this name.
              </p>
              <p id="name-error" role="alert" className="text-sm text-destructive empty:hidden">
                {invalid ? "Enter a display name." : issue?.message}
              </p>
            </div>
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Label htmlFor="account-email">Email address</Label>
                <span ref={badge} tabIndex={-1} role="status">
                  <Badge>{verified ? "Verified" : "Not verified"}</Badge>
                </span>
              </div>
              <Input id="account-email" type="email" autoComplete="email" value={email} readOnly />
              <p className="text-sm text-muted-foreground">Your sign-in email is read-only.</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-5 py-4">
            <p role="status" className="mr-auto text-sm">
              {pending ? "Saving…" : message}
            </p>
            <Button
              variant="outline"
              disabled={!dirty || pending}
              onClick={() => {
                if (
                  dirty &&
                  !confirmDiscard(issue?.kind === "unknown", "Discard your display name changes?")
                )
                  return;
                setDraft(saved);
                setIssue(null);
                input.current?.focus();
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!dirty || invalid || pending}>
              Save changes
            </Button>
          </div>
        </form>
      </Card>
      <div className="grid min-w-0 gap-5">
        <Panel title="Membership" icon="person">
          <div className="flex flex-wrap justify-between gap-2 px-5 py-4">
            <span>Member since</span>
            <time dateTime={createdAt} className="font-medium">
              {createdAt.slice(0, 10)}
            </time>
          </div>
          <Row title="Current session" hint="Manage your password and sessions.">
            <a
              className="text-accent-foreground underline underline-offset-4"
              href="/app/settings?tab=security"
            >
              Manage security
            </a>
          </Row>
        </Panel>
        {!verified && (
          <Card className="min-w-0 px-5 text-sm">
            <VerifyAccountEmail email={email} reloadLabel="Reload account" />
          </Card>
        )}
      </div>
    </div>
  );
}
