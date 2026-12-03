"use client";

import type { CreateTimeEntryInput } from "@devws/contracts";
import {
  PositiveTimeEntryInterval,
  TimeEntryId,
  TimeEntryRevision,
} from "@devws/contracts/time-entry-values";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MutationFeedback, SAVE_NO_SCRIPT, useResourceMutation } from "../resource-mutation";
import { BillableCheckbox } from "./billable-checkbox";
import { type LocalTimeFieldValue, resolveLocalTime, selectTimeInstant } from "./local-time";

type Field = "Start" | "End";
interface EditableEntry {
  revision: number;
  start: LocalTimeFieldValue;
  end: LocalTimeFieldValue;
  billable: boolean | null;
}

const EMPTY_TIME: LocalTimeFieldValue = {
  value: "",
  selectedInstant: "",
  result: { kind: "invalid" },
};

function TimeField({
  label,
  state,
  invalid,
  onChangeText,
  onSelectInstant,
}: {
  label: Field;
  state: LocalTimeFieldValue;
  invalid: boolean;
  onChangeText: (value: string) => void;
  onSelectInstant: (instant: string) => void;
}) {
  const fieldId = `time-entry-${label.toLowerCase()}`;
  const { value, result, selectedInstant } = state;
  const needsOffset = result.kind === "valid" && result.choices.length > 1;
  const invalidOffset = invalid && needsOffset && !selectedInstant;
  const invalidTime = invalid && !invalidOffset;

  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={fieldId}>{label}</Label>
      <Input
        name={label.toLowerCase()}
        id={fieldId}
        value={value}
        onChange={(event) => onChangeText(event.target.value)}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-describedby={invalidTime ? "time-entry-hint time-entry-error" : "time-entry-hint"}
        aria-invalid={invalidTime || undefined}
        required
      />
      {needsOffset ? (
        <>
          <Label htmlFor={`${fieldId}-offset`}>{label} UTC offset</Label>
          <select
            id={`${fieldId}-offset`}
            value={selectedInstant}
            onChange={(event) => onSelectInstant(event.target.value)}
            aria-describedby={
              invalidOffset ? `${fieldId}-offset-hint time-entry-error` : `${fieldId}-offset-hint`
            }
            aria-invalid={invalidOffset || undefined}
            className="h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring aria-invalid:border-destructive md:text-sm"
          >
            <option value="">Select an offset</option>
            {result.choices.map(({ instant, offset }) => (
              <option key={instant} value={instant}>
                UTC{offset}
              </option>
            ))}
          </select>
          <p id={`${fieldId}-offset-hint`} className="text-sm text-muted-foreground">
            This local time occurs twice. Select the offset for your entry.
          </p>
        </>
      ) : null}
    </div>
  );
}

