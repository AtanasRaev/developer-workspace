import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";
import { buttonVariants } from "@/components/ui/button";
import { getPageSession } from "@/lib/page-session";

export default async function HomePage() {
  const principal = await getPageSession();
  return (
    <AuthPage
      variant="home"
      title="DevAxis"
      description="Manage projects, organize tasks and track your time in one workspace."
      signedIn={principal !== null}
      footer={
        <nav className="flex flex-wrap justify-center gap-x-6 gap-y-3">
          <a href="/getting-started" className="auth-link">
            Get started
          </a>
          <Link href="/beta" className="auth-link">
            Beta notice
          </Link>
        </nav>
      }
    >
      <Link href="/sign-in" className={buttonVariants({ size: "lg" })}>
        Sign in
      </Link>
      <Link href="/sign-up" className={buttonVariants({ size: "lg", variant: "outline" })}>
        Create account
      </Link>
    </AuthPage>
  );
}
