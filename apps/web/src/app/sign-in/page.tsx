import type { Metadata } from "next";
import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";
import { SignInForm } from "@/components/auth/sign-in-form";
import { getPageSession } from "@/lib/page-session";

export const metadata: Metadata = { title: "Sign in · Developer Workspace" };

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ reset?: string }>;
}) {
  const principal = await getPageSession();
  const reset = (await searchParams).reset === "success";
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
      {reset ? (
        <p role="status" className="text-sm">
          Password reset. Sign in with your new password.
        </p>
      ) : null}
      <SignInForm />
      <Link href="/forgot-password" className="text-sm underline underline-offset-4">
        Forgot password?
      </Link>
      <Link href="/check-your-email" className="text-sm underline underline-offset-4">
        Resend verification email
      </Link>
    </AuthPage>
  );
}
