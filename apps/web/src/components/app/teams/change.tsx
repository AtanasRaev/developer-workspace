"use client";
import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import type { WorkspaceListItem, Pagination } from "@devws/contracts";
import { AccessDenied } from "../workspace-access";
import { directoryReader, isId } from "../directory-read";
import { workspaceDenied } from "../projects/workspace-denied";
import { sendChange } from "../projects/send-change";
import { SavedNotice } from "../finance-feedback";

export const workspaces = "/api/v1/workspaces";
const unavailable =
  "The server did not confirm the change. Check the current details before you try again.";
export const invitationError =
  "Check that this address belongs to an existing account with a verified email, that it has no pending invitation or membership, and that the limit of 50 pending invitations is clear.";
export const changed = "The membership changed. Check the current members before you try again.";

export async function pages<T>(read: ReturnType<typeof directoryReader>, path: string) {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: "100" });
    if (cursor) query.set("cursor", cursor);
    const response = await read(path + "?" + query);
    const page: { data: T[]; pagination: Pagination } = await response.json();
    items.push(...page.data);
    cursor = page.pagination.nextCursor;
  } while (cursor);
  return items;
}

export function useTeamChanges(userId: string, refreshOnFocus = true) {
  const deny = useContext(AccessDenied);
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ text: string }>();
  const lock = useRef<AbortController | null>(null);
  const [sent, setSent] = useState(false);
  const events = useRef<AbortController | null>(null);
  const refresh = useEffectEvent(() => {
    if (refreshOnFocus && !document.hidden && !lock.current) router.refresh();
  });
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    events.current = lifetime;
    window.addEventListener("focus", refresh, { signal: lifetime.signal });
    document.addEventListener("visibilitychange", refresh, { signal: lifetime.signal });
    return () => lifetime.abort();
  }, []);

  const read = useCallback(
    (path: string, init?: RequestInit) => {
      const signals = [events.current!.signal, AbortSignal.timeout(15000)];
      if (init?.signal) signals.push(init.signal);
      return directoryReader(AbortSignal.any(signals), deny)(path, init);
    },
    [deny],
  );
  async function account(signal: AbortSignal) {
    const { data } = await (await read("/api/v1/me", { signal })).json();
    if (data.user.id !== userId) {
      deny?.("Checking access…");
      throw new Error("Account changed");
    }
  }
  function clear() {
    setError("");
    setNotice(undefined);
  }
  useLayoutEffect(() => {
    if (!pending && lock.current) {
      lock.current.abort();
      lock.current = null;
    }
  }, [pending, notice]);
  if (!pending && sent) setSent(false);
  function cancelUnsent() {
    setPending(false);
    setError("");
    setNotice({ text: "Your role in this Team changed. Check the current details." });
  }
  async function run(action: (signal: AbortSignal) => Promise<void>, readError?: string) {
    if (lock.current) return;
    const controller = new AbortController();
    lock.current = controller;
    const { signal } = controller;
    setPending(true);
    clear();
    try {
      await account(signal);
      if (!signal.aborted && !events.current?.signal.aborted) await action(signal);
    } catch {
      if (signal.aborted) return;
      setError(
        readError ?? "Could not check the current details. Reload this page before you try again.",
      );
      if (!readError) router.refresh();
    } finally {
      if (!signal.aborted) {
        lock.current = null;
        setPending(false);
      }
    }
  }
  async function write(
    path: string,
    method: "POST" | "PATCH" | "DELETE",
    body: object,
    conflict: string,
    valid: (data: Record<string, unknown>) => boolean,
    invitation = false,
    unknownMessage = unavailable,
  ) {
    setSent(true);
    const result = await sendChange<{ data: Record<string, unknown> }>(
      path,
      method,
      body,
      unknownMessage,
      async (response) => {
        if (response.status === 403) {
          router.refresh();
          return { kind: "refused", message: "You cannot make this change." };
        }
        if (invitation && response.status === 404 && (await workspaceDenied(response)))
          return { kind: "denied" };
        if (response.status === 409 || (invitation && response.status === 404))
          return { kind: "refused", message: conflict, conflict: true };
        if (!response.ok) return;
        const { data } = await response.json();
        if (data && valid(data)) return { kind: "confirmed", data };
      },
    );
    if (result.kind === "expired" || result.kind === "denied") {
      deny?.("Checking access…");
      return;
    }
    if (result.kind === "refused" || result.kind === "unknown") setError(result.message);
    return result;
  }
  return {
    run,
    account,
    clear,
    cancelUnsent,
    sent,
    read,
    write,
    pending,
    error,
    setError,
    notice,
    setNotice,
    refresh: router.refresh,
    list: () => pages<WorkspaceListItem>(read, workspaces),
  };
}

export function Feedback({ change }: { change: ReturnType<typeof useTeamChanges> }) {
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (change.error) alert.current?.focus();
  }, [change.error]);
  return change.error ? (
    <p role="alert" tabIndex={-1} ref={alert}>
      {change.error}
    </p>
  ) : change.notice ? (
    <SavedNotice result={change.notice}>{change.notice.text}</SavedNotice>
  ) : null;
}

export function openTeam(userId: string, id: string, result: "created" | "joined" | "recovered") {
  if (!isId(id)) throw new Error("Invalid Team");
  try {
    sessionStorage.setItem("team-result:" + userId + ":" + id, result);
  } catch {
    /* Navigation also works without storage. */
  }
  // Load a new document so the frame reads the new membership.
  changeDocument("assign", new URL("/app/workspaces/" + id + "/team", location.origin));
}

export function Arrival({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const [result, setResult] = useState<{ text: string }>();
  useEffect(() => {
    const key = "team-result:" + userId + ":" + workspaceId;
    try {
      const value = sessionStorage.getItem(key);
      sessionStorage.removeItem(key);
      if (value === "created" || value === "joined" || value === "recovered")
        queueMicrotask(() =>
          setResult({
            text:
              value === "joined"
                ? "You joined the Team. Sharing starts off."
                : value === "recovered"
                  ? "This Team already existed from your earlier attempt."
                  : "Team workspace created.",
          }),
        );
    } catch {
      /* Storage is optional. */
    }
  }, [userId, workspaceId]);
  return result ? <SavedNotice result={result}>{result.text}</SavedNotice> : null;
}
