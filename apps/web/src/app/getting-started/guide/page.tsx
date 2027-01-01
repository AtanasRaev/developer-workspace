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
          Select{" "}
          <Link href="/sign-up" className="auth-link">
            Create account
          </Link>
          . Enter your name and email address. Select <strong>Create account</strong>.
        </li>
        <li>
          Open the latest verification link in your email. Enter your name and a password of 15 to
          128 characters. Select <strong>Set password</strong>.
        </li>
        <li>
          Select <strong>Sign in</strong>. Enter your email address and password. Select{" "}
          <strong>Sign in</strong>.
        </li>
        <li>
          In <strong>Get started</strong>, select <strong>Enter a project name</strong>. Enter a
          name in <strong>Project name</strong>. Select <strong>Create project</strong>.
        </li>
        <li>
          Select <strong>Open project</strong>. Select <strong>Tasks</strong>. Select{" "}
          <strong>New task</strong>. Enter a <strong>Title</strong>. Select a <strong>Type</strong>.
          Select <strong>Create task</strong>.
        </li>
        <li>
          Use the browser’s Back button to return to the project. Select <strong>Time</strong>.
          Under <strong>Your timer</strong>, select your project in <strong>Timer project</strong>.
        </li>
        <li>
          Select <strong>Start timer</strong>. Work for at least one second. Select{" "}
          <strong>Stop</strong> to save the entry.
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
