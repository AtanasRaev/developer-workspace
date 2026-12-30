"use client";

import { useRouter } from "next/navigation";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { postAuth } from "@/modules/identity/auth-client";
import { GENERIC_AUTH_ERROR } from "@/modules/identity/auth-errors";
import { onWarningsChanged, signOutWarnings } from "./work-history/use-leave-warning";
import { AccessDenied } from "./workspace-access";
import { useHydrated } from "./use-hydrated";

/**
 * Signs out with `POST /api/auth/sign-out`. It goes to `/sign-in` only when the server confirms
 * that the session is gone. After an error the cookie is still there, so a second try works.
 */
export function SignOutButton({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const clearWorkspace = useContext(AccessDenied);
  const [warnings, ask] = useState<string[]>([]);
  const question = warnings.length > 0;
  const stay = useRef<HTMLButtonElement>(null);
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

  useLayoutEffect(() => {
    if (!question) return;
    stay.current?.focus();
    stay.current?.parentElement?.scrollIntoView({ block: "nearest" });
    return onWarningsChanged(() => ask(signOutWarnings()));
  }, [question]);

  async function signOut(confirmed = false) {
    if (pending) return;
    setError(null);
    const current = signOutWarnings();
    if (!confirmed && current.length) {
      ask(current);
      return;
    }
    ask([]);
    setPending(true);
    const result = await postAuth("/api/auth/sign-out");
    if (result.ok) {
      if (confirmed && clearWorkspace) {
        // Unmount the forms and their leave warnings before the document changes.
        clearWorkspace("Signing out…", <p>Signing out…</p>);
        location.replace("/sign-in");
        return;
      }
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
        onClick={() => void signOut()}
        disabled={!ready || pending}
      >
        {children}
        <span className="sidebar-label sr-only">{pending ? "Signing out…" : "Sign out"}</span>
      </Button>
      {question && (
        <div className="grid w-full gap-2 text-sm">
          {warnings.map((warning) => (
            <p role="alert" key={warning}>
              {warning}
            </p>
          ))}
          <Button
            ref={stay}
            variant="outline"
            onClick={() => {
              ask([]);
              button.current?.focus();
            }}
          >
            Stay
          </Button>
          <Button onClick={() => void signOut(true)}>Sign out anyway</Button>
        </div>
      )}
      {error ? (
        <p ref={alert} role="alert" className="w-full text-xs wrap-anywhere text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}
