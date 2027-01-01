import type { Metadata } from "next";
import { AuthPage } from "@/components/auth/auth-page";
import { EmailRequestForm } from "@/components/auth/email-request-form";

export const metadata: Metadata = { title: "Check your email · DevAxis" };

export default function CheckYourEmailPage() {
  return (
    <AuthPage
      title="Check your email"
      description="If registration succeeded, use the link in your email to verify your address and set your password. You can request a new link below."
    >
      <EmailRequestForm verification />
    </AuthPage>
  );
}
