import { states, tones } from "./herdr-agent-labels";

export const durations = [
  ["working", states.working, tones.working],
  ["waiting", "Blocked", tones.blocked],
  ["idle", states.idle, tones.idle],
  ["done", "Finished", tones.done],
  ["noData", "No observations", "text-primary"],
] as const;
