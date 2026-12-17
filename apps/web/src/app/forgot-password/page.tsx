import type { Metadata } from "next";
import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";
import { EmailRequestForm } from "@/components/auth/email-request-form";

export const metadata: Metadata = { title: "Forgot password · Developer Workspace" };

export default function ForgotPasswordPage() {
  return (
    <AuthPage
      title="Forgot password"
      description="Enter your email address to request a password reset link."
      signedIn={false}
      footer={
        <Link href="/sign-in" className="underline underline-offset-4">
          Sign in
        </Link>
      }
    >
      <EmailRequestForm />
    </AuthPage>
  );
}
