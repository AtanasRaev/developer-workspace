"use client";

import type {
  CreateHerdrProfile,
  HerdrAssignmentInput,
  HerdrProfileSession,
} from "@devws/contracts/herdr-profiles";
import type { getAgentDetails } from "@/modules/herdr/monitoring";
import type { listProfiles } from "@/modules/herdr/profiles";
import { useRouter } from "next/navigation";
import { useContext, useLayoutEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Avatar } from "@/components/ui/surfaces";
import { isId } from "./directory-read";
import {
  agentNames,
  assignmentVersion,
  freshnessLabels,
  identity,
  observedState,
  states,
  tones,
} from "./herdr-agent-labels";
import { formatHerdrTimestamp, shortHerdrId } from "./herdr-format";
import { kinds } from "./herdr-alerts";
import { AgentLinks, restoreSectionFocus } from "./herdr-monitoring";
import { useHydrated } from "./use-hydrated";
import { readMonitoring } from "./use-herdr-refresh";
import { useHerdrVisibility } from "./use-herdr-visibility";
import { useLeaveWarning } from "./work-history/use-leave-warning";
import { AccessDenied, useWorkspaceDenial } from "./workspace-access";

type Props = {
  detail: NonNullable<Awaited<ReturnType<typeof getAgentDetails>>>;
  profiles: Awaited<ReturnType<typeof listProfiles>>["data"];
  workspaceId: string;
  userId: string;
};
const roles: Record<string, string> = {
  UNSPECIFIED: "Unspecified",
  WORKER: "Worker",
  REVIEWER: "Reviewer",
  ORCHESTRATOR: "Orchestrator",
};
const refusals: Record<string, string> = {
  profile_name_taken: "This name is taken. Choose the active profile or enter another name.",
  active_profile_limit:
    "You have 100 active profiles. Archive a profile or choose one from the list.",
  profile_limit: "You have 500 profiles. Delete an unused profile or choose one from the list.",
  profile_archived: "This profile is archived. Choose another profile.",
  durable_session_required: "This connector cannot keep names for this run.",
  profile_busy_try_again: "The profile is busy. Select the same button again.",
  VALIDATION_ERROR: "Enter a visible name with up to 60 characters.",
};
function time(at: string) {
  return <time dateTime={at}>{formatHerdrTimestamp(at)}</time>;
}

type AgentHead = {
  source: string;
  checkedAt: string;
  freshness: Props["detail"]["freshness"] | undefined;
  state: keyof typeof states;
  observedAt: string | null;
  changed: boolean;
  stale: boolean;
};

