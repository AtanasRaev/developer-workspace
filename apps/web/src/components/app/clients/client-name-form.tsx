"use client";

import type { ClientItem } from "@devws/contracts";
import { ClientId, ClientName } from "@devws/contracts/client-values";
import { type FormEvent, useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MutationFeedback, useApiMutation } from "../resource-mutation";
import { clientLabel } from "./client-labels";

export function ClientNameForm({
  pagePath,
  workspaceId,
  client,
}: {
  pagePath: string;
  workspaceId: string;
  client?: ClientItem;
}) {
  const fieldId = useId();
  const descriptionId = `${fieldId}-description`;
  const { issue, setIssue, pending, refresh, submit } = useApiMutation((data) => {
    if (typeof data !== "object" || data === null || !("id" in data)) {
      throw new Error("Missing response ID.");
    }
    return ClientId.parse(data.id);
  });
  const endpoint = `/api/v1/workspaces/${workspaceId}/clients`;
  const disabled = pending || (!client && issue?.kind === "unknown");

  function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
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
      () => {
        if (!client) form.reset();
        refresh();
      },
    );
  }

  return (
    <form
      action={pagePath}
      method="post"
      onSubmit={saveName}
      aria-busy={pending}
      className="grid gap-3"
    >
      <MutationFeedback
        issue={
          issue?.kind === "unknown" && !client
            ? { ...issue, message: "Reload the directory to check whether the client was created." }
            : issue
        }
        reloadLabel="Reload clients"
        onReload={() => refresh()}
        pending={pending}
        reloadOnUnknown={!client}
      />
      <div className="grid gap-2">
        {client ? (
          <p id={descriptionId} className="wrap-anywhere">
            {clientLabel(client)}
          </p>
        ) : null}
        <Label htmlFor={fieldId}>{client ? "Client name" : "New client name"}</Label>
        <Input
          id={fieldId}
          name="name"
          defaultValue={client?.name}
          maxLength={ClientName.maxLength ?? undefined}
          required
          disabled={disabled}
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
