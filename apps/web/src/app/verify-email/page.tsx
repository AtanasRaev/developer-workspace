import type { Metadata } from "next";
import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";
import { VerifyEmailForm } from "@/components/auth/verify-email-form";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Set password · Developer Workspace",
  referrer: "no-referrer",
};

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ result?: string }>;
}) {
  const verified = (await searchParams).result === "success";
  return (
    <AuthPage
      title={verified ? "Email verified" : "Set password"}
      description={
        verified
          ? "You can now sign in."
          : "Set your name and password to verify your email and activate your account."
      }
      signedIn={false}
      footer={null}
    >
      {verified ? (
        <Link href="/sign-in" className={buttonVariants({ size: "lg" })}>
          Sign in
        </Link>
      ) : (
        <>
          <VerifyEmailForm />
          <Link href="/check-your-email" className="text-sm underline underline-offset-4">
            Request a new link
          </Link>
        </>
      )}
    </AuthPage>
  );
}
