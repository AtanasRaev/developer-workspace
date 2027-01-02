"use client";
import { checklistDisplay } from "./checklist-display";
import { useHydrated } from "./use-hydrated";
import { ProgressBar } from "../ui/summary";
import { useEffect, useState } from "react";
import { deriveOnboardingSteps } from "@/modules/onboarding/steps";
import { DismissOnboarding } from "./onboarding-preference";

export function OnboardingChecklist({
  evidence,
  restore,
  requested,
  projectId,
  webSessionProjectId,
}: {
  restore: boolean;
  requested: boolean;
  projectId?: string;
  webSessionProjectId?: string;
  evidence: Parameters<typeof deriveOnboardingSteps>[0];
}) {
  const [hidden, hide] = useState(false);
  const ready = useHydrated();
  const steps = deriveOnboardingSteps({
    ...evidence,
    projectId: evidence.projectId ?? projectId,
    webSessionProjectId: evidence.webSessionProjectId ?? webSessionProjectId,
  });
  const required = steps.filter((step) => !step.optional);
  const next = required.find((step) => !step.done);
  const done = required.filter((step) => step.done).length;
  const show = requested || (ready && checklistDisplay() === "show");
  useEffect(() => {
    if (!ready || hidden) return;
    if (next?.id) checklistDisplay("reset");
    else checklistDisplay(show ? "show" : "complete");
  }, [ready, hidden, next?.id, show]);
  if (hidden || (!next && !show)) return null;
  return (
    <section
      aria-labelledby="get-started"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border bg-card px-4 py-2 text-sm"
    >
      <h2 id="get-started" tabIndex={-1} className="font-semibold">
        Get started
      </h2>
      <span className="flex items-center gap-2 text-xs text-muted-foreground max-sm:order-1">
        <ProgressBar done={done} total={required.length} />
        {done} of {required.length} required
      </span>
      {next && (
        <a className="text-accent-foreground hover:underline max-sm:order-2" href={next.href}>
          {next.action}
        </a>
      )}
      <details
        className="order-last contents open:[&::details-content]:contents"
        open={requested || !next}
      >
        <summary className="min-h-6 cursor-pointer rounded-md py-1 text-xs text-muted-foreground max-sm:order-2">
          Show details
        </summary>
        <div className="order-last grid w-full gap-3 border-t py-2">
          <p>
            Start work in your Personal workspace.{" "}
            <a href="/getting-started" className="underline">
              Read the getting started guide
            </a>
          </p>
          <ol aria-label="Get started steps" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {steps.map((step) => (
              <li key={step.id} className="grid gap-1">
                <h3 className="text-sm font-semibold">
                  {step.label}
                  {step.optional && " (optional)"}
                </h3>
                <p className="text-sm text-muted-foreground">{step.done ? "Done" : "To do"}</p>
                <a href={step.href} className="w-fit text-sm underline underline-offset-4">
                  {step.action}
                </a>
              </li>
            ))}
          </ol>
        </div>
      </details>
      <div className="ml-auto">
        <DismissOnboarding
          restore={restore}
          dismiss={() => {
            checklistDisplay("reset");
            hide(true);
          }}
        />
      </div>
    </section>
  );
}
