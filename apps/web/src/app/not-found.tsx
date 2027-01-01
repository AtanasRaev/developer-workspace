import { NotFoundTitle } from "@/components/not-found-title";
import type { Metadata } from "next";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = {
  title: "Page not found · DevAxis",
};

/**
 * The 404 page for unknown URLs and for `notFound()`. It uses Tailwind classes only. The default
 * Next.js 404 page uses inline styles, which the Content Security Policy blocks.
 */
export default function NotFound() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col justify-center gap-4 px-4 py-10"
    >
      <NotFoundTitle />
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p className="text-sm text-muted-foreground">This page does not exist.</p>
      <div>
        <Link href="/" className={buttonVariants({ size: "lg" })}>
          Go to the start page
        </Link>
      </div>
    </main>
  );
}
