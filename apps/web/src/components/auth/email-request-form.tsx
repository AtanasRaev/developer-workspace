"use client";

import { AuthForm } from "./auth-form";
import { FormField } from "./form-field";

export function EmailRequestForm({ verification }: { verification?: boolean }) {
  return (
    <AuthForm
      pagePath={verification ? "/check-your-email" : "/forgot-password"}
      path={verification ? "/api/auth/send-verification-email" : "/api/auth/request-password-reset"}
      success={{
        message: verification
          ? "If this address needs verification, you will receive a verification link."
          : "If an account exists for this address, you will receive a reset link.",
      }}
      fields={["email"]}
      submitLabel={verification ? "Resend verification email" : "Send reset link"}
      pendingLabel="Sending…"
    >
      {({ invalid, describedBy }) => (
        <FormField
          id="email"
          label="Email"
          type="email"
          autoComplete="email"
          invalid={invalid}
          errorId={describedBy}
        />
      )}
    </AuthForm>
  );
}
