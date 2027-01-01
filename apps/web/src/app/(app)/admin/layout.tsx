import { AccountMarker } from "@/components/app/session-keep-alive";
import { AppFrame } from "@/components/app/shell/app-frame";
import { requireAdminPage } from "./require-admin-page";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Platform administration · DevAxis" };

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const principal = await requireAdminPage();
  return (
    <AccountMarker userId={principal.userId} renderId={crypto.randomUUID()}>
      <AppFrame>{children}</AppFrame>
    </AccountMarker>
  );
}
