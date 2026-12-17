import type { ReactNode } from "react";
import { GetStartedLink } from "@/components/app/onboarding-preference";
import { OverviewLink } from "@/components/app/overview-link";
import { SendFeedback } from "@/components/app/send-feedback";
import { SessionKeepAlive } from "@/components/app/session-keep-alive";
import { SignOutButton } from "@/components/app/sign-out-button";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getPageMe } from "@/modules/identity/me";

/**
 * The signed-in area. The proxy only checks that a session cookie exists. This layout checks the
 * session on the server and redirects to `/sign-in` when it is not valid.
 */
export default async function AppLayout({ children }: Readonly<{ children: ReactNode }>) {
  const principal = await requirePageSession();
  const me = await withPageErrors(() => getPageMe(principal));
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-border print:hidden">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <OverviewLink className="font-semibold">Developer Workspace</OverviewLink>
            <a
              href="/beta"
              className="rounded border px-1.5 py-0.5 text-xs underline underline-offset-2"
            >
              Beta
            </a>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <span className="max-w-full truncate text-sm text-muted-foreground">
              {me.user.name}
            </span>
            <a href="/app/settings" className="shrink-0 text-sm underline underline-offset-4">
              Account settings
            </a>
            <GetStartedLink />
            <SendFeedback />
            <noscript>
              <p className="text-sm">Enable JavaScript to use Developer Workspace.</p>
            </noscript>
            <SignOutButton />
          </div>
        </div>
      </header>
      <SessionKeepAlive />
      <div className="mx-auto w-full max-w-3xl flex-1 px-4 py-8">{children}</div>
    </div>
  );
}
