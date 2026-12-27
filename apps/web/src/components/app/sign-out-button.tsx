"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { postAuth } from "@/modules/identity/auth-client";

const subscribeToHydration = () => () => {};

/** Signs out with `POST /api/auth/sign-out`, then goes to `/sign-in`. */
export function SignOutButton({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const ready = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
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
    setError(result.message);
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
