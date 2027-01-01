import type { Metadata } from "next";
import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";
import { SignUpForm } from "@/components/auth/sign-up-form";
import { getPageSession } from "@/lib/page-session";

export const metadata: Metadata = { title: "Create account · DevAxis" };

export default async function SignUpPage() {
  const principal = await getPageSession();
  return (
    <AuthPage
      title="Create account"
      description="Use an approved email address. Open the link in your email to set your password."
      signedIn={principal !== null}
      footer={
        <>
          Have an account?{" "}
          <Link href="/sign-in" className="auth-link">
            Sign in
          </Link>
        </>
      }
    >
      <SignUpForm />
    </AuthPage>
  );
}
