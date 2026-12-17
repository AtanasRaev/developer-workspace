"use client";

import type { ClientItem, ProjectDetailItem, ProjectRateItem } from "@devws/contracts";
import {
  ProjectCurrency,
  ProjectId,
  ProjectName,
  ProjectRateAmount,
  ProjectRevision,
  SUPPORTED_PROJECT_CURRENCIES,
} from "@devws/contracts/project-values";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { clientLabel, NO_CLIENT_LABEL } from "../clients/client-labels";
import { MutationFeedback, SAVE_NO_SCRIPT, useResourceMutation } from "../resource-mutation";

type Edit = "name" | "client" | "rate" | "budget" | "archive";

export function EditProjectForms({
  pagePath,
  workspaceId,
  project,
  clients,
  currentRate,
  preferredCurrency,
}: {
  pagePath: string;
  workspaceId: string;
  project: ProjectDetailItem;
  clients: ClientItem[];
  currentRate: ProjectRateItem | undefined;
  preferredCurrency: ProjectCurrency | undefined;
}) {
  const { issue, setIssue, pending, blocked, refresh, submit } = useResourceMutation(
    ProjectId,
    ProjectRevision,
  );
  const [edit, setEdit] = useState<Edit | null>(null);
  const [unchanged, setUnchanged] = useState(false);
  const apiPath = `/api/v1/workspaces/${workspaceId}/projects/${project.id}`;
  const disabled = pending || blocked;
  const conflictMessage = "The project changed. Reload it before you edit again.";
  const { revision } = project;

  function afterSave(saved: Pick<ProjectDetailItem, "revision">) {
    setUnchanged(saved.revision === revision);
    refresh(pagePath);
  }

  function assignClient(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setEdit("client");
    setUnchanged(false);
    const clientId = new FormData(event.currentTarget).get("clientId");
    void submit(
      "PATCH",
      apiPath,
      { revision, clientId: clientId || null },
      conflictMessage,
      afterSave,
    );
  }

  function renameProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setEdit("name");
    setUnchanged(false);
    const name = ProjectName.safeParse(new FormData(event.currentTarget).get("name"));
    if (!name.success) {
      setIssue({ kind: "invalid", message: "Enter a valid project name." });
      return;
    }
    void submit("PATCH", apiPath, { revision, name: name.data }, conflictMessage, afterSave);
  }

  function setRate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setEdit("rate");
    setUnchanged(false);
    const data = new FormData(event.currentTarget);
    const amount = ProjectRateAmount.safeParse(data.get("amount"));
    const currency = ProjectCurrency.safeParse(data.get("currency"));
    if (!amount.success || !currency.success) {
      setIssue({ kind: "invalid", message: "Enter a valid rate and select a currency." });
      return;
    }
    void submit(
      "POST",
      `${apiPath}/rates`,
      { revision, amount: amount.data, currency: currency.data },
      conflictMessage,
      afterSave,
    );
  }

  function saveBudget(
    budget: { amount: FormDataEntryValue | null; currency: FormDataEntryValue | null } | null,
  ) {
    if (disabled) return;
    setEdit("budget");
    setUnchanged(false);
    void submit("PATCH", apiPath, { revision, budget }, conflictMessage, afterSave, (status) =>
      status === 400
        ? "Enter a positive budget amount with the correct number of decimal places."
        : undefined,
    );
  }

  function setBudget(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    saveBudget({ amount: data.get("amount"), currency: data.get("currency") });
  }

  function archiveProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setEdit("archive");
    setUnchanged(false);
    void submit(
      "PATCH",
      apiPath,
      { revision, archive: true },
      conflictMessage,
      afterSave,
      (status, code) => {
        if (status === 409 && code === "timer_unfinished") {
          return "Stop this project's timer in Time before you archive the project.";
        }
      },
    );
  }

  return (
    <div className="grid gap-4">
      <noscript>
        <p className="text-sm">{SAVE_NO_SCRIPT}</p>
      </noscript>
      <MutationFeedback
        issue={issue}
        reloadLabel="Reload project"
        onReload={() => refresh(pagePath)}
        pending={pending}
      />
      {unchanged ? (
        <p role="status" className="text-sm">
          No changes to save.
        </p>
      ) : null}
      <form
        method="post"
        action={pagePath}
        onSubmit={renameProject}
        aria-busy={pending && edit === "name"}
        className="grid gap-3 rounded-lg border border-border p-4"
      >
        <div className="grid gap-2">
          <Label htmlFor="rename-project-name">Project name</Label>
          <Input
            id="rename-project-name"
            name="name"
            defaultValue={project.name}
            required
            maxLength={ProjectName.maxLength ?? undefined}
            autoComplete="off"
            disabled={disabled}
            aria-invalid={(issue?.kind === "invalid" && edit === "name") || undefined}
          />
        </div>
        <Button type="submit" disabled={disabled} className="w-fit">
          {pending && edit === "name" ? "Saving…" : "Save name"}
        </Button>
      </form>
      <form
        method="post"
        action={pagePath}
        onSubmit={assignClient}
        aria-busy={pending && edit === "client"}
        className="grid gap-3 rounded-lg border border-border p-4"
      >
        <div className="grid gap-2">
          <Label htmlFor="project-client">Client</Label>
          <select
            id="project-client"
            name="clientId"
            defaultValue={project.clientId ?? ""}
            disabled={disabled}
            className="h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:opacity-50 md:text-sm"
          >
            <option value="">{NO_CLIENT_LABEL}</option>
            {clients.map((client) => (
              <option key={client.id} value={client.id}>
                {clientLabel(client)}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" className="w-fit" disabled={disabled}>
          {pending && edit === "client" ? "Saving…" : "Save client"}
        </Button>
      </form>
      <form
        method="post"
        action={pagePath}
        onSubmit={setRate}
        aria-busy={pending && edit === "rate"}
        className="grid gap-3 rounded-lg border border-border p-4"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="hourly-rate-amount">Hourly rate</Label>
            <Input
              id="hourly-rate-amount"
              name="amount"
              defaultValue={currentRate?.amount}
              inputMode="decimal"
              required
              maxLength={20}
              autoComplete="off"
              aria-describedby="hourly-rate-hint"
              aria-invalid={(issue?.kind === "invalid" && edit === "rate") || undefined}
              disabled={disabled}
            />
            <p id="hourly-rate-hint" className="text-sm text-muted-foreground">
              Use up to four decimal places, for example 25.50.
            </p>
          </div>
          <div className="grid content-start gap-2">
            <Label htmlFor="hourly-rate-currency">Currency</Label>
            <select
              id="hourly-rate-currency"
              name="currency"
              defaultValue={currentRate?.currency ?? preferredCurrency ?? ""}
              required
              disabled={disabled}
              className="h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:opacity-50 md:text-sm"
            >
              <option value="">Select a currency</option>
              {SUPPORTED_PROJECT_CURRENCIES.map((currency) => (
                <option key={currency} value={currency}>
                  {currency}
                </option>
              ))}
            </select>
          </div>
        </div>
        <Button type="submit" disabled={disabled} className="w-fit">
          {pending && edit === "rate" ? "Saving…" : "Save rate"}
        </Button>
      </form>
      <form
        method="post"
        action={pagePath}
        onSubmit={setBudget}
        aria-busy={pending && edit === "budget"}
        className="grid gap-3 rounded-lg border border-border p-4"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="project-budget-amount">Budget amount</Label>
            <Input
              id="project-budget-amount"
              name="amount"
              defaultValue={project.budget?.amount ?? ""}
              placeholder="No budget set"
              inputMode="decimal"
              required
              autoComplete="off"
              aria-describedby="project-budget-hint"
              aria-invalid={(issue?.kind === "invalid" && edit === "budget") || undefined}
              disabled={disabled}
            />
            <p id="project-budget-hint" className="text-sm text-muted-foreground">
              Use up to two decimal places. For JPY and KRW, use a whole amount.
            </p>
          </div>
          <div className="grid content-start gap-2">
            <Label htmlFor="project-budget-currency">Budget currency</Label>
            <select
              id="project-budget-currency"
              name="currency"
              defaultValue={project.budget?.currency ?? preferredCurrency ?? ""}
              required
              disabled={disabled}
              className="h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:opacity-50 md:text-sm"
            >
              <option value="">Select a currency</option>
              {SUPPORTED_PROJECT_CURRENCIES.map((currency) => (
                <option key={currency} value={currency}>
                  {currency}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={disabled}>
            {pending && edit === "budget" ? "Saving…" : "Save budget"}
          </Button>
          {project.budget ? (
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => saveBudget(null)}
            >
              Clear budget
            </Button>
          ) : null}
        </div>
      </form>
      <form
        method="post"
        action={pagePath}
        onSubmit={archiveProject}
        aria-busy={pending && edit === "archive"}
        className="grid justify-items-start gap-2"
      >
        <Button type="submit" variant="outline" disabled={disabled}>
          {pending && edit === "archive" ? "Archiving…" : "Archive project"}
        </Button>
        <p className="text-sm text-muted-foreground">An archived project is read-only.</p>
      </form>
    </div>
  );
}