export function TimeEntryForm({
  apiPath,
  pagePath,
  timeZone,
  entry,
}: {
  apiPath: string;
  pagePath: string;
  timeZone: string;
  entry?: EditableEntry;
}) {
  const router = useRouter();
  const [navigating, startNavigation] = useTransition();
  const { issue, setIssue, pending, blocked, refresh, submit } = useResourceMutation(
    TimeEntryId,
    TimeEntryRevision,
  );
  const attempt = useRef<CreateTimeEntryInput | null>(null);
  const [start, setStart] = useState(entry?.start ?? EMPTY_TIME);
  const [end, setEnd] = useState(entry?.end ?? EMPTY_TIME);
  const [billable, setBillable] = useState(entry ? entry.billable : false);
  const [invalidField, setInvalidField] = useState<Field>();
  const [unchanged, setUnchanged] = useState(false);
  const [retryOnly, setRetryOnly] = useState(false);
  const disabled = pending || blocked || navigating;
  const reloadLabel = entry ? "Reload time entry" : "Reload time entries";

  function invalidate(field: Field, message: string) {
    setInvalidField(field);
    setIssue({ kind: "invalid", message });
  }

  function readTime(field: Field, { result, selectedInstant }: LocalTimeFieldValue) {
    const instant = selectTimeInstant(result, selectedInstant);
    if (instant) return instant;

    if (result.kind === "gap") {
      invalidate(field, `${field} does not exist in ${timeZone}. Enter another time.`);
    } else if (result.kind === "unsupported-zone") {
      invalidate(field, `This browser cannot use the configured time zone ${timeZone}.`);
    } else if (result.kind === "valid" && result.choices.length > 1 && !selectedInstant) {
      invalidate(field, `Select a UTC offset for ${field.toLowerCase()}.`);
    } else {
      invalidate(field, `Enter a valid ${field.toLowerCase()} date and time.`);
    }
  }

  function setField(field: Field, state: LocalTimeFieldValue) {
    if (field === "Start") setStart(state);
    else setEnd(state);

    if (issue?.kind === "invalid" && (invalidField === undefined || invalidField === field)) {
      setIssue(null);
      setInvalidField(undefined);
    }
  }

  function changeFieldText(field: Field, value: string) {
    setField(field, { value, selectedInstant: "", result: resolveLocalTime(value, timeZone) });
  }

  function describeIssue(status: 400 | 409, code: string | undefined): string | undefined {
    if (status === 409 && code === "overlap" && !retryOnly) {
      return "This interval overlaps another time entry. Change the start or end and try again.";
    }
    if (status === 409 && code === "timer_overlap" && !retryOnly) {
      return "This interval overlaps work in the unfinished timer. Change the start or end and try again.";
    }
    if (status === 400 && code === "future_timestamp") {
      setInvalidField("End");
      return "End cannot be in the future.";
    }
  }

  async function saveEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;

    setUnchanged(false);
    setInvalidField(undefined);
    if (!entry && attempt.current) {
      await createEntry(attempt.current);
      return;
    }

    const startsAt = readTime("Start", start);
    if (!startsAt) return;
    const endsAt = readTime("End", end);
    if (!endsAt) return;
    if (!PositiveTimeEntryInterval.safeParse([startsAt, endsAt]).success) {
      invalidate("End", "End must be after start.");
      return;
    }

    if (!entry) {
      attempt.current = {
        creationKey: crypto.randomUUID(),
        startsAt,
        endsAt,
        billable: billable === true,
      };
      await createEntry(attempt.current);
      return;
    }

    await submit(
      "PATCH",
      apiPath,
      { startsAt, endsAt, revision: entry.revision, billable: billable ?? undefined },
      "The time entry or project changed. Reload the time entry before you edit again.",
      (saved) => {
        setUnchanged(saved.revision === entry.revision);
        refresh();
      },
      describeIssue,
    );
  }

  async function createEntry(payload: CreateTimeEntryInput) {
    const outcome = await submit(
      "POST",
      apiPath,
      payload,
      "The request may already be saved, or the project changed. Reload the time entries to check the result.",
      (saved) => startNavigation(() => router.push(`${pagePath}/${saved.id}`)),
      describeIssue,
    );
    if (outcome === "unknown") setRetryOnly(true);
    if (!retryOnly && (outcome === "invalid" || outcome === "rejected")) attempt.current = null;
  }

  function reload() {
    attempt.current = null;
    setRetryOnly(false);
    setUnchanged(false);
    setInvalidField(undefined);
    setStart(entry?.start ?? EMPTY_TIME);
    setEnd(entry?.end ?? EMPTY_TIME);
    setBillable(entry ? entry.billable : false);
    refresh(entry ? undefined : pagePath);
  }

  return (
    <form
      method="post"
      action={pagePath}
      onSubmit={saveEntry}
      aria-busy={pending || navigating}
      className="grid min-w-0 gap-4 rounded-lg border border-border p-4"
    >
      <noscript>
        <p className="text-sm">{SAVE_NO_SCRIPT}</p>
      </noscript>
      <MutationFeedback
        alertId="time-entry-error"
        issue={issue}
        reloadLabel={reloadLabel}
        onReload={reload}
        pending={pending}
      />
      {unchanged ? (
        <p role="status" className="text-sm">
          No changes to save.
        </p>
      ) : null}
      <p id="time-entry-hint" className="text-sm text-muted-foreground">
        Enter local dates and times in {timeZone}. Use YYYY-MM-DD HH:mm:ss. Seconds are optional.
      </p>
      <fieldset disabled={disabled || retryOnly} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <TimeField
          label="Start"
          state={start}
          invalid={invalidField === "Start"}
          onChangeText={(value) => changeFieldText("Start", value)}
          onSelectInstant={(selectedInstant) => setField("Start", { ...start, selectedInstant })}
        />
        <TimeField
          label="End"
          state={end}
          invalid={invalidField === "End"}
          onChangeText={(value) => changeFieldText("End", value)}
          onSelectInstant={(selectedInstant) => setField("End", { ...end, selectedInstant })}
        />
        <div className="grid gap-2 sm:col-span-2">
          {entry?.billable === null ? (
            <>
              <Label htmlFor="time-entry-billing">Billing status</Label>
              <select
                id="time-entry-billing"
                name="billing"
                value={String(billable)}
                onChange={(event) =>
                  setBillable(event.target.value === "null" ? null : event.target.value === "true")
                }
                className="h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring sm:w-fit md:text-sm"
              >
                <option value="null">Unreviewed</option>
                <option value="false">Non-billable</option>
                <option value="true">Billable</option>
              </select>
            </>
          ) : (
            <BillableCheckbox checked={billable === true} onChange={setBillable} />
          )}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={disabled}>
          {pending || navigating ? "Saving…" : entry ? "Save correction" : "Create time entry"}
        </Button>
        {retryOnly && !blocked ? (
          <Button type="button" variant="outline" disabled={disabled} onClick={reload}>
            {reloadLabel}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
