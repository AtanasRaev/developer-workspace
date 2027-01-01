"use client";

import { useHydrated } from "@/components/app/use-hydrated";
import type { ClientItem } from "@devws/contracts";
import { ClientId, ClientName } from "@devws/contracts/client-values";
import { type FormEvent, useId, useState, useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MutationFeedback, useApiMutation } from "../resource-mutation";
import { useFinanceDenial } from "../finance-feedback";
import { useLeaveWarning } from "../work-history/use-leave-warning";

export function ClientNameForm({
  pagePath,
  workspaceId,
  client,
  label,
  onSaved,
  clearNotice,
}: {
  pagePath: string;
  workspaceId: string;
  client?: ClientItem;
  label?: string;
  onSaved: (item: ClientItem) => void;
  clearNotice: () => void;
}) {
  const ready = useHydrated();
  const [dirty, setDirty] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    setDirty(input.current?.value !== (client?.name ?? ""));
  }, [client?.name]);
  const deny = useFinanceDenial("client");
  const fieldId = useId();
  const descriptionId = `${fieldId}-description`;
  const { issue, setIssue, pending, submit } = useApiMutation(
    (data) => {
      if (typeof data !== "object" || data === null || !("id" in data)) {
        throw new Error("Missing response ID.");
      }
      const id = ClientId.parse(data.id);
      if ((client && id !== client.id) || !("name" in data)) throw new Error("Invalid client.");
      return { id, name: ClientName.parse(data.name) };
    },
    {
      timeout: 30000,
      onUnauthorized: () => deny("expired"),
      onWorkspaceDenied: () => deny("denied"),
    },
  );
  useLeaveWarning(dirty, "The unsaved client name will be lost.", issue?.kind === "unknown");
  const endpoint = `/api/v1/workspaces/${workspaceId}/clients`;
  const disabled = !ready || pending || issue?.kind === "unknown";

  function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clearNotice();
    if (disabled || (client && !dirty)) return;
    const form = event.currentTarget;
    const name = ClientName.safeParse(new FormData(form).get("name"));
    if (!name.success) {
      setIssue({ kind: "invalid", message: "Enter a client name of 1 to 200 characters." });
      return;
    }
    void submit(
      client ? "PATCH" : "POST",
      client ? `${endpoint}/${client.id}` : endpoint,
      { name: name.data },
      "The client changed. Reload the directory.",
      (item) => {
        if (!client) form.reset();
        setDirty(false);
        onSaved(item);
      },
    );
  }

  return (
    <form
      action={pagePath}
      method="post"
      onSubmit={saveName}
      onInvalid={clearNotice}
      aria-busy={pending}
      className="grid gap-3"
    >
      <MutationFeedback
        issue={
          issue?.kind === "unknown"
            ? {
                ...issue,
                message: client
                  ? "Reload the page to check whether the client name changed."
                  : "Reload the directory to check whether the client was created.",
              }
            : issue
        }
        reloadLabel="Reload clients"
        onReload={() => location.reload()}
        pending={pending}
        reloadOnUnknown
      />
      <div className="grid gap-2">
        {client ? (
          <p id={descriptionId} className="sr-only">
            {label}
          </p>
        ) : null}
        <Label htmlFor={fieldId}>{client ? "Client name" : "New client name"}</Label>
        <Input
          ref={input}
          id={fieldId}
          name="name"
          defaultValue={client?.name}
          onChange={(event) => {
            clearNotice();
            setDirty(event.target.value !== (client?.name ?? ""));
          }}
          maxLength={ClientName.maxLength ?? undefined}
          required
          disabled={pending}
          readOnly={issue?.kind === "unknown"}
          aria-describedby={client ? descriptionId : undefined}
          aria-invalid={issue?.kind === "invalid" || undefined}
        />
      </div>
      <Button type="submit" className="w-fit" disabled={disabled}>
        {pending ? "Saving…" : client ? "Save client name" : "Create client"}
      </Button>
    </form>
  );
}
