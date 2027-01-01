"use client";

import { AuthForm } from "@/components/auth/auth-form";
import { FormField } from "@/components/auth/form-field";

export function SignInForm() {
  return (
    <AuthForm
      pagePath="/sign-in"
      path="/api/auth/sign-in/email"
      success={{ href: "/app" }}
      fields={["email", "password"]}
      submitLabel="Sign in"
      pendingLabel="Signing in…"
    >
      {(field) => (
        <>
          <FormField {...field("email")} label="Email" type="email" autoComplete="email" />
          <FormField
            {...field("password")}
            label="Password"
            type="password"
            autoComplete="current-password"
          />
        </>
      )}
    </AuthForm>
  );
}
