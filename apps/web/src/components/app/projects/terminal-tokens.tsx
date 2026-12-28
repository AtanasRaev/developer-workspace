"use client";

import type { TerminalTokenSummary } from "@devws/contracts";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

const utcTime = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function readIssuedSecret(payload: unknown) {
  // The server validates the response schema. Do not initialize Zod object schemas in the browser,
  // because their runtime compilation probe violates the application's CSP.
  if (typeof payload !== "object" || payload === null || !("data" in payload)) return null;
  const { data } = payload;
  if (
    typeof data !== "object" ||
    data === null ||
    !("id" in data) ||
    typeof data.id !== "string" ||
    !("token" in data) ||
    typeof data.token !== "string"
  ) {
    return null;
  }
  return { id: data.id, token: data.token };
}

export function TerminalTokens({
  apiPath,
  archived,
  tokens,
}: {
  apiPath: string;
  archived: boolean;
  tokens: TerminalTokenSummary[];
}) {
  const router = useRouter();
  const [secret, setSecret] = useState<{ token: string; id: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const alert = useRef<HTMLParagraphElement>(null);
  const secretInput = useRef<HTMLInputElement>(null);
  const operation = useRef<AbortController | null>(null);

  useEffect(() => {
    function clearSecret() {
      operation.current?.abort();
      if (secretInput.current) secretInput.current.value = "";
      setSecret(null);
    }
    window.addEventListener("pagehide", clearSecret);
    return () => {
      window.removeEventListener("pagehide", clearSecret);
      operation.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);

  useEffect(() => {
    if (secret) secretInput.current?.focus();
  }, [secret]);

  async function change(input: { id: string } | { control: boolean } | { purpose: "TASK_READ" }) {
    if (operation.current) return;
    const revoke = "id" in input;
    const controller = new AbortController();
    operation.current = controller;
    setError("");
    setPending(true);
    if (!revoke) setSecret(null);
    try {
      const result = await fetch(revoke ? `${apiPath}/${input.id}` : apiPath, {
        method: revoke ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
        body: revoke ? "{}" : JSON.stringify(input),
      });
      if (!result.ok) throw new Error();
      if (!revoke) {
        const issued = readIssuedSecret(await result.json());
        if (!issued) throw new Error();
        if (!controller.signal.aborted) setSecret(issued);
      } else {
        await result.body?.cancel();
        setSecret((shown) => (shown?.id === input.id ? null : shown));
      }
    } catch {
      if (!controller.signal.aborted) {
        setError(
          "The server did not confirm the change. Check the token list before you try again.",
        );
      }
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) router.refresh();
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="terminal-tokens" aria-busy={pending} className="grid gap-3">
      <h2 id="terminal-tokens" tabIndex={-1} className="font-semibold">
        Terminal tokens
      </h2>
      <a href="/getting-started" className="w-fit text-sm underline underline-offset-4">
        CLI installation and sign-in instructions
      </a>
      <p className="text-sm text-muted-foreground">
        Timer tokens can check timer state and start a timer for this project. A timer control token
        can also pause, resume, and stop with non-billable time. Task read tokens can list and view
        tasks for this project. Tokens expire after 30 days.
      </p>
      <noscript>
        <p className="text-sm">Enable JavaScript to create or revoke a terminal token.</p>
      </noscript>
      {!archived && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={pending} onClick={() => void change({ control: false })}>
            Create terminal token
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => void change({ control: true })}
          >
            Create timer control token
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => void change({ purpose: "TASK_READ" })}
          >
            Create task read token
          </Button>
        </div>
      )}
      {error && (
        <p ref={alert} role="alert" tabIndex={-1} className="text-sm">
          {error}
        </p>
      )}
      {secret && !tokens.some((token) => token.id === secret.id && token.revokedAt) && (
        <div className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
          <label htmlFor="new-terminal-token" className="text-sm font-medium">
            New terminal token
          </label>
          <p id="terminal-token-hint" className="text-sm">
            Copy it into the terminal prompt. You can only see it now.
          </p>
          <input
            ref={secretInput}
            id="new-terminal-token"
            type="text"
            value={secret.token}
            aria-describedby="terminal-token-hint"
            autoComplete="off"
            spellCheck={false}
            readOnly
            className="min-w-0 rounded-lg border border-input px-2 py-1 font-mono text-sm"
          />
          <Button type="button" variant="outline" className="w-fit" onClick={() => setSecret(null)}>
            Hide token
          </Button>
        </div>
      )}
      {tokens.length === 0 ? (
        <p className="text-sm text-muted-foreground">No terminal tokens.</p>
      ) : (
        <ul aria-label="Terminal token list" className="grid gap-2">
          {tokens.map((token) => (
            <li
              key={token.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border p-3 text-sm"
            >
              <div>
                <p>Token {token.id.slice(0, 8)}</p>
                <p>
                  {token.purpose === "TASK_READ"
                    ? "Task read"
                    : token.control
                      ? "Timer control"
                      : "Read and start"}
                </p>
                <p>
                  Created{" "}
                  <time dateTime={token.createdAt}>
                    {utcTime.format(new Date(token.createdAt))} UTC
                  </time>
                </p>
                <p>
                  Expires{" "}
                  <time dateTime={token.expiresAt}>
                    {utcTime.format(new Date(token.expiresAt))} UTC
                  </time>
                </p>
              </div>
              {token.revokedAt ? (
                <p>Revoked</p>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => void change({ id: token.id })}
                >
                  Revoke terminal token
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
