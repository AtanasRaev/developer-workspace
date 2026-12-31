"use client";
import { useState, useRef } from "react";
import { flushSync } from "react-dom";
import { TeamWorkspaceName } from "@devws/contracts/workspace-values";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { useLeaveWarning } from "@/components/app/work-history/use-leave-warning";
import { useHydrated } from "@/components/app/use-hydrated";
import { Feedback, openTeam, useTeamChanges, workspaces } from "@/components/app/teams/change";
import { isId } from "@/components/app/directory-read";

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
}

export function CreateTeam({ userId }: { userId: string }) {
  const change = useTeamChanges(userId);
  const [name, setName] = useState("");
  const [retry, setRetry] = useState(false);
  const attempt = useRef<string | null>(null);
  const ready = useHydrated();
  useLeaveWarning(!!name, "Your Team name will be lost.");
  async function submit() {
    const parsed = TeamWorkspaceName.safeParse(name);
    if (!parsed.success) return change.setError("Enter a valid team workspace name.");
    const key = "team-attempt:" + (await digest(userId + ":" + parsed.data));
    let creationKey = attempt.current;
    let recovering = retry;
    if (!creationKey) {
      try {
        creationKey = sessionStorage.getItem(key);
      } catch {
        /* Keep the key for this form. */
      }
      recovering = !!creationKey;
      creationKey ??= crypto.randomUUID();
      attempt.current = creationKey;
    }
    try {
      sessionStorage.setItem(key, creationKey);
    } catch {
      /* Keep the key for this form. */
    }
    function reset() {
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* Storage is optional. */
      }
      attempt.current = null;
      setRetry(false);
    }
    function enter(id: string) {
      reset();
      flushSync(() => setName(""));
      openTeam(userId, id, "created");
    }
    setRetry(true);
    const result = await change.write(
      workspaces,
      "POST",
      { name: parsed.data, creationKey },
      "The creation key conflicts with an earlier request. Check My teams.",
      (data) => isId(data.id) && data.ownerId === userId,
    );
    if (!result) return;
    if (result.kind === "confirmed") return enter(String(result.data.id));
    if (result.kind === "unknown" || result.conflict) {
      // The server derives a unique slug from this account and creation key.
      const slug = "t-" + (await digest(userId + ":" + creationKey));
      const team = (await change.list()).find((item) => item.type === "TEAM" && item.slug === slug);
      if (team) return enter(team.id);
      change.refresh();
    } else if (!recovering) reset();
  }
  return (
    <Card className="grid min-w-0 gap-3 p-5">
      <h2 className="font-semibold" tabIndex={-1} id="team-workspaces">
        Create Team
      </h2>
      <p>You will be the Owner. Sharing starts off, and your Personal workspace stays separate.</p>
      <form
        method="post"
        className="grid min-w-0 gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void change.run(submit);
        }}
      >
        <label className="grid min-w-0 gap-1 font-medium">
          Team workspace name
          <Input
            autoComplete="off"
            required
            readOnly={retry || change.pending}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <Feedback change={change} />
        <Button type="submit" className="w-fit" disabled={!ready || change.pending}>
          {change.pending ? "Saving…" : retry ? "Retry creation" : "Create team workspace"}
        </Button>
        {retry && !change.pending && (
          <Button
            variant="outline"
            className="w-fit"
            onClick={() => {
              if (confirm("Discard this Team name?")) {
                attempt.current = null;
                setRetry(false);
                setName("");
                change.setError("");
              }
            }}
          >
            Cancel
          </Button>
        )}
      </form>
    </Card>
  );
}
