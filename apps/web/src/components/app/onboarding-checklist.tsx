"use client";
import { useState } from "react";
import { deriveOnboardingSteps } from "@/modules/onboarding/steps";
import { DismissOnboarding } from "./onboarding-preference";

export function OnboardingChecklist({
  evidence,
  restore,
  projectId,
  webSessionProjectId,
}: {
  restore: boolean;
  projectId?: string;
  webSessionProjectId?: string;
  evidence: Parameters<typeof deriveOnboardingSteps>[0];
}) {
  const [hidden, hide] = useState(false);
  if (hidden) return null;
  const steps = deriveOnboardingSteps({
    ...evidence,
    projectId: evidence.projectId ?? projectId,
    webSessionProjectId: evidence.webSessionProjectId ?? webSessionProjectId,
  });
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
