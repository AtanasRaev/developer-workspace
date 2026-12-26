import { AppFrame } from "@/components/app/shell/app-frame";
import { requireAdminPage } from "./require-admin-page";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Platform administration · DevAxis" };

export default async function AdminLayout({ children }: { children: ReactNode }) {
  await requireAdminPage();
  return <AppFrame>{children}</AppFrame>;
}
