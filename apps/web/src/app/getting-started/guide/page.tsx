import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Get started · Developer Workspace" };

export default function GettingStartedGuide() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto grid w-full max-w-2xl gap-6 px-4 py-10"
    >
      <Link href="/" className="w-fit underline underline-offset-4">
        Developer Workspace
      </Link>
      <h1 className="text-2xl font-semibold">Get started</h1>
      <section className="grid gap-2">
        <h2 className="text-xl font-semibold">Set up your account</h2>
        <p>
          Register with your name and email address. Open the link in your email to set a password.
        </p>
        <Link href="/sign-up" className="w-fit underline underline-offset-4">
          Create account
        </Link>
      </section>
      <section className="grid gap-2">
        <h2 className="text-xl font-semibold">Start work</h2>
        <ol className="list-decimal space-y-1 pl-6">
          <li>Sign in and open your Personal workspace from the checklist.</li>
          <li>Create a project and add a task.</li>
          <li>Open Time in your project. Select Start timer.</li>
          <li>Select Stop timer to save the time.</li>
        </ol>
        <Link href="/app" className="w-fit underline underline-offset-4">
          Open overview
        </Link>
      </section>
      <a href="/getting-started?format=text" className="w-fit underline underline-offset-4">
        Full guide for Docker Compose, the CLI, and connections (plain text)
      </a>
    </main>
  );
}