function useAgentHead({ detail, workspaceId, userId }: Props, busy: boolean) {
  const { agent, reading, run } = detail;
  const deny = useContext(AccessDenied);
  const pending = useRef<AbortController | null>(null);
  const initial: AgentHead = {
    source: detail.checkedAt,
    checkedAt: detail.checkedAt,
    freshness: detail.freshness,
    state: observedState(detail.coverage, reading.status),
    observedAt: reading.observedAt,
    changed: false,
    stale: false,
  };
  const [latest, setLatest] = useState(initial);
  const head = latest.source === detail.checkedAt ? latest : initial;
  // A full read or a write takes precedence over an outstanding observation.
  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [busy, detail.checkedAt],
  );
  const online = head.freshness === "online";
  useHerdrVisibility(userId, head.checkedAt, online, async () => {
    if (!online || busy || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    try {
      const { deviceId, agentSessionId } = agent;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
      const { checkedAt, devices } = await readMonitoring(
        workspaceId,
        { deviceId },
        head.checkedAt,
        signal,
        deny,
      ).observations;
      if (controller.signal.aborted) return;
      const device = devices.find((d) => d.id === deviceId);
      function sameRun(
        row: { agentSessionId: string; firstStreamId?: string },
        streamId?: string | null,
      ) {
        return (
          row.agentSessionId === agentSessionId &&
          (run
            ? row.firstStreamId === run.firstStreamId
            : !row.firstStreamId && streamId === agent.streamId)
        );
      }
      const current = device?.readings.find((r) => sameRun(r, device.streamId));
      let last = current;
      if (!current) {
        for (const row of device?.history ?? []) {
          if (
            row.kind === "observation" &&
            sameRun(row, row.streamId) &&
            (!last || row.observedAt > last.observedAt)
          )
            last = row;
        }
      }
      setLatest({
        source: detail.checkedAt,
        checkedAt,
        freshness: device?.freshness,
        state: observedState(device?.coverage ?? "stale", run?.ended ? undefined : current?.status),
        observedAt: last?.observedAt ?? head.observedAt,
        changed: head.changed || (!!last && assignmentVersion(last) !== assignmentVersion(run)),
        stale: false,
      });
    } catch {
      if (!controller.signal.aborted) setLatest({ ...head, stale: true });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  });
  return head;
}

export function AgentDetails(props: Props) {
  const { detail, workspaceId } = props;
  const { agent, reading, run, names, associations, freshness } = detail;
  const { name, role } = identity(run ?? reading);
  const type = agentNames[reading.agentType];
  const refreshButton = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const [readingPage, startRead] = useTransition();
  const [writing, setWriting] = useState(false);
  const [refreshCount, setCount] = useState(0);
  const queued = useRef(false);
  const [blocking, setBlocking] = useState(false);
  const head = useAgentHead(props, readingPage || writing || blocking);
  function refresh() {
    setBlocking(true);
    if (readingPage || writing) {
      queued.current = true;
    } else {
      setCount((n) => n + 1);
      startRead(() => {
        router.refresh();
        setBlocking(false);
      });
    }
  }
  useLayoutEffect(() => {
    if (!readingPage && !writing && queued.current) {
      queued.current = false;
      startRead(() => {
        setCount((n) => n + 1);
        router.refresh();
        setBlocking(false);
      });
    }
  }, [readingPage, writing, router]);
  async function change(write: () => Promise<void>) {
    if (writing) return;
    setWriting(true);
    try {
      await write();
    } finally {
      queued.current = true;
      setBlocking(true);
      setWriting(false);
    }
  }
  const facts = [
    [
      "Device",
      <span key="device">
        {names.get(agent.deviceId) && (
          <>
            <bdi>{names.get(agent.deviceId)}</bdi> ·{" "}
          </>
        )}
        {shortHerdrId(agent.deviceId)} ·{" "}
        {head.freshness ? freshnessLabels[head.freshness] : "Unknown"}
      </span>,
    ],
    ["Provider", agentNames[reading.provider]],
    ["Last observed", head.observedAt ? time(head.observedAt) : "Unknown"],
    ["Started", run ? time(run.startedAt) : "Unknown"],
    ["Ended", run ? (run.ended ? "Yes" : "No") : "Unknown"],
  ] as const;
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-w-0 gap-6 wrap-anywhere [overflow-anchor:none]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <a
          className="underline underline-offset-4"
          href={`/app/workspaces/${workspaceId}/herdr-monitoring`}
        >
          Back to AI agents
        </a>
        <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
          {head.stale && <span>Data are old</span>}
          <span>Checked at {time(head.checkedAt)}</span>
          <Button ref={refreshButton} variant="outline" onClick={refresh}>
            Refresh
          </Button>
        </div>
      </div>
      {head.changed && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          This agent changed
          <Button
            variant="outline"
            onClick={() => {
              refreshButton.current?.focus({ preventScroll: true });
              refresh();
            }}
          >
            Show latest
          </Button>
        </div>
      )}
      <div className="grid gap-5 rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Avatar name={role ? name : type} />
          <div className="min-w-0 flex-1">
            <h1 className="text-title font-semibold tracking-tight">
              <bdi>{name}</bdi>
            </h1>
            <p className="text-sm text-muted-foreground">
              {type} · {shortHerdrId(agent.agentSessionId)}
              {role && " · " + role}
            </p>
          </div>
          <span className={"inline-flex items-center gap-2 font-medium " + tones[head.state]}>
            <span className="size-2 rounded-full bg-current" />
            {states[head.state]}
          </span>
        </div>
        <dl className="grid gap-4 border-t pt-4 text-sm sm:grid-cols-2 xl:grid-cols-[2fr_1fr_1.5fr_1.5fr_auto]">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt className="mb-1 text-muted-foreground">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {run ? (
        <NameForm {...props} run={run} change={change} pending={writing || blocking} />
      ) : (
        <p>This connector cannot keep names.</p>
      )}
      <AgentLinks
        workspaceId={workspaceId}
        data={{ devices: [], associations, associationsTruncated: false }}
        linkAgentTypes={Object.fromEntries(associations.map((a) => [a.id, reading.agentType]))}
        fixed={freshness === "revoked" ? null : agent}
        refreshCount={refreshCount}
        pending={writing || blocking}
        changeLink={change}
      />
      <section className="grid gap-3 text-sm">
        <h2 className="text-xl font-semibold">Recent alerts</h2>
        {detail.alerts.length ? (
          <ol className="divide-y rounded-xl border bg-card px-4">
            {detail.alerts.map((alert) => (
              <li key={alert.id} className="flex flex-wrap justify-between gap-2 py-3">
                {kinds[alert.kind]} {time(alert.observedAt)}
              </li>
            ))}
          </ol>
        ) : (
          <p>No alerts in the last 30 days.</p>
        )}
        {run && (
          <a
            className="w-fit underline"
            href={`/app/workspaces/${workspaceId}/herdr-monitoring/alerts?deviceId=${agent.deviceId}&agentSessionId=${agent.agentSessionId}`}
          >
            All alerts of this agent
          </a>
        )}
      </section>
    </main>
  );
}

