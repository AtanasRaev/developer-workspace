import { describe, expect, it } from "vitest";
import { deriveOnboardingSteps } from "@/modules/onboarding/steps";

const initial = { workspaceId: "personal", cliStart: false, device: false };
const projects = "/app/workspaces/personal/projects";

describe("onboarding steps", () => {
  it("uses the Personal workspace and leads to project creation for steps without a project", () => {
    const steps = deriveOnboardingSteps(initial);
    expect(steps.filter((step) => step.done).map((step) => step.id)).toEqual(["workspace"]);
    expect(steps.filter((step) => step.optional).map((step) => step.id)).toEqual([
      "cli",
      "github",
      "herdr",
    ]);
    for (const id of ["project", "task", "timer", "cli", "github"]) {
      expect(steps.find((step) => step.id === id)?.href).toBe(`${projects}#create-project-name`);
    }
  });

  it("opens an unfinished timer without marking the web timer step done", () => {
    const steps = deriveOnboardingSteps({
      ...initial,
      projectId: "new-project",
      taskProjectId: "task-project",
      activeTimerProjectId: "timer-project",
    });
    expect(steps.find((step) => step.id === "task")).toMatchObject({
      done: true,
      href: `/app/tasks?tab=personal&project=task-project`,
    });
    expect(steps.find((step) => step.id === "timer")).toMatchObject({
      done: false,
      href: `${projects}/timer-project/time-entries#project-timer`,
    });
  });

  it("marks the matching steps done from saved evidence", () => {
    const steps = deriveOnboardingSteps({
      ...initial,
      projectId: "project",
      taskProjectId: "project",
      webSessionProjectId: "project",
      cliStart: true,
      repositoryProjectId: "linked-project",
      device: true,
    });
    expect(steps.every((step) => step.done)).toBe(true);
    expect(steps.find((step) => step.id === "github")?.href).toBe(
      `${projects}/linked-project/settings#repository-links`,
    );
  });
});
