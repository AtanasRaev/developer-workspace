"use client";

import { AuthForm } from "./auth-form";
import { useMailToken } from "./use-mail-token";

export function VerifyEmailForm() {
  const token = useMailToken();
  if (token === null)
    return (
      <p className="text-sm">Open your verification link in a browser with JavaScript enabled.</p>
    );
  if (!token) return <p className="text-sm">Open the link from your verification email.</p>;
  return (
    <AuthForm
      pagePath="/verify-email"
      path="/api/auth/verify-email"
      success={{ href: "/verify-email?result=success" }}
      token={token}
      fields={[]}
      submitLabel="Verify email"
      pendingLabel="Verifying email…"
    >
      {() => null}
    </AuthForm>
  );
}
