import {
  SetTimerDetailsInput,
  GitContext,
  TimerSnapshot,
  UpdateTimerInput,
} from "@devws/contracts";
import { describe, expect, it } from "vitest";

const requestKey = "1bf0896f-4ca7-486b-9347-e14260a51d10";
const projectId = "688daf12-b2fa-4402-b3d2-b9fbf013acc5";
const input = { revision: 0, requestKey };

describe("timer contracts", () => {
  it("only accepts a project on start", () => {
    expect(UpdateTimerInput.safeParse({ ...input, action: "start", projectId }).success).toBe(true);
    for (const action of ["pause", "resume", "stop"]) {
      expect(UpdateTimerInput.safeParse({ ...input, action }).success).toBe(true);
      expect(UpdateTimerInput.safeParse({ ...input, action, projectId }).success).toBe(false);
    }
    expect(UpdateTimerInput.safeParse({ ...input, action: "start" }).success).toBe(false);
  });

  it("rejects client clock values, malformed keys, and invalid revisions", () => {
    const stop = { ...input, action: "stop" };
    for (const extra of [
      { stoppedAt: "2025-01-01T12:00:00Z" },
      { durationSeconds: 100 },
      { requestKey: "x" },
      { revision: -1 },
      { revision: 0.1 },
    ]) {
      expect(UpdateTimerInput.safeParse({ ...stop, ...extra }).success).toBe(false);
    }
  });

  it("accepts a boolean billable flag only on stop", () => {
    expect(UpdateTimerInput.safeParse({ ...input, action: "stop", billable: true }).success).toBe(
      true,
    );
    expect(UpdateTimerInput.safeParse({ ...input, action: "stop", billable: null }).success).toBe(
      false,
    );
    for (const action of ["start", "pause", "resume"]) {
      const request = action === "start" ? { ...input, action, projectId } : { ...input, action };
      expect(UpdateTimerInput.safeParse({ ...request, billable: false }).success).toBe(false);
    }
  });

  it("keeps the branch spelling and permits only bounded context on start", () => {
    const branch = "Feature/e\u0301-<tag>";
    for (const gitContext of [
      { state: "named", branch },
      { state: "unborn", branch },
      { state: "detached" },
    ]) {
      expect(GitContext.parse(gitContext)).toEqual(gitContext);
      expect(UpdateTimerInput.parse({ ...input, action: "start", projectId, gitContext })).toEqual({
        ...input,
        action: "start",
        projectId,
        gitContext,
      });
      expect(UpdateTimerInput.safeParse({ ...input, action: "stop", gitContext }).success).toBe(
        false,
      );
    }
    for (const invalid of [
      "",
      "a".repeat(201),
      "é\u202e",
      "a\uD800",
      "prefix/../branch",
      "word\nwrap",
    ]) {
      expect(GitContext.safeParse({ state: "named", branch: invalid }).success).toBe(false);
    }
    expect(GitContext.safeParse({ state: "detached", oid: "not-sent" }).success).toBe(false);
  });

  it("requires a whole-second start on a running snapshot", () => {
    const running = {
      revision: 2,
      state: "running",
      projectId,
      projectName: "Project",
      projectColor: null,
      projectIcon: null,
      recordedSeconds: 3,
      serverNow: "2025-01-01T12:00:01.123Z",
      runningSince: "2025-01-01T12:00:00Z",
    };
    expect(TimerSnapshot.safeParse(running).success).toBe(true);
    expect(TimerSnapshot.safeParse({ ...running, runningSince: null }).success).toBe(false);
    expect(
      TimerSnapshot.safeParse({ ...running, runningSince: "2025-01-01T12:00:00.500Z" }).success,
    ).toBe(false);
    expect(
      TimerSnapshot.safeParse({ ...running, state: "paused", runningSince: null }).success,
    ).toBe(true);
    expect(TimerSnapshot.safeParse({ ...running, state: "paused" }).success).toBe(false);
  });
});

it("accepts only trimmed single-line work after normalization and counts Unicode characters", () => {
  const valid = { revision: 0, taskId: null, description: "🙂".repeat(200) };
  expect(
    SetTimerDetailsInput.parse({ ...valid, description: " " + valid.description + " " }),
  ).toEqual(valid);
  expect(SetTimerDetailsInput.parse({ ...valid, description: "   " }).description).toBeNull();
  for (const description of [
    valid.description + "a",
    "a\n",
    "\tb",
    "\r",
    "a\u0085",
    "\ud800",
    "\u2028",
    "\u2029",
    "\u202e",
    "\u2066",
    "\u061c",
    "\u200f",
  ]) {
    expect(SetTimerDetailsInput.safeParse({ ...valid, description }).success).toBe(false);
  }
  for (const key of Object.keys(valid))
    expect(SetTimerDetailsInput.safeParse({ ...valid, [key]: undefined }).success).toBe(false);
});
