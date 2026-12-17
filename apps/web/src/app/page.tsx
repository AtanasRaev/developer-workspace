import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { getPageSession } from "@/lib/page-session";

export default async function HomePage() {
  const principal = await getPageSession();
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col justify-center gap-6 px-4 py-10"
    >
      <div className="grid gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Developer Workspace</h1>
        <p className="text-muted-foreground">
          One workspace for your projects, tasks, time tracking and development activity. Product
          features are not available yet.
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        {principal ? (
          <Link href="/app" className={buttonVariants({ size: "lg" })}>
            Go to app
          </Link>
        ) : (
          <>
            <Link href="/sign-in" className={buttonVariants({ size: "lg" })}>
              Sign in
            </Link>
            <Link href="/sign-up" className={buttonVariants({ size: "lg", variant: "outline" })}>
              Create account
            </Link>
          </>
        )}
      </div>
    </main>
  );
}
