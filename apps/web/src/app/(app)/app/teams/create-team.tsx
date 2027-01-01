"use client";
import { useState } from "react";
import { flushSync } from "react-dom";
import { TeamWorkspaceName } from "@devws/contracts/workspace-values";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import {
  confirmDiscard,
  UNKNOWN_RESULT,
  useLeaveWarning,
} from "@/components/app/work-history/use-leave-warning";
import { useHydrated } from "@/components/app/use-hydrated";
import { Feedback, openTeam, useTeamChanges, workspaces } from "@/components/app/teams/change";
import { isId } from "@/components/app/directory-read";

const stay =
  "Stay on this page and retry. If you leave, check My teams before you create this Team again.";
const uncertain = "The server did not confirm the change. " + stay;

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
}

export function CreateTeam({ userId }: { userId: string }) {
  const change = useTeamChanges(userId);
  const [name, setName] = useState("");
  const [attempt, setAttempt] = useState<{ key: string; creationKey: string; stored: boolean }>();
  const ready = useHydrated();
  const temporary = attempt?.stored === false;
  const [unconfirmed, setUnconfirmed] = useState(false);
  useLeaveWarning(
    !!name,
    unconfirmed
      ? UNKNOWN_RESULT +
          (temporary
            ? " Stay here to retry. If you leave, check My teams before you create this Team again."
            : "")
      : "Your Team name will be lost.",
  );
  function reset(key: string) {
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* Storage is optional. */
    }
    setAttempt(undefined);
    setUnconfirmed(false);
  }
  async function submit() {
    const parsed = TeamWorkspaceName.safeParse(name);
    if (!parsed.success) return change.setError("Enter a valid team workspace name.");
    const key = "team-attempt:" + (await digest(userId + ":" + parsed.data));
    let creationKey = attempt?.creationKey;
    let recovering = !!attempt;
    if (!creationKey) {
      try {
        creationKey = sessionStorage.getItem(key) ?? undefined;
      } catch {
        /* Keep the key for this form. */
      }
      recovering = !!creationKey;
      creationKey ??= crypto.randomUUID();
    }
    let stored = false;
    try {
      sessionStorage.setItem(key, creationKey);
      stored = sessionStorage.getItem(key) === creationKey;
    } catch {
      /* Keep the key for this form. */
    }
    function enter(id: string, result: "created" | "recovered") {
      reset(key);
      flushSync(() => setName(""));
      openTeam(userId, id, result);
    }
    setAttempt({ key, creationKey, stored });
    const result = await change.write(
      workspaces,
      "POST",
      { name: parsed.data, creationKey },
      "The creation key conflicts with an earlier request. Check My teams.",
      (data) => isId(data.id) && data.ownerId === userId,
      false,
      stored ? undefined : uncertain,
    );
    if (!result) return;
    if (result.kind === "confirmed") return enter(String(result.data.id), "created");
    if (result.kind === "unknown" || result.conflict) {
      setUnconfirmed(true);
      // The server derives a unique slug from this account and creation key.
      const slug = "t-" + (await digest(userId + ":" + creationKey));
      const teams = stored ? await change.list() : await change.list().catch(() => []);
      const team = teams.find((item) => item.type === "TEAM" && item.slug === slug);
      if (team) return enter(team.id, "recovered");
      if (stored) change.refresh();
      else change.setError(uncertain);
    } else if (!recovering) reset(key);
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
          void change.run(submit, temporary ? uncertain : undefined);
        }}
      >
        <label className="grid min-w-0 gap-1 font-medium">
          Team workspace name
          <Input
            autoComplete="off"
            required
            readOnly={!!attempt || change.pending}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <Feedback change={change} />
        <Button type="submit" className="w-fit" disabled={!ready || change.pending}>
          {change.pending ? "Saving…" : attempt ? "Retry creation" : "Create team workspace"}
        </Button>
        {attempt && !change.pending && (
          <Button
            variant="outline"
            className="w-fit"
            onClick={() => {
              if (confirmDiscard(unconfirmed, "Discard this Team name?")) {
                reset(attempt.key);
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