type Question = {
  text: string;
  button: string;
  input: HerdrAssignmentInput;
  version: string;
  target?: string;
};
function NameForm({
  detail,
  run,
  profiles,
  workspaceId,
  pending,
  change,
}: Props & {
  run: HerdrProfileSession;
  pending: boolean;
  change: (write: () => Promise<void>) => Promise<void>;
}) {
  const {
    profile,
    suggestion,
    releasedAt,
    deviceId,
    agentSessionId,
    firstStreamId,
    assignmentRevision,
  } = run;
  const session = { deviceId, agentSessionId, firstStreamId, assignmentRevision };
  const suggested = suggestion && {
    ...session,
    profileId: suggestion.profile.id,
    profileRevision: suggestion.profileRevision,
    previousSessionId: suggestion.previousSessionId,
  };
  const [draft, setDraft] = useState<CreateHerdrProfile>({ name: "", role: "UNSPECIFIED" });
  const [search, setSearch] = useState("");
  const [choice, choose] = useState("");
  const [message, tell] = useState("");
  const [question, ask] = useState<Question>();
  const [created, setCreated] = useState("");
  const [uncertain, setUncertain] = useState("");
  const ready = useHydrated();
  const denied = useWorkspaceDenial();
  useLeaveWarning(!!(draft.name || search));
  const options = profiles.filter((p) =>
    p.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const key = (p: Props["profiles"][number]) => p.id + "/" + p.revision;
  const selected = options.find((p) => key(p) === choice);
  const version = assignmentVersion(run);
  const active =
    question?.version === version && (!question.target || (selected && question.target === choice))
      ? question
      : undefined;
  if (question && !active && !pending) ask(undefined);
  const path = "/api/v1/workspaces/" + workspaceId + "/herdr-profiles";
  function focusHeading() {
    document.getElementById("name-role")?.focus({ preventScroll: true });
  }
  function confirm(text: string, button: string, input: HerdrAssignmentInput, target?: string) {
    ask({ text, button, input, version, target });
    focusHeading();
  }
  async function post(input: CreateHerdrProfile | HerdrAssignmentInput, target = selected) {
    const creating = !("action" in input);
    const signal = AbortSignal.timeout(30000);
    const response = await fetch(path + (creating ? "" : "/assignments"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal,
      redirect: "error",
    });
    if (await denied(response.clone(), signal)) throw new Error();
    const { data, error } = await response.json();
    if (error && [400, 404, 409].includes(response.status)) {
      const { code = error.code, path: source = [] } = error.details?.[0] ?? {};
      if (!creating && input.action === "assign") {
        if (
          code === "profile_in_use" &&
          source[0] === "moveFrom" &&
          isId(source[1]) &&
          isId(source[2])
        ) {
          const [, deviceId, agentSessionId] = source;
          confirm(
            `Move the name from agent ${shortHerdrId(agentSessionId)} on ${detail.names.get(deviceId) ?? "device"} (${shortHerdrId(deviceId)})?`,
            "Move name",
            { ...input, moveFrom: { deviceId, agentSessionId } },
            target && key(target),
          );
          return;
        }
        if (code === "confirm_replace_history") {
          confirm(
            `Replace the history of ${profile?.name} with ${target?.name} for this entire run, including earlier alerts and work after release?`,
            "Replace history",
            { ...input, replaceHistory: true },
            target && key(target),
          );
          return;
        }
      }
      if (code !== "profile_busy_try_again") ask(undefined);
      tell(
        code === "profile_busy_try_again" && !creating && target !== selected
          ? "The profile is busy. Select Assign name to try again."
          : (refusals[code] ??
              (response.status === 400
                ? refusals.VALIDATION_ERROR!
                : "The data changed. Check the latest details and try again.")),
      );
      return;
    }
    if (!data || error || response.status !== (creating ? 201 : 200)) throw new Error();
    return data;
  }
  function save(input?: HerdrAssignmentInput) {
    if (pending) return;
    void change(async () => {
      tell("");
      let creating = !input;
      let target = selected;
      try {
        if (!input) {
          const data = await post(draft);
          if (data === undefined) return;
          if (
            !isId(data.id) ||
            data.name !== draft.name.normalize("NFC").trim() ||
            data.role !== draft.role ||
            data.revision !== 1
          )
            throw new Error();
          creating = false;
          setCreated(data.name);
          target = data;
          choose(key(data));
          setSearch("");
          setDraft({ name: "", role: "UNSPECIFIED" });
          input = {
            ...session,
            action: "assign",
            profileId: data.id,
            profileRevision: data.revision,
          };
        }
        const result = await post(input, target);
        if (result === undefined) return;
        const item = result.items?.[0];
        const expected =
          input.action === "confirm"
            ? input.items[0]!.profileId
            : input.action === "assign"
              ? input.profileId
              : null;
        if (
          result.items?.length !== 1 ||
          item?.deviceId !== deviceId ||
          item.agentSessionId !== agentSessionId ||
          item.firstStreamId !== firstStreamId ||
          item.assignmentRevision !== assignmentRevision + 1 ||
          item.profileId !== expected
        )
          throw new Error();
        ask(undefined);
        choose("");
        if (
          input.action === "assign" &&
          target?.name === uncertain &&
          draft.name.normalize("NFC").trim() === uncertain
        )
          setDraft({ name: "", role: "UNSPECIFIED" });
        setCreated("");
        setSearch("");
        tell(
          input.action === "dismiss"
            ? "Suggestion dismissed."
            : input.action === "remove"
              ? "Name removed."
              : "Name assigned.",
        );
        if (input.action !== "assign" || active) focusHeading();
      } catch {
        if (creating) setUncertain(draft.name.normalize("NFC").trim());
        tell(
          creating
            ? "The server did not confirm profile creation. Check the active profiles before you try again."
            : "The server did not confirm the change. Check the latest details before you try again.",
        );
      }
    });
  }
  const action = (
    label: string,
    click: () => void,
    disabled = false,
    variant: "outline" | "default" = "default",
  ) => (
    <Button
      variant={variant}
      ref={restoreSectionFocus}
      aria-disabled={pending || disabled}
      className="w-fit aria-disabled:bg-muted aria-disabled:text-muted-foreground"
      onClick={() => {
        if (!pending && !disabled) click();
      }}
    >
      {label}
    </Button>
  );
  return (
    <section aria-labelledby="name-role" className="grid min-w-0 gap-4 text-sm">
      <div>
        <h2 id="name-role" tabIndex={-1} className="text-xl font-semibold">
          Name and role
        </h2>
        <p className="text-muted-foreground">A role is a label and gives no access rights.</p>
      </div>
      {releasedAt && profile && (
        <p>
          Named <bdi>{profile.name}</bdi> until {time(releasedAt)}
        </p>
      )}
      {suggestion && suggested && (
        <div className="grid gap-3 rounded-xl border bg-accent p-4">
          <p>
            Previously <bdi>{suggestion.profile.name}</bdi>, {roles[suggestion.profile.role]}. Same
            agent?
          </p>
          {suggestion.previousAgentType !== run.agentType && (
            <p>
              Previous type: {agentNames[suggestion.previousAgentType]}. Current type:{" "}
              {agentNames[run.agentType]}.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {action("Yes, same agent", () =>
              save({
                action: "confirm",
                items: [suggested],
              }),
            )}
            {action(
              "No, different agent",
              () =>
                confirm("Permanently dismiss this suggestion for this run?", "Dismiss suggestion", {
                  ...suggested,
                  action: "dismiss",
                }),
              false,
              "outline",
            )}
          </div>
        </div>
      )}
      {profile &&
        action(
          "Remove name",
          () =>
            confirm(
              `Remove ${profile.name}? Earlier alerts and history of this run will also lose the name.`,
              "Confirm removal",
              { ...session, action: "remove" },
            ),
          false,
          "outline",
        )}
      <div role="status" className="empty:hidden">
        {created && !pending && (
          <p>
            Profile {created} was created. The server did not confirm the assignment. Check the
            current name.
            {selected && selected.id !== profile?.id && !active && " To retry, select Assign name."}
          </p>
        )}
        {message}
      </div>
      {active && (
        <div
          className="grid gap-3 rounded-xl border bg-card p-4"
          role="group"
          aria-label="Confirm change"
        >
          <p>{active.text}</p>
          <div className="flex gap-2">
            {action(
              active.button,
              () => save(active.input),
              false,
              active.input.action === "assign" ? "default" : "outline",
            )}
            <Button
              ref={restoreSectionFocus}
              variant="outline"
              aria-disabled={pending}
              onClick={() => {
                if (!pending) {
                  ask(undefined);
                  focusHeading();
                }
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <div className="grid min-w-0 gap-3 rounded-xl border bg-card p-4">
          <label className="grid min-w-0 gap-1">
            Search profiles
            <Input
              disabled={!ready}
              autoComplete="off"
              type="search"
              value={search}
              readOnly={pending}
              onChange={(e) => {
                ask(undefined);
                setCreated("");
                setSearch(e.target.value);
                choose("");
              }}
            />
          </label>
          <label className="grid min-w-0 gap-1">
            Active profile
            <Select
              disabled={!ready}
              autoComplete="off"
              value={selected ? choice : ""}
              onChange={(e) => {
                if (!pending) {
                  ask(undefined);
                  setCreated("");
                  choose(e.target.value);
                }
              }}
            >
              <option value="">
                {options.length ? "Choose a profile" : "No matching profiles"}
              </option>
              {options.map((p) => (
                <option key={p.id} value={key(p)}>
                  {p.name} · {roles[p.role]}
                </option>
              ))}
            </Select>
          </label>
          {action(
            "Assign name",
            () =>
              selected &&
              save({
                ...session,
                action: "assign",
                profileId: selected.id,
                profileRevision: selected.revision,
              }),
            !selected || (!releasedAt && selected.id === profile?.id),
          )}
        </div>
        <div className="grid min-w-0 gap-3 rounded-xl border bg-card p-4">
          <label className="grid min-w-0 gap-1">
            New name
            <Input
              disabled={!ready}
              autoComplete="off"
              value={draft.name}
              readOnly={pending}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label className="grid min-w-0 gap-1">
            Role
            <Select
              disabled={!ready}
              autoComplete="off"
              value={draft.role}
              onChange={(e) => {
                if (!pending)
                  setDraft({ ...draft, role: e.target.value as CreateHerdrProfile["role"] });
              }}
            >
              {Object.entries(roles).map(([code, text]) => (
                <option key={code} value={code}>
                  {text}
                </option>
              ))}
            </Select>
          </label>
          {action(
            "Create and assign",
            () => save(),
            !draft.name.trim() ||
              (draft.name.normalize("NFC").trim() === uncertain &&
                profiles.some((p) => p.name === uncertain)),
          )}
        </div>
      </div>
    </section>
  );
}
