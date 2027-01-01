import { useContext, useEffect, useEffectEvent, useCallback, useRef, useState } from "react";
import { AccessDenied } from "@/components/app/workspace-access";
import { directoryReader } from "@/components/app/directory-read";
import { sendChange } from "@/components/app/projects/send-change";
import { openChannel } from "@/lib/account-events";
import { channelName, readActivity, type ActivitySettings } from "@/components/app/team-sharing";

type Settings = ActivitySettings & { shareWorkStatus: boolean; shareWorkProject: boolean };
export const names = {
  shareOnlinePresence: "Share online presence",
  shareWorkStatus: "Share working or paused status",
  shareWorkProject: "Share active project",
  shareLastActive: "Share last-active range",
};
export type Key = keyof typeof names;
const subjects: Record<Key, string> = {
  shareOnlinePresence: "Online presence sharing",
  shareWorkStatus: "Work status sharing",
  shareWorkProject: "Project sharing",
  shareLastActive: "Last-active sharing",
};
const routes = {
  shareOnlinePresence: "presence",
  shareLastActive: "last-active",
  shareWorkStatus: "work-status",
  shareWorkProject: "work-status",
};
type Result = { key: Key; message: string; value: boolean };

export function usePreferences(
  workspaceId: string,
  userId: string,
  checkDeletion: (activity: ActivitySettings | null) => void,
) {
  const key = channelName(workspaceId, userId);
  const base = "/api/v1/workspaces/" + workspaceId + "/";
  const deny = useContext(AccessDenied);
  const [settings, setSettings] = useState<Settings>();
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState(false);
  const writing = useRef(false);
  const channel = useRef<BroadcastChannel>(null);
  const request = useRef<AbortController>(null);
  const mounted = useRef(false);

  const current = useCallback(
    async (signal: AbortSignal) => {
      const read = directoryReader(signal, deny);
      const [activity, work, account] = await Promise.all([
        readActivity(read, base),
        read(base + "work-status")
          .then((r) => r.json())
          .then((r) => r.data),
        read("/api/v1/me")
          .then((r) => r.json())
          .then((r) => r.data),
      ]);
      if (signal.aborted) throw new Error("Read expired");
      if (account.user.id !== userId) {
        deny?.("Checking access…");
        throw new Error("Account changed");
      }
      if (
        activity.membershipVersion !== work.membershipVersion ||
        typeof work.shareWorkStatus !== "boolean" ||
        typeof work.shareWorkProject !== "boolean"
      )
        throw new Error("Settings changed");
      return {
        ...activity,
        shareWorkStatus: work.shareWorkStatus,
        shareWorkProject: work.shareWorkProject,
      } as Settings;
    },
    [base, deny, userId],
  );

  const needsRead = useEffectEvent((activity: ActivitySettings | null) => {
    if (!settings) return false;
    // Invalidate an old confirmation even if sharing restarts before our full read.
    checkDeletion(activity);
    return (
      !activity ||
      activity.membershipVersion !== settings.membershipVersion ||
      activity.shareLastActive !== settings.shareLastActive ||
      activity.shareOnlinePresence !== settings.shareOnlinePresence
    );
  });

  useEffect(() => {
    mounted.current = true;
    const changes = openChannel(key);
    channel.current = changes;
    async function load() {
      request.current?.abort();
      if (document.visibilityState !== "visible" || writing.current) return;
      const controller = new AbortController();
      request.current = controller;
      try {
        const state = await current(
          AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        );
        if (controller.signal.aborted) return;
        setSettings(state);
        setError(false);
        window.dispatchEvent(
          new CustomEvent(key, {
            detail: {
              membershipVersion: state.membershipVersion,
              enabled: state.shareOnlinePresence || state.shareLastActive,
              signal: false,
            },
          }),
        );
        setResult((previous) =>
          previous && previous.value === state[previous.key] ? previous : undefined,
        );
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    function checked(event: Event) {
      if (needsRead((event as CustomEvent<ActivitySettings | null>).detail)) void load();
    }
    if (changes) changes.onmessage = load;
    window.addEventListener(key + "-checked", checked);
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", load);
    void load();
    return () => {
      mounted.current = false;
      request.current?.abort();
      changes?.close();
      window.removeEventListener(key + "-checked", checked);
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [key, current]);

  async function save(field: Key) {
    if (!settings || error || writing.current) return;
    writing.current = true;
    request.current?.abort();
    setPending(true);
    setResult(undefined);
    const activity = field === "shareOnlinePresence" || field === "shareLastActive";
    if (activity)
      window.dispatchEvent(new CustomEvent(key, { detail: { enabled: false, signal: false } }));
    const value = !settings[field];
    async function change(previous: Settings) {
      if (!mounted.current || document.visibilityState !== "visible") return;
      const before = await current(AbortSignal.timeout(10000));
      if (!mounted.current || document.visibilityState !== "visible") return;
      const { membershipVersion } = before;
      let state = before;
      let switchedOn = false;
      let message = "Sharing settings changed. Check them before you try again.";
      if (
        membershipVersion === previous.membershipVersion &&
        before[field] === previous[field] &&
        (field !== "shareWorkProject" || before.shareWorkStatus) &&
        (field !== "shareWorkStatus" || before.shareWorkProject === previous.shareWorkProject)
      ) {
        const body =
          field === "shareWorkProject"
            ? { membershipVersion, shareWorkStatus: true, shareWorkProject: value }
            : { membershipVersion, [field]: value };
        const outcome = await sendChange<object>(
          base + routes[field],
          "PATCH",
          body,
          "Could not confirm the change.",
          async (response) => {
            if (response.status === 409)
              return { kind: "refused", message: "Your membership changed." };
            if (response.ok) return { kind: "confirmed" };
          },
        );
        if (!mounted.current) return;
        if (outcome.kind === "expired" || outcome.kind === "denied") {
          deny?.("Checking access…");
          return;
        }
        channel.current?.postMessage({ activity });
        if (document.visibilityState !== "visible") {
          setError(true);
          return;
        }
        state = await current(AbortSignal.timeout(10000));
        switchedOn = value && state[field] && state.membershipVersion === membershipVersion;
        if (state.membershipVersion !== membershipVersion) message = "Your membership changed.";
        else if (outcome.kind === "confirmed")
          message = state[field] === value ? "Saved." : "Sharing settings changed.";
        else message = outcome.message;
      }
      if (!mounted.current) return;
      setSettings(state);
      setResult({
        key: field,
        value: state[field],
        message: message + " " + subjects[field] + " is " + (state[field] ? "on." : "off."),
      });
      if (activity)
        window.dispatchEvent(
          new CustomEvent(key, {
            detail: {
              membershipVersion: state.membershipVersion,
              enabled: state.shareOnlinePresence || state.shareLastActive,
              signal: switchedOn,
            },
          }),
        );
    }
    try {
      if (navigator.locks) await navigator.locks.request(key, () => change(settings));
      else await change(settings);
    } catch {
      setError(true);
    } finally {
      writing.current = false;
      setPending(false);
    }
  }
  return { settings, result, pending, save, error };
}
