"use client";

import { FormField } from "./form-field";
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
      fields={["name", "newPassword"]}
      submitLabel="Set password"
      pendingLabel="Setting password…"
    >
      {({ invalid, describedBy }) => (
        <>
          <FormField
            id="name"
            label="Name"
            type="text"
            autoComplete="name"
            maxLength={200}
            invalid={invalid}
            errorId={describedBy}
          />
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
        </>
      )}
    </AuthForm>
  );
}
