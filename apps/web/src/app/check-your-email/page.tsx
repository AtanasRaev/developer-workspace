import type { Metadata } from "next";
import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";
import { EmailRequestForm } from "@/components/auth/email-request-form";

export const metadata: Metadata = { title: "Check your email · Developer Workspace" };

export default function CheckYourEmailPage() {
  return (
    <AuthPage
      title="Check your email"
      description="If registration succeeded, use the link in your email to verify your address and set your password. You can request a new link below."
      signedIn={false}
      footer={
        <Link href="/sign-in" className="underline underline-offset-4">
          Sign in
        </Link>
      }
    >
      <EmailRequestForm verification />
    </AuthPage>
  );
}
