import type { HerdrAssignmentInput, HerdrProfileSession } from "@devws/contracts/herdr-profiles";
import type { listProfiles } from "@/modules/herdr/profiles";
import { assignmentVersion } from "./herdr-agent-labels";
import { shortHerdrId } from "./herdr-format";

export type Name = Awaited<ReturnType<typeof listProfiles>>["data"][number];
export type Batch = Extract<HerdrAssignmentInput, { action: "confirm" }>;
type Device = { id: string; name?: string | null; profileSessions?: HerdrProfileSession[] };

export function suggestions(devices: Device[]) {
  return devices.flatMap((device) =>
    (device.profileSessions ?? []).flatMap((run) => {
      const { suggestion, deviceId, agentSessionId, firstStreamId, assignmentRevision } = run;
      if (!suggestion || run.ended) return [];
      const { profile, profileRevision, previousSessionId } = suggestion;
      const item = {
        deviceId,
        agentSessionId,
        firstStreamId,
        assignmentRevision,
        profileId: profile.id,
        profileRevision,
        previousSessionId,
      };
      return [
        {
          key: deviceId + "/" + agentSessionId + "/" + assignmentVersion(run),
          device: device.name || shortHerdrId(device.id),
          suggestion,
          item,
        },
      ];
    }),
  );
}

export type Change =
  | Batch
  | { action: "create"; name: string; role: Name["role"] }
  | { action: "edit"; entry: Name; name: string; role: Name["role"] }
  | { action: "archive" | "restore" | "delete"; entry: Name };

export function requestFor(change: Change) {
  const { action } = change;
  if (action === "confirm") return { method: "POST", suffix: "/assignments", body: change };
  if (action === "create")
    return { method: "POST", suffix: "", body: { name: change.name, role: change.role } };
  const { id, revision } = change.entry;
  const suffix = "/" + id;
  if (action === "delete") return { method: "DELETE", suffix, body: { revision } };
  const body =
    action === "edit"
      ? { name: change.name, role: change.role }
      : { archived: action === "archive" };
  return { method: "PATCH", suffix, body: { revision, ...body } };
}
