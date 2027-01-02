"use client";
import type { MeResponse } from "@devws/contracts";
import { Suspense, use, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { useApiMutation } from "../resource-mutation";
import { useHydrated } from "../use-hydrated";
import { checklistDisplay, showChecklist } from "../checklist-display";
import { Panel, Row } from "./panels";

type Values = MeResponse["preferences"] & {
  hidden: boolean;
  attention: boolean;
  errors: boolean;
  finished: boolean;
};
type Key = keyof Values;
const notifications = [
  ["attention", "Needs attention", "An agent needs your input."],
  ["errors", "Verified errors", "An agent reports an error."],
  ["finished", "Finished turns", "An agent completes a turn."],
] as const;
const themes = [
  ["SYSTEM", "System"],
  ["LIGHT", "Light"],
  ["DARK", "Dark"],
] as const;

type Completion = Promise<boolean | null>;

function Checklist({
  complete,
  children,
}: {
  complete: Completion;
  children: (done: boolean) => ReactNode;
}) {
  const done = use(complete);
  return done === null ? (
    <Row title="Show checklist" hint="Could not load checklist." />
  ) : (
    children(done)
  );
}

export function Preferences({
  initial,
  complete,
  zones,
  currencies,
}: {
  initial: Values;
  complete: Completion;
  zones: string[];
  currencies: readonly string[];
}) {
  const ready = useHydrated();
  const [values, setValues] = useState(initial);
  const [active, setActive] = useState<Key>();
  const control = useRef<HTMLElement | null>(null);
  const { submit, issue, pending } = useApiMutation((data) => data);
  const disabled = !ready || pending;
  useLayoutEffect(() => {
    if (!pending && control.current) {
      if (document.activeElement === document.body) control.current.focus();
      control.current = null;
    }
  }, [pending]);

  async function save(key: Key, value: string | boolean, target: HTMLElement) {
    if (disabled) return;
    control.current = target;
    setActive(key);
    const path =
      key === "hidden"
        ? "/api/v1/account/onboarding"
        : typeof value === "boolean"
          ? "/api/v1/account/herdr-alerts"
          : "/api/v1/me/preferences";
    await submit(
      "PATCH",
      path,
      { [key]: value },
      "",
      (data) => {
        if (!data || typeof data !== "object" || !Object.hasOwn(data, key))
          throw new Error("Missing preference.");
        const saved = (data as Values)[key];
        if (typeof saved !== typeof value) throw new Error("Invalid preference.");
        if (key === "appearance") {
          if (saved === "SYSTEM") document.documentElement.removeAttribute("data-theme");
          else if (saved === "DARK" || saved === "LIGHT")
            document.documentElement.dataset.theme = saved.toLowerCase();
          else throw new Error("Invalid theme.");
        }
        if (key === "hidden") checklistDisplay(saved ? "reset" : "show");
        setValues((previous) => ({ ...previous, [key]: saved }));
      },
      () => "Choose a different value and try again.",
    );
  }
  function feedback(key: Key, title: string) {
    if (active !== key) return;
    return issue ? (
      <p role="alert" className="text-destructive">
        {issue.message}
      </p>
    ) : (
      <p role="status" className="text-muted-foreground">
        {pending ? "Saving…" : title + " saved."}
      </p>
    );
  }
  function toggle(
    key: "hidden" | "attention" | "errors" | "finished",
    title: string,
    hint: string,
    done = false,
  ) {
    const checked = key === "hidden" ? showChecklist(values.hidden, done, ready) : values[key];
    return (
      <Row key={key} title={title} hint={hint} feedback={feedback(key, title)}>
        <button
          type="button"
          disabled={disabled}
          role="switch"
          aria-label={title}
          aria-checked={checked}
          className="group flex h-6 w-11 shrink-0 items-center rounded-full bg-muted-foreground p-1 disabled:opacity-70 aria-checked:bg-primary"
          onClick={(event) => save(key, key === "hidden" ? checked : !checked, event.currentTarget)}
        >
          <span className="size-4 rounded-full bg-primary-foreground group-aria-checked:translate-x-5" />
        </button>
      </Row>
    );
  }
  function select(
    key: "timezone" | "currency",
    title: string,
    hint: string,
    options: readonly string[],
  ) {
    return (
      <Row title={title} hint={hint} feedback={feedback(key, title)}>
        <Select
          aria-label={title}
          className="max-w-full truncate"
          value={values[key]}
          disabled={disabled}
          onChange={(event) => save(key, event.target.value, event.currentTarget)}
        >
          {!options.includes(values[key]) && <option disabled>{values[key]}</option>}
          {options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </Select>
      </Row>
    );
  }
  return (
    <div className="grid min-w-0 items-start gap-5 lg:grid-cols-2">
      <div className="grid min-w-0 gap-5">
        <Panel title="Appearance" icon="sun">
          <Row
            title="Theme"
            hint="System follows your device setting."
            feedback={feedback("appearance", "Theme")}
          >
            <div
              role="group"
              aria-label="Theme"
              className="flex flex-wrap gap-1 rounded-xl border p-1"
            >
              {themes.map(([value, title]) => (
                <Button
                  key={value}
                  className="border-0 px-2 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                  variant="outline"
                  aria-pressed={values.appearance === value}
                  disabled={disabled}
                  onClick={(event) => save("appearance", value, event.currentTarget)}
                >
                  {title}
                </Button>
              ))}
            </div>
          </Row>
        </Panel>
        <Panel title="Region" icon="orbit">
          {select(
            "timezone",
            "Time zone",
            "DevAxis uses this time zone for dates and time entries.",
            zones,
          )}
          {select(
            "currency",
            "Default currency",
            "Existing amounts keep their original currency.",
            currencies,
          )}
        </Panel>
      </div>
      <div className="grid min-w-0 gap-5">
        <Panel title="Onboarding" icon="report">
          <Suspense fallback={<Row title="Show checklist" hint="Loading checklist…" />}>
            <Checklist complete={complete}>
              {(done) => toggle("hidden", "Show checklist", "Show setup steps on Overview.", done)}
            </Checklist>
          </Suspense>
        </Panel>
        <div id="agent-notifications">
          <Panel title="AI agent notifications" icon="activity">
            {notifications.map(([key, title, hint]) => toggle(key, title, hint))}
            <p className="px-5 py-4 text-muted-foreground">
              Notifications appear only inside DevAxis.
            </p>
          </Panel>
        </div>
      </div>
    </div>
  );
}
