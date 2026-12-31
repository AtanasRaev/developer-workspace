"use client";
import { useCallback, useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Panel, Row } from "@/components/app/settings/panels";
import type { ActivitySettings } from "@/components/app/team-sharing";
import { SavedNotice } from "@/components/app/finance-feedback";
import { Details, Person, useOverview } from "../overview";
import { usePreferences, names, type Key } from "./preferences";

export function Sharing({
  workspaceId,
  userId,
  name,
}: {
  workspaceId: string;
  userId: string;
  name: string;
}) {
  const { snapshot, failed, reload } = useOverview(workspaceId, userId, null, true);
  const own = snapshot?.data[0];
  const confirm = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const lastActive = useRef<HTMLButtonElement>(null);
  const deletion = useRef<ActivitySettings>(undefined);

  const restoringFocus = useRef(false);

  const cancelDeletion = useCallback(() => {
    deletion.current = undefined;
    confirm.current?.close();
  }, []);

  const checkDeletion = useCallback(
    (activity?: ActivitySettings | null) => {
      if (!deletion.current) return;
      if (
        activity?.shareLastActive &&
        activity.membershipVersion === deletion.current.membershipVersion
      )
        return;
      cancelDeletion();
      restoringFocus.current = true;
      (lastActive.current ?? panel.current)?.focus();
    },
    [cancelDeletion],
  );

  const { settings, result, pending, save, error } = usePreferences(
    workspaceId,
    userId,
    checkDeletion,
  );
  useLayoutEffect(() => {
    checkDeletion(error ? null : settings);
    // A failed follow-up read can remove the switch that just received focus.
    if (restoringFocus.current && error && document.activeElement === document.body)
      panel.current?.focus();
    restoringFocus.current = false;
  }, [settings, error, checkDeletion]);

  const hints = {
    shareOnlinePresence:
      "A green dot shows activity on a page of this Team in the last five minutes. Editor activity does not count.",
    shareWorkStatus:
      "Show Working or Paused for a timer in this Team. If you turn this off, you also turn off project sharing.",
    shareWorkProject: settings?.shareWorkStatus
      ? "Show the Team project linked to your work status."
      : "Turn on work status sharing to use this option.",
    shareLastActive:
      "Tracking starts when you turn this on. Only a broad range is shown. Turning it off deletes the stored value.",
  };
  function requestChange(field: Key) {
    if (field === "shareLastActive" && settings?.shareLastActive) {
      deletion.current = settings;
      confirm.current?.showModal();
    } else void change(field);
  }
  async function change(field: Key) {
    await save(field);
    reload();
  }
  return (
    <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[3fr_2fr]">
      <Panel ref={panel} title="My sharing preferences" icon="settings">
        <p className="px-5 py-4 wrap-anywhere text-muted-foreground">
          Only current members of {name} can see what you share here. All switches start off for
          each Team. Personal workspace activity stays private.
        </p>
        {error ? (
          <p role="alert" className="p-5">
            Cannot verify sharing settings.{" "}
            <a className="underline" href={location.pathname}>
              Reload sharing
            </a>
          </p>
        ) : !settings ? (
          <p className="p-5">Loading settings…</p>
        ) : (
          (Object.keys(names) as Key[]).map((field) => (
            <Row
              key={field}
              title={names[field]}
              hint={<span id={field}>{hints[field]}</span>}
              feedback={
                result?.key === field ? (
                  <SavedNotice result={result}>{result.message}</SavedNotice>
                ) : null
              }
            >
              <button
                ref={field === "shareLastActive" ? lastActive : undefined}
                type="button"
                disabled={pending || (field === "shareWorkProject" && !settings.shareWorkStatus)}
                role="switch"
                aria-checked={settings[field]}
                aria-label={names[field]}
                aria-describedby={field}
                className="group flex h-6 w-11 shrink-0 items-center rounded-full bg-muted-foreground p-1 disabled:opacity-70 aria-checked:bg-primary"
                onClick={(event) => {
                  if (event.detail < 2) requestChange(field);
                }}
              >
                <span className="size-4 rounded-full bg-primary-foreground group-aria-checked:translate-x-5" />
              </button>
            </Row>
          ))
        )}
      </Panel>
      <Panel title="How you appear to teammates" icon="team">
        <div className="grid gap-3 p-5">
          {failed && <p role="alert">Live status is unavailable.</p>}
          {own ? (
            <>
              <Person member={own} />
              <Details member={own} />
            </>
          ) : (
            !failed && <p>Loading status…</p>
          )}
        </div>
      </Panel>
      <Dialog
        ref={confirm}
        onCancel={cancelDeletion}
        aria-labelledby="stop-title"
        className="gap-4 wrap-anywhere open:grid"
      >
        <h2 className="text-lg font-semibold" id="stop-title">
          Stop sharing last active?
        </h2>
        <p>
          This deletes your stored last-active value for {name}. If you turn sharing on again,
          tracking starts from that point.
        </p>
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="outline" onClick={cancelDeletion}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              if (!deletion.current) return;
              cancelDeletion();
              void change("shareLastActive");
            }}
          >
            Turn off and delete
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
