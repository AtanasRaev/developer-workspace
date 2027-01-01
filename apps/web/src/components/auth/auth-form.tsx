"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { type AuthPostPath, postAuth } from "@/modules/identity/auth-client";

export const AUTH_ERROR_ID = "auth-form-error";

/** The fixed message when scripts are off. The form works only with JavaScript. */
export const NO_SCRIPT_MESSAGE =
  "This form needs JavaScript. Turn on JavaScript in your browser, then reload the page.";

interface AuthFormProps {
  /** The path of the page that shows the form. It is the target of a native form submission. */
  pagePath:
    | "/sign-in"
    | "/sign-up"
    | "/check-your-email"
    | "/forgot-password"
    | "/reset-password"
    | "/verify-email";
  path: Exclude<AuthPostPath, "/api/auth/sign-out">;
  success: { href: string } | { message: string };
  token?: string;
  fields: readonly string[];
  submitLabel: string;
  pendingLabel: string;
  children: (state: { invalid: boolean; describedBy: string | undefined }) => ReactNode;
}

/**
 * Sends one request at a time. An alert receives focus when the request fails.
 *
 * Without JavaScript (scripts off, or a submission before hydration), the browser submits the
 * form natively. `method="post"` keeps the values out of the URL. The target is the page itself,
 * as a URL-encoded body: Next.js renders the page again and does not read the body (no server
 * action). Thus no account and no session are created (docs/security.md, "Forms without
 * JavaScript").
 */
export function AuthForm({
  pagePath,
  path,
  fields,
  success,
  token,
  submitLabel,
  pendingLabel,
  children,
}: AuthFormProps) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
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
    setNotice("");
    const data = new FormData(event.currentTarget);
    const body: Record<string, string> = {};
    for (const field of fields) {
      const value = data.get(field);
      body[field] = typeof value === "string" ? value : "";
    }
    if (token) body.token = token;
    const result = await postAuth(path, body);
    if (result.ok) {
      setError(null);
      if ("href" in success) {
        router.replace(success.href);
        router.refresh();
        return;
      }
      setNotice(success.message);
    } else {
      setError((previous) => ({
        message: result.message,
        fieldError: result.fieldError,
        attempt: (previous?.attempt ?? 0) + 1,
      }));
    }
    setPending(false);
    busy.current = false;
  }

  return (
    <form
      method="post"
      action={pagePath}
      encType="application/x-www-form-urlencoded"
      onSubmit={onSubmit}
      onInvalid={() => setError(null)}
      onInput={() => {
        setNotice("");
        if (error?.fieldError) setError(null);
      }}
      className="grid gap-4"
      aria-busy={pending}
    >
      <noscript>
        <Alert id="auth-form-no-script">{NO_SCRIPT_MESSAGE}</Alert>
      </noscript>
      {notice ? (
        <p role="status" className="text-sm">
          {notice}
        </p>
      ) : null}
      <fieldset disabled={pending} className="grid min-w-0 gap-4">
        {/* Only errors about the field values mark the fields invalid. The alert is always linked. */}
        {children({
          invalid: error?.fieldError ?? false,
          describedBy: error ? AUTH_ERROR_ID : undefined,
        })}
      </fieldset>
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
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? pendingLabel : submitLabel}
      </Button>
    </form>
  );
}
