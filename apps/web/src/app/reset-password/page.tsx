import type { Metadata } from "next";
import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";

export const metadata: Metadata = {
  title: "Reset password · Developer Workspace",
  referrer: "no-referrer",
};

export default function ResetPasswordPage() {
  return (
    <AuthPage
      title="Reset password"
      description="Choose a new password for your account."
      signedIn={false}
      footer={
        <Link href="/sign-in" className="underline underline-offset-4">
          Sign in
        </Link>
      }
    >
      <ResetPasswordForm />
    </AuthPage>
  );
}
