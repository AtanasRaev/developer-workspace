"use client";

import { AuthForm } from "@/components/auth/auth-form";
import { FormField } from "@/components/auth/form-field";

/** The server rules: 15 to 128 characters (docs/security.md). The server stays the source of truth. */
const PASSWORD_MIN = 15;
const PASSWORD_MAX = 128;
/**
 * A client-only limit for the name field. The server and the database have no name limit. The
 * limit only stops a very long value in the form (docs/frontend.md).
 */
const NAME_MAX = 200;

export function SignUpForm() {
  return (
    <AuthForm
      pagePath="/sign-up"
      path="/api/auth/sign-up/email"
      success={{ href: "/check-your-email" }}
      fields={["name", "email", "password"]}
      submitLabel="Create account"
      pendingLabel="Creating account…"
    >
      {({ invalid, describedBy }) => (
        <>
          <FormField
            id="name"
            label="Name"
            type="text"
            autoComplete="name"
            maxLength={NAME_MAX}
            invalid={invalid}
            errorId={describedBy}
          />
          <FormField
            id="email"
            label="Email"
            type="email"
            autoComplete="email"
            invalid={invalid}
            errorId={describedBy}
          />
          <FormField
            id="password"
            label="Password"
            type="password"
            autoComplete="new-password"
            minLength={PASSWORD_MIN}
            maxLength={PASSWORD_MAX}
            hint={`Use ${PASSWORD_MIN} to ${PASSWORD_MAX} characters.`}
            invalid={invalid}
            errorId={describedBy}
          />
        </>
      )}
    </AuthForm>
  );
}
