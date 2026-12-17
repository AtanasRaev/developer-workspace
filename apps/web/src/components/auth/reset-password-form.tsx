"use client";

import Link from "next/link";
import { AuthForm } from "./auth-form";
import { FormField } from "./form-field";
import { useMailToken } from "./use-mail-token";

export function ResetPasswordForm() {
  const token = useMailToken();
  if (token === null)
    return <p className="text-sm">Open your reset link in a browser with JavaScript enabled.</p>;
  if (!token) return <p className="text-sm">Open the link from your reset email.</p>;

  return (
    <>
      <AuthForm
        pagePath="/reset-password"
        path="/api/auth/reset-password"
        success={{ href: "/sign-in?reset=success" }}
        token={token}
        fields={["newPassword"]}
        submitLabel="Reset password"
        pendingLabel="Resetting password…"
      >
        {({ invalid, describedBy }) => (
          <FormField
            id="newPassword"
            label="New password"
            type="password"
            autoComplete="new-password"
            minLength={15}
            maxLength={128}
            hint="Use 15 to 128 characters."
            invalid={invalid}
            errorId={describedBy}
          />
        )}
      </AuthForm>
      <Link href="/forgot-password" className="text-sm underline underline-offset-4">
        Request a new link
      </Link>
    </>
  );
}
