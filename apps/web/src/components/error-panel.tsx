"use client";

import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { Button, buttonVariants } from "@/components/ui/button";

/**
 * The error boundary UI. It never shows the error message: in production, Next.js replaces the
 * message of a server error, and a client error could contain internal details. The heading is
 * the `h1` of the page: the boundary replaces the page content, which has the other `h1`.
 */
export function ErrorPanel({ retry }: { retry?: () => void }) {
  return (
    <div role="alert" className="grid gap-3">
      <h1 className="text-lg font-semibold">Something went wrong</h1>
      <p className="text-sm text-muted-foreground">The page could not be loaded. Try again.</p>
      <div>
        {retry ? (
          <Button onClick={() => retry()}>Try again</Button>
        ) : (
          <a
            className={buttonVariants()}
            href=""
            onClick={(event) => {
              if (event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
                return;
              event.preventDefault();
              changeDocument("reload");
            }}
          >
            Try again
          </a>
        )}
      </div>
    </div>
  );
}
