"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { postAuth } from "@/modules/identity/auth-client";
import { GENERIC_AUTH_ERROR } from "@/modules/identity/auth-errors";
import { useHydrated } from "./use-hydrated";

/**
 * Signs out with `POST /api/auth/sign-out`. It goes to `/sign-in` only when the server confirms
 * that the session is gone. After an error the cookie is still there, so a second try works.
 */
export function SignOutButton({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const ready = useHydrated();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signOut() {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await postAuth("/api/auth/sign-out");
    if (result.ok) {
      router.replace("/sign-in");
      router.refresh();
      return;
    }
    setError(
      result.message === GENERIC_AUTH_ERROR
        ? "Could not confirm the sign-out. Try again."
        : result.message,
    );
    setPending(false);
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        className="px-2"
        title="Sign out"
        variant="outline"
        onClick={signOut}
        disabled={!ready || pending}
      >
        {children}
        <span className="sidebar-label sr-only">{pending ? "Signing out…" : "Sign out"}</span>
      </Button>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
