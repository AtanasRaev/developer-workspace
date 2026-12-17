import type { Metadata } from "next";
import { buttonVariants } from "@/components/ui/button";
import { requirePageSession } from "@/lib/page-session";

export const metadata: Metadata = { title: "Account settings · Developer Workspace" };

export default async function AccountSettingsPage() {
  await requirePageSession();
  return (
    <main className="grid gap-6">
      <h1 className="text-2xl font-semibold tracking-tight">Account settings</h1>
      <section aria-labelledby="account-export-heading" className="grid justify-items-start gap-3">
        <h2 id="account-export-heading" className="text-lg font-semibold">
          Export
        </h2>
        <p>
          The ZIP file contains your profile, preferences, sessions, memberships, time entries,
          timers, assigned tasks, CLI token details, and Herdr device details.
        </p>
        <p>The download limit is 4 MB or 20,000 records. The file contains private data.</p>
        <a href="/api/v1/account/export.zip" className={buttonVariants({ variant: "outline" })}>
          Download personal export
        </a>
      </section>
    </main>
  );
}
