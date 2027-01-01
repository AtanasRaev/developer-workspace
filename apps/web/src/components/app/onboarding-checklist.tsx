"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { TimerSnapshot } from "@devws/contracts";
import type { deriveOnboardingSteps } from "@/modules/onboarding/steps";
import { DismissOnboarding } from "./onboarding-preference";

export function OnboardingChecklist({
  steps,
  restore,
  hasProject,
  created,
  timer,
}: {
  restore: boolean;
  hasProject: boolean;
  created?: string;
  timer?: TimerSnapshot;
  steps: ReturnType<typeof deriveOnboardingSteps>;
}) {
  const [hidden, hide] = useState(false);
  const router = useRouter();
  // Refresh on new evidence only. A stop with no whole seconds can leave the step open.
  const seen = useRef<{ project: boolean; created?: string; timer?: TimerSnapshot }>({
    project: false,
  });
  useEffect(() => {
    if (hidden) return;
    const before = seen.current;
    const project = hasProject || !!created;
    const firstProject = (project && !before.project) || (created && created !== before.created);
    const stopped =
      timer?.state === "idle" && before.timer && timer.revision !== before.timer.revision;
    seen.current = { project, created: created ?? before.created, timer };
    if (
      steps.some(
        (step) =>
          !step.done &&
          ((step.id === "project" && firstProject) || (step.id === "timer" && stopped)),
      )
    )
      router.refresh();
  }, [steps, hidden, hasProject, created, timer, router]);
  if (hidden) return null;
  return (
    <section aria-labelledby="get-started" className="grid gap-4 rounded-xl border bg-card p-4">
      <header className="grid gap-1">
        <h2 id="get-started" tabIndex={-1} className="text-xl font-semibold">
          Get started
        </h2>
        <p className="text-sm text-muted-foreground">Start work in your Personal workspace.</p>
        <a href="/getting-started" className="w-fit text-sm underline underline-offset-4">
          Read the getting started guide
        </a>
      </header>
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
      <DismissOnboarding restore={restore} dismiss={() => hide(true)} />
    </section>
  );
}
