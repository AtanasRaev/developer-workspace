"use client";

import { AuthForm } from "@/components/auth/auth-form";
import { FormField } from "@/components/auth/form-field";

const NAME_MAX = 200;

export function SignUpForm() {
  return (
    <AuthForm
      pagePath="/sign-up"
      path="/api/auth/sign-up/email"
      success={{ href: "/check-your-email" }}
      fields={["name", "email"]}
      submitLabel="Create account"
      pendingLabel="Creating account…"
    >
      {(field) => (
        <>
          <FormField
            {...field("name")}
            label="Name"
            type="text"
            autoComplete="name"
            maxLength={NAME_MAX}
          />
          <FormField {...field("email")} label="Email" type="email" autoComplete="email" />
        </>
      )}
    </AuthForm>
  );
}
