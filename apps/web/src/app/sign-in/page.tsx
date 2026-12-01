import type { Metadata } from "next";
import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";
import { SignInForm } from "@/components/auth/sign-in-form";
import { getPageSession } from "@/lib/page-session";

export const metadata: Metadata = { title: "Sign in · Developer Workspace" };

export default async function SignInPage() {
  const principal = await getPageSession();
  return (
    <AuthPage
      title="Sign in"
      description="Sign in with your email address and password."
      signedIn={principal !== null}
      footer={
        <>
          No account?{" "}
          <Link
            href="/sign-up"
            className="font-medium text-foreground underline underline-offset-4"
          >
            Create account
          </Link>
        </>
      }
    >
      <SignInForm />
    </AuthPage>
  );
}
