import type { Metadata } from "next";
import Link from "next/link";
import { AuthPage } from "@/components/auth/auth-page";

export const metadata: Metadata = { title: "Get started · DevAxis" };

export default function GettingStartedGuide() {
  return (
    <AuthPage
      variant="article"
      title="Get started"
      description="Set up your account and record time on your first project."
    >
      <ol className="list-decimal space-y-3 pl-5 marker:font-semibold marker:text-primary">
        <li>
          <Link href="/sign-up" className="auth-link">
            Create account
          </Link>{" "}
          with your name and email address.
        </li>
        <li>Open the link in your email. Enter your name and set a password.</li>
        <li>Sign in. In your Personal workspace, create a project.</li>
        <li>
          Open <strong>Tasks</strong> in the project. Add a task.
        </li>
        <li>
          Open <strong>Time</strong> in the project. Select <strong>Start timer</strong>.
        </li>
        <li>
          Select <strong>Stop timer</strong> to save the time.
        </li>
      </ol>
      <Link href="/app" className="auth-link">
        Open overview
      </Link>
      <a href="/getting-started?format=text" className="auth-link">
        Full guide for Docker Compose, the CLI, and connections (plain text)
      </a>
    </AuthPage>
  );
}
