"use client";

import { Button } from "@/components/ui/button";

/**
 * The error boundary UI. It never shows the error message: in production, Next.js replaces the
 * message of a server error, and a client error could contain internal details.
 */
export function ErrorPanel({ retry }: { retry: () => void }) {
  return (
    <div role="alert" className="grid gap-3">
      <h2 className="text-lg font-semibold">Something went wrong</h2>
      <p className="text-sm text-muted-foreground">The page could not be loaded. Try again.</p>
      <div>
        <Button onClick={() => retry()}>Try again</Button>
      </div>
    </div>
  );
}
