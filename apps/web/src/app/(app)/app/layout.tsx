import { Alert } from "@/components/ui/alert";
import type { ReactNode } from "react";
import { AccountMarker, SessionKeepAlive } from "@/components/app/session-keep-alive";
import { requirePageSession } from "@/lib/page-session";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const principal = await requirePageSession({ readOnly: true });
  return (
    <AccountMarker userId={principal.userId} renderId={crypto.randomUUID()}>
      <SessionKeepAlive />
      <noscript>
        <Alert variant="notice">Enable JavaScript to use DevAxis.</Alert>
      </noscript>
      {children}
    </AccountMarker>
  );
}
