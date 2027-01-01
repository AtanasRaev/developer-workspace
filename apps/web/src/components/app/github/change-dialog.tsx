"use client";
import { useRouter } from "next/navigation";
import { AccessDenied } from "../workspace-access";
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Failure, changeMessage, request } from "./request";

export type Change = {
  path: string;
  body?: object;
  method: "POST" | "DELETE";
  description: string;
  validate?: (data: { id: string; revision?: number }) => void;
};
type Result = { text: string; failure?: Failure; retry?: boolean };

export default function ChangeDialog({
  change,
  itemProject,
  restrict,
  archived,
  close,
}: {
  change: Change;
  itemProject?: string;
  restrict?: (error: unknown) => boolean;
  archived?: boolean;
  close: (failure?: Failure) => void;
}) {
  const deny = useContext(AccessDenied);
  const dialog = useRef<HTMLDialogElement>(null);
  const [result, show] = useState<Result>();
  const { path, body, method, description, validate } = change;
  const retry = useRef(false);
  const saving = !result;
  const router = useRouter();
  const outstanding = useRef(false);
  const restore = useEffectEvent((event: PageTransitionEvent) => {
    if (event.persisted) {
      outstanding.current = false;
      close();
    }
  });
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pageshow", restore);
      element.close();
      // Navigation bypasses dismissal. Invalidate cached pages even if no reply arrives.
      if (outstanding.current) router.refresh();
    };
  }, [router]);
  useEffect(() => {
    if (!saving) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), 15000);
    async function send() {
      // The GitHub page tracks its own writes across navigation. Other pages use this dialog.
      outstanding.current = !restrict;
      try {
        const { data } = await request<{ id: string }>(path, {
          method,
          body,
          signal,
          itemProject,
        });
        if (!data.id) throw new Error();
        validate?.(data);
        show({ text: method === "POST" ? "Saved." : "Link removed." });
      } catch (e) {
        if (e instanceof Failure && e.status < 500) {
          if (e.status === 401 && e.denial && deny && !restrict) {
            outstanding.current = false;
            deny(e.denial);
            return;
          }
          restrict?.(e);
          show({ failure: e, text: changeMessage(e, method, retry.current) });
        } else show({ retry: true, text: "Not confirmed. The server did not confirm the change." });
      } finally {
        clearTimeout(timer);
      }
    }
    queueMicrotask(() => {
      if (!signal.aborted) void send();
    });
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [saving, method, path, body, validate, restrict, itemProject, deny]);
  function dismiss() {
    if (!result) return;
    outstanding.current = false;
    dialog.current?.close();
    close(result.failure);
  }
  return (
    <Dialog
      ref={dialog}
      aria-labelledby="github-change"
      className="text-sm wrap-anywhere"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <div className="grid gap-4">
        <h2 id="github-change" className="text-lg font-semibold">
          {method === "POST" ? "Link DevAxis work" : "Remove link"}
        </h2>
        <bdi>{description}</bdi>
        <p
          role={result?.failure || result?.retry ? "alert" : "status"}
          tabIndex={-1}
          ref={(node) => {
            node?.focus();
          }}
        >
          {result?.text ??
            "Saving… Close is unavailable while saving. This dialog will show the result as soon as GitHub and DevAxis answer."}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          {result?.retry && !archived && (
            <Button
              onClick={() => {
                retry.current = true;
                show(undefined);
              }}
            >
              Retry
            </Button>
          )}
          <Button variant="outline" disabled={saving} onClick={dismiss}>
            Close
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
