import type { TimerSnapshot } from "@devws/contracts";
import { expect, it } from "vitest";
import {
  hasElapsed,
  hasSavedWork,
  readSnapshot,
  sameDetails,
} from "@/components/app/time-entries/use-timer";
import { matchesTimerAccess, stoppedWithoutWork } from "@/components/app/work-history/time-timer";

const projectId = "00000000-0000-4000-8000-000000000001";
const task = { id: "00000000-0000-4000-8000-000000000002", title: "Check labels" };
const running = {
  revision: 1,
  state: "running",
  projectId,
  projectName: "Atlas",
  projectColor: null,
  projectIcon: null,
  runningSince: "2026-03-16T01:00:00Z",
  serverNow: "2026-03-16T01:00:00.500Z",
  recordedSeconds: 0,
  description: "Street names",
  task,
} satisfies TimerSnapshot;
const idle = {
  ...running,
  revision: 2,
  state: "idle",
  recordedSeconds: 0,
  projectId: null,
  projectName: null,
  runningSince: null,
  description: null,
  task: null,
} satisfies TimerSnapshot;

it("requires the timer sample and both details on Time, including for Teams", () => {
  expect(readSnapshot({ data: running }, false, true)).toEqual(running);
  const old = { revision: 1, state: "running", projectId, projectName: "Atlas" };
  expect(hasElapsed(readSnapshot({ data: old }, true))).toBe(false);
  for (const data of [
    old,
    { ...running, projectId: "invalid" },
    { ...running, description: undefined },
    { ...running, task: undefined },
    { ...running, serverNow: "invalid" },
    { ...running, recordedSeconds: -1 },
    { ...running, task: { id: "invalid", title: "Map" } },
    { ...running, description: 4 },
    { ...idle, task },
  ]) {
    expect(() => readSnapshot({ data }, false, true)).toThrow();
  }
});

it("detects replacements at the same revision and ignores a task rename", () => {
  expect(sameDetails(running, { ...running, description: "New" })).toBe(false);
  expect(sameDetails(running, { ...running, task: null })).toBe(false);
  expect(sameDetails(running, { ...running, task: { ...task, title: "New" } })).toBe(true);
});

it("reports an empty stop only for the corresponding transition with no whole seconds", () => {
  const paused = { ...running, state: "paused", runningSince: null } as const;
  expect(stoppedWithoutWork(paused, idle)).toBe(true);
  expect(stoppedWithoutWork(running, idle)).toBe(true);
  expect(stoppedWithoutWork({ ...paused, recordedSeconds: 1 }, idle)).toBe(false);
  expect(stoppedWithoutWork(running, { ...idle, serverNow: "2026-03-16T01:00:01Z" })).toBe(false);
  expect(stoppedWithoutWork(paused, { ...idle, revision: 4 })).toBe(false);
  expect(stoppedWithoutWork(idle, idle)).toBe(false);
});

it("counts whole seconds at Stop and excludes the wait for a retry", () => {
  const later = { ...idle, serverNow: "2026-03-16T01:00:03Z" };
  expect(hasSavedWork(running, idle)).toBe(false);
  expect(hasSavedWork(running, later)).toBe(true);
  expect(hasSavedWork(running, later, 0)).toBe(false);
  expect(hasSavedWork(running, later, 500)).toBe(true);
  expect(
    hasSavedWork({ ...running, state: "paused", runningSince: null, recordedSeconds: 1 }, later, 0),
  ).toBe(true);
});

it("checks the account and the exact role that Time loaded", () => {
  for (const role of ["ADMIN", "VIEWER", "MEMBER", "OWNER"] as const) {
    const page = { userId: "recorder", role, owner: role === "OWNER" };
    const workspace = { role, ownerId: page.owner ? "recorder" : "other" };
    expect(matchesTimerAccess(page, "recorder", workspace)).toBe(true);
    expect(matchesTimerAccess(page, "other", workspace)).toBe(false);
    expect(
      matchesTimerAccess(page, "recorder", {
        ...workspace,
        role: role === "ADMIN" ? "VIEWER" : "ADMIN",
      }),
    ).toBe(false);
    if (page.owner)
      expect(matchesTimerAccess(page, "recorder", { ...workspace, ownerId: "other" })).toBe(false);
  }
});
