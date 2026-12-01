import type { Metadata } from "next";
import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";
import { SignUpForm } from "@/components/auth/sign-up-form";
import { getPageSession } from "@/lib/page-session";

export const metadata: Metadata = { title: "Create account · Developer Workspace" };

export default async function SignUpPage() {
  const principal = await getPageSession();
  return (
    <AuthPage
      title="Create account"
      description="Registration is open only to allowed email addresses."
      signedIn={principal !== null}
      footer={
        <>
          Have an account?{" "}
          <Link
            href="/sign-in"
            className="font-medium text-foreground underline underline-offset-4"
          >
            Sign in
          </Link>
        </>
      }
    >
      <SignUpForm />
    </AuthPage>
  );
}
