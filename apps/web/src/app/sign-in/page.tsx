import type { Metadata } from "next";
import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";
import { SignInForm } from "@/components/auth/sign-in-form";
import { getPageSession } from "@/lib/page-session";

export const metadata: Metadata = { title: "Sign in · DevAxis" };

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
      description="Enter your email address and password."
      signedIn={principal !== null}
      footer={
        <>
          No account?{" "}
          <Link href="/sign-up" className="auth-link">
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
      <div className="flex flex-wrap justify-between gap-3">
        <Link href="/forgot-password" className="auth-link">
          Forgot password?
        </Link>
        <Link href="/check-your-email" className="auth-link">
          Resend verification email
        </Link>
      </div>
    </AuthPage>
  );
}
