import Link from "next/link";
import type { ReactNode } from "react";
import { SessionKeepAlive } from "@/components/app/session-keep-alive";
import { SignOutButton } from "@/components/app/sign-out-button";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getMe } from "@/modules/identity/me";

/**
 * The signed-in area. The proxy only checks that a session cookie exists. This layout checks the
 * session on the server and redirects to `/sign-in` when it is not valid.
 */
export default async function AppLayout({ children }: Readonly<{ children: ReactNode }>) {
  const principal = await requirePageSession();
  const me = await withPageErrors(() => getMe(principal));
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="border-b border-border">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link href="/app" className="font-semibold">
            Developer Workspace
          </Link>
          <div className="flex min-w-0 items-center gap-3">
            <span className="truncate text-sm text-muted-foreground">{me.user.name}</span>
            <SignOutButton />
          </div>
        </div>
      </header>
      <SessionKeepAlive />
      <div className="mx-auto w-full max-w-3xl flex-1 px-4 py-8">{children}</div>
    </div>
  );
}
