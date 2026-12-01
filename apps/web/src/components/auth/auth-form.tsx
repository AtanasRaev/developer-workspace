"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { type AuthPostPath, postAuth } from "@/modules/identity/auth-client";

export const AUTH_ERROR_ID = "auth-form-error";

interface AuthFormProps {
  path: Extract<AuthPostPath, "/api/auth/sign-up/email" | "/api/auth/sign-in/email">;
  fields: readonly string[];
  submitLabel: string;
  pendingLabel: string;
  children: (state: { invalid: boolean; describedBy: string | undefined }) => ReactNode;
}

/**
 * The shared sign-in and sign-up form logic: one request at a time, a pending state, fixed error
 * messages in an alert that gets the focus, and a navigation to `/app` after success. `/app` is
 * rendered on request, so the server layout reads the new session cookie.
 */
export function AuthForm({ path, fields, submitLabel, pendingLabel, children }: AuthFormProps) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{
    message: string;
    fieldError: boolean;
    attempt: number;
  } | null>(null);
  const busy = useRef(false);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    const data = new FormData(event.currentTarget);
    const body: Record<string, string> = {};
    for (const field of fields) {
      const value = data.get(field);
      body[field] = typeof value === "string" ? value : "";
    }
    const result = await postAuth(path, body);
    if (result.ok) {
      // Keep the pending state until the navigation replaces the page.
      router.replace("/app");
      router.refresh();
      return;
    }
    setError((previous) => ({
      message: result.message,
      fieldError: result.fieldError,
      attempt: (previous?.attempt ?? 0) + 1,
    }));
    setPending(false);
    busy.current = false;
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4" aria-busy={pending}>
      {error ? (
        <Alert
          id={AUTH_ERROR_ID}
          ref={errorRef}
          role="alert"
          tabIndex={-1}
          variant="destructive"
          className="outline-none focus-visible:ring-3 focus-visible:ring-ring"
        >
          {error.message}
        </Alert>
      ) : null}
      <fieldset disabled={pending} className="grid gap-4">
        {/* Only errors about the field values mark the fields invalid. The alert is always linked. */}
        {children({
          invalid: error?.fieldError ?? false,
          describedBy: error ? AUTH_ERROR_ID : undefined,
        })}
      </fieldset>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? pendingLabel : submitLabel}
      </Button>
    </form>
  );
}
