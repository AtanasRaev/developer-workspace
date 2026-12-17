"use client";

import { ErrorPanel } from "@/components/error-panel";

/** Catches errors in pages and in nested layouts, for example in the `(app)` layout. */
export default function RootError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col justify-center px-4 py-10"
    >
      <ErrorPanel retry={retry} />
    </main>
  );
}
