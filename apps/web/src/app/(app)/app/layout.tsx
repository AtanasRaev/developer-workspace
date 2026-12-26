import { Alert } from "@/components/ui/alert";
import type { ReactNode } from "react";
import { SessionKeepAlive } from "@/components/app/session-keep-alive";
import { requirePageSession } from "@/lib/page-session";

export default async function AppLayout({ children }: { children: ReactNode }) {
  await requirePageSession({ readOnly: true });
  return (
    <>
      <SessionKeepAlive />
      <noscript>
        <Alert variant="notice">Enable JavaScript to use DevAxis.</Alert>
      </noscript>
      {children}
    </>
  );
}
