import type { Metadata } from "next";
import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";

export const metadata: Metadata = {
  title: "Reset password · DevAxis",
  referrer: "no-referrer",
};

export default function ResetPasswordPage() {
  return (
    <AuthPage title="Reset password" description="Choose a new password for your account.">
      <ResetPasswordForm />
      <Link href="/forgot-password" className="auth-link">
        Request a new link
      </Link>
    </AuthPage>
  );
}
