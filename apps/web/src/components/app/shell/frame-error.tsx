"use client";

import { SignOutButton } from "@/components/app/sign-out-button";
import { ErrorPanel } from "@/components/error-panel";

export default function FrameError({ retry }: { retry?: () => void }) {
  return (
    <main id="main-content" tabIndex={-1} className="mx-auto grid max-w-5xl gap-6 px-gutter py-7">
      <ErrorPanel retry={retry ?? (() => window.location.reload())} />
      <div className="flex items-center gap-4">
        <a href="/app" className="underline">
          Overview
        </a>
        <SignOutButton>
          <span aria-hidden="true">Sign out</span>
        </SignOutButton>
      </div>
    </main>
  );
}
