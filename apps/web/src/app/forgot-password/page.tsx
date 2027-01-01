import type { Metadata } from "next";
import { AuthPage } from "@/components/auth/auth-page";
import { EmailRequestForm } from "@/components/auth/email-request-form";

export const metadata: Metadata = { title: "Forgot password · DevAxis" };

export default function ForgotPasswordPage() {
  return (
    <AuthPage
      title="Forgot password"
      description="Enter your email address to request a password reset link."
    >
      <EmailRequestForm />
    </AuthPage>
  );
}
