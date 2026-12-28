import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { Inter } from "next/font/google";
import { headers } from "next/headers";
import { getAuthEnv } from "@/lib/env/server";
import { readAppearance } from "@/lib/security/appearance-cookie";
import { connection } from "next/server";
import { cn } from "@/lib/utils";
import { PageFocus, SkipToMain } from "@/components/page-focus";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });

export const metadata: Metadata = {
  title: "Developer Workspace",
  description: "Projects, time tracking and development activity in one workspace.",
};

/**
 * Every page renders on request. `proxy.ts` sends a Content Security Policy with a new nonce for
 * each request, and Next.js can add the nonce to its scripts only during dynamic rendering. A
 * static page would have scripts without the nonce, and the browser would block them.
 */
export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  await connection();
  const theme = readAppearance(getAuthEnv().BETTER_AUTH_URL, (await headers()).get("cookie"));
  return (
    <html lang="en" data-theme={theme} className={cn("font-sans", inter.variable)}>
      <body className="min-h-dvh antialiased">
        <SkipToMain />
        <PageFocus />
        {children}
      </body>
    </html>
  );
}
