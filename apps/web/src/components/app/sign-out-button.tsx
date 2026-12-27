"use client";

import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";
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

  const button = useRef<HTMLButtonElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);

  useLayoutEffect(() => {
    if (!error) return;
    if (document.activeElement === document.body) button.current?.focus({ preventScroll: true });
    alert.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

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
    <>
      <Button
        ref={button}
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
        <p ref={alert} role="alert" className="w-full text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}
