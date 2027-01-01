import type { LastActivePreference, PresencePreference } from "@devws/contracts";

export type ActivitySettings = LastActivePreference & PresencePreference;
export const channelName = (workspaceId: string, userId: string) =>
  "team-sharing-" + userId + "-" + workspaceId;

export async function readActivity(read: (path: string) => Promise<Response>, base: string) {
  const [online, last] = await Promise.all(
    ["presence", "last-active"].map(async (path) => (await (await read(base + path)).json()).data),
  );
  if (
    online.membershipVersion !== last.membershipVersion ||
    typeof online.shareOnlinePresence !== "boolean" ||
    typeof last.shareLastActive !== "boolean"
  )
    throw new Error("Cannot verify activity settings");
  return { ...online, ...last } as ActivitySettings;
}
