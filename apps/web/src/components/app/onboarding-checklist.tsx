import type { deriveOnboardingSteps } from "@/modules/onboarding/steps";
import { DismissOnboarding, GetStartedHeading } from "./onboarding-preference";

export function OnboardingChecklist({
  steps,
  focusHeading,
}: {
  steps: ReturnType<typeof deriveOnboardingSteps>;
  focusHeading: boolean;
}) {
  return (
    <section aria-labelledby="get-started" className="grid gap-4 rounded-lg border p-4">
      <header className="grid gap-1">
        <GetStartedHeading focus={focusHeading} />
        <p className="text-sm text-muted-foreground">Start work in your Personal workspace.</p>
        <a href="/getting-started" className="w-fit text-sm underline underline-offset-4">
          Read the getting started guide
        </a>
      </header>
      <ol aria-label="Get started steps" className="grid gap-3">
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
            {!step.done && step.detail && (
              <p className="text-sm text-muted-foreground">{step.detail}</p>
            )}
          </li>
        ))}
      </ol>
      <DismissOnboarding />
    </section>
  );
}
