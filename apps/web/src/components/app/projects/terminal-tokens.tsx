"use client";

import type { TerminalTokenSummary } from "@devws/contracts";
import { useEffect, useRef, useState } from "react";
import { changeToken, type TokenChange } from "./token-change";
import { Button } from "@/components/ui/button";

const utcTime = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export function TerminalTokens({
  apiPath,
  archived,
  tokens,
  busy,
  beforeChange,
  afterChange,
}: {
  apiPath: string;
  archived: boolean;
  tokens: TerminalTokenSummary[];
  busy: boolean;
  beforeChange: () => Promise<boolean>;
  afterChange: (summary?: TerminalTokenSummary) => void;
}) {
  const [secret, setSecret] = useState<{ token: string; id: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [revoked, setRevoked] = useState<string>();
  const [error, setError] = useState("");
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (revoked) status.current?.focus();
  }, [revoked]);
  const alert = useRef<HTMLParagraphElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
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

  async function change(input: TokenChange, trigger?: HTMLButtonElement) {
    if (trigger) opener.current = trigger;
    if (operation.current) return;
    const revoke = "id" in input;
    const controller = new AbortController();
    operation.current = controller;
    setError("");
    setRevoked(undefined);
    setPending(true);
    if (!revoke) setSecret(null);
    if (!(await beforeChange())) {
      operation.current = null;
      setPending(false);
      return;
    }
    const result = await changeToken(apiPath, input, controller.signal);
    afterChange("summary" in result ? result.summary : undefined);
    operation.current = null;
    setPending(false);
    if (controller.signal.aborted) return;
    if (result.kind === "issued") setSecret({ id: result.summary.id, token: result.token });
    else if (result.kind === "revoked" && revoke) {
      setRevoked(input.id);
      setSecret((shown) => (shown?.id === input.id ? null : shown));
    } else
      setError(
        (revoke ? "Token " + input.id.slice(0, 8) + ". " : "Terminal token. ") +
          (result.kind === "refused"
            ? "The server refused the change."
            : "The server did not confirm the change. Check the token list before you try again."),
      );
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
          <Button
            type="button"
            disabled={busy || pending}
            onClick={(e) => e.detail < 2 && void change({ control: false }, e.currentTarget)}
          >
            Create terminal token
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy || pending}
            onClick={(e) => e.detail < 2 && void change({ control: true }, e.currentTarget)}
          >
            Create timer control token
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy || pending}
            onClick={(e) => e.detail < 2 && void change({ purpose: "TASK_READ" }, e.currentTarget)}
          >
            Create task read token
          </Button>
        </div>
      )}
      {revoked && (
        <p role="status" tabIndex={-1} ref={status}>
          Token {revoked.slice(0, 8)} revoked.
        </p>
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
          <Button
            type="button"
            variant="outline"
            className="w-fit"
            onClick={() => {
              setSecret(null);
              opener.current?.focus();
            }}
          >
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
                  disabled={busy || pending}
                  onClick={(e) => e.detail < 2 && void change({ id: token.id })}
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
