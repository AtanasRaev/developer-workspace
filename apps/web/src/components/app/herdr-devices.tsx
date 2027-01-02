"use client";
import { PageHead } from "@/components/app/shell/page-head";

import { connectionsChanged, useConnectionChange } from "@/lib/api/connection-status";
import { apiFetch } from "@/lib/api/client";
import type { HerdrDeviceItem as Device } from "@devws/contracts/herdr-values";
import { type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { directoryReader } from "./directory-read";
import { coverageLabels, freshnessLabels } from "./herdr-agent-labels";
import { Credential } from "./herdr-credential";
import {
  type Edit,
  type Snapshot,
  deviceLabels,
  readDevices,
  readStatus,
  unchanged,
  validDevice,
} from "./herdr-device-data";
import { formatHerdrTimestamp, revokeDeviceName } from "./herdr-format";
import { AgentTabs } from "./herdr-navigation";
import { useHerdrVisibility } from "./use-herdr-visibility";
import { useHydrated } from "./use-hydrated";
import { useRowPointerGuard } from "./use-row-pointer-guard";
import { useLeaveWarning } from "./work-history/use-leave-warning";
import { AccessDenied, useWorkspaceDenial } from "./workspace-access";

type Props = { initial: Snapshot; workspaceId: string; userId: string; children: ReactNode };
type Change =
  | { method: "POST"; name?: string }
  | { method: "PATCH" | "DELETE"; edit: Edit; name?: string | null };
type Result = { id?: string; label?: string; text: string };

const panel = "grid min-w-0 gap-4 rounded-xl border bg-card p-4";
const controls = "flex flex-wrap items-center gap-2";
const link = "font-medium text-accent-foreground underline underline-offset-4";
const limit = "Enter a visible name of 1 to 60 characters. Do not use control characters.";
const stale = "This device changed. Cancel and check the new details.";
const time = (value: string) => <time dateTime={value}>{formatHerdrTimestamp(value)}</time>;

export function HerdrDevices({ initial, workspaceId, userId, children }: Props) {
  const [{ devices, monitoring, unread }, setPage] = useState(initial);
  const [edit, setEdit] = useState<Edit>();
  const [name, setName] = useState("");
  const [issued, setIssued] = useState("");
  const credential = useRef<((value: string) => void) | null>(null);
  const credentialRevoked = devices.some((device) => device.id === issued && device.revokedAt);
  const [result, tell] = useState<Result>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null);
  const denied = useWorkspaceDenial();
  const deny = useContext(AccessDenied);
  const ready = useHydrated();
  const blocked = !ready || busy || failed;
  useLeaveWarning(!!issued && !credentialRevoked);
  useLeaveWarning(!!name);
  useLeaveWarning(!!edit && edit.name !== (edit.device.name ?? ""));
  useHerdrVisibility(userId, "", false, () => {});
  useLayoutEffect(() => {
    const abort = () => running.current?.abort();
    const clearCredential = () => setIssued("");
    window.addEventListener("popstate", clearCredential);
    window.addEventListener("pagehide", abort);
    return () => {
      abort();
      window.removeEventListener("popstate", clearCredential);
      window.removeEventListener("pagehide", abort);
    };
  }, []);

  const path = "/api/v1/workspaces/" + workspaceId + "/herdr-devices";
  const labels = deviceLabels(devices);
  const states = new Map(monitoring.devices.map((device) => [device.id, device]));
  const active = devices.filter((d) => !d.revokedAt);
  const revoked = devices.filter((d) => d.revokedAt);
  const pointer = useRowPointerGuard(
    JSON.stringify(devices.map((d) => [d.id, d.name, d.revokedAt, states.get(d.id)])),
  );
  const changed = edit && !unchanged(edit, devices, labels);

  function open(device: Device, action: Edit["action"]) {
    if (edit || blocked) return;
    flushSync(() => {
      tell(undefined);
      setEdit({ device, label: labels.get(device.id)!, action, name: device.name ?? "" });
    });
    document.getElementById("edit-device")?.focus();
  }

  function cancel() {
    if (!edit || busy) return;
    flushSync(() => {
      setEdit(undefined);
      tell(undefined);
    });
    const { id } = edit.device;
    (document.getElementById(edit.action + id) ?? document.getElementById("rename" + id))?.focus();
  }

  async function save(change: Change, signal: AbortSignal): Promise<string | Device> {
    const { method, name } = change;
    const enrolling = method === "POST";
    const id = enrolling ? "" : change.edit.device.id;
    const response = await apiFetch(id ? path + "/" + id : path, {
      method,
      signal,
      cache: "no-store",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(enrolling ? { enroll: true, name } : { name }),
    });
    if (!response.ok && (await denied(response.clone(), signal))) return "";
    const { data, error } = await response.json();
    signal.throwIfAborted();
    if (error && [400, 404, 409, 429].includes(response.status))
      return (
        "The server refused the change. " +
        (response.status === 400 && method !== "DELETE"
          ? limit
          : response.status === 429
            ? "Wait a minute before you try again."
            : "Check the device list.")
      );
    if (
      error ||
      response.status !== (enrolling ? 201 : 200) ||
      !validDevice(data) ||
      (id && data.id !== id)
    )
      throw new Error();
    if (method === "DELETE") {
      if (!data.revokedAt) throw new Error();
    } else if (data.name !== (name?.trim() ?? null)) throw new Error();

    if (enrolling) {
      if (
        typeof data.credential !== "string" ||
        !data.credential.startsWith("herdr1." + data.id + ".") ||
        !/^herdr1\.[^.]+\.[A-Za-z0-9_-]{43}$/.test(data.credential)
      )
        throw new Error();
      // Keep the value only in this document's input, outside React and the router.
      flushSync(() => {
        setIssued(data.id);
        setName("");
      });
      credential.current!(data.credential);
      return "";
    }
    return data;
  }

  async function refresh(change?: Change, fromBar = false) {
    if (running.current || !ready || (change && (blocked || changed))) return;
    const controller = new AbortController();
    running.current = controller;
    const signal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    setBusy(true);
    let text = "";
    let notified = fromBar;
    function notify() {
      if (!notified) connectionsChanged("page");
      notified = true;
    }
    const target = change && change.method !== "POST" ? change.edit : undefined;
    const subject = target ?? edit;
    const id = subject?.device.id;

    let announced = false;
    function showResult() {
      if (!text || announced) return;
      announced = true;
      flushSync(() => tell({ id, label: subject?.label, text }));
      const heading = id ? document.getElementById("device-" + id) : null;
      const message = document.getElementById("device-result");
      (heading || message)?.focus();
      message?.scrollIntoView({ block: "nearest" });
    }

    function applyDevices(rows: Device[], message?: string) {
      if (
        rows.length !== devices.length ||
        rows.some((row, i) => {
          const old = devices[i];
          return row.id !== old?.id || row.name !== old.name || row.revokedAt !== old.revokedAt;
        })
      )
        notify();
      const confirmed =
        !fromBar && subject?.action === "revoke" && rows.some((d) => d.id === id && d.revokedAt)
          ? "Device revoked."
          : message;
      flushSync(() => {
        setPage((previous) => ({ ...previous, devices: rows }));
        if (confirmed) setEdit(undefined);
      });
      const heading = id ? document.getElementById("device-" + id) : null;
      const group = heading?.closest("details");
      if (group) group.open = true;
      if (confirmed) {
        text = confirmed;
        showResult();
      }
    }

    if (change) tell(undefined);
    try {
      // The API has no revision field. Check the original row just before a write.
      let checked = devices;
      if (target) {
        checked = await readDevices(directoryReader(signal(), deny), path);
        if (controller.signal.aborted) return;
        if (!unchanged(target, checked)) {
          text = stale;
          applyDevices(checked);
        }
      }
      if (change && !text) {
        try {
          const saved = await save(change, signal());
          if (typeof saved === "string") {
            text = saved;
            if (change.method === "POST" && !text) notify();
          } else {
            const message =
              change.method === "DELETE"
                ? "Device revoked."
                : change.name === null
                  ? "Name removed."
                  : "Name saved.";
            applyDevices(
              // DELETE omits the name. Keep the one we checked before the request.
              checked.map((row) => (row.id === saved.id ? { ...row, ...saved } : row)),
              message,
            );
          }
        } catch {
          text =
            "The server did not confirm the change. Check the device list." +
            (target ? "" : " Revoke any new device if you did not save its credential.");
        }
      }
      // A failed summary must not discard a device list that confirms revocation.
      const read = directoryReader(signal(), deny);
      const [list, status] = await Promise.allSettled([
        readDevices(read, path),
        readStatus(read, workspaceId),
      ]);
      if (controller.signal.aborted) return;
      if (list.status === "rejected") throw list.reason;
      applyDevices(list.value);
      if (status.status === "rejected") throw status.reason;
      if (
        status.value.monitoring.devices.some((row) => {
          const old = states.get(row.id);
          return old?.freshness !== row.freshness || old.lastHeartbeatAt !== row.lastHeartbeatAt;
        })
      )
        notify();
      setPage((previous) => ({ ...previous, ...status.value }));
      setFailed(false);
    } catch {
      setFailed(true);
      if (target && !text) text = "Could not check the device. No change was sent.";
    } finally {
      running.current = null;
      if (!controller.signal.aborted) {
        flushSync(() => setBusy(false));
        showResult();
      }
    }
  }

  useConnectionChange("page", (change) => {
    if (change.devices) void refresh(undefined, true);
  });

  const message = result && (
    <span id="device-result" tabIndex={-1}>
      {result.label && (
        <>
          <bdi>{result.label}</bdi> ·{" "}
        </>
      )}
      {result.text}
    </span>
  );

  function row(device: Device) {
    const { id, name, createdAt, revokedAt } = device;
    const label = labels.get(id)!;
    const state = states.get(id);
    const current = edit?.device.id === id ? edit : undefined;
    const question = current?.action === "revoke";
    const questionId = "question-" + id;
    const stop = blocked || changed;
    return (
      <li key={id} className="grid min-w-0 gap-3 border-t py-4 last:pb-0">
        <h3
          id={"device-" + id}
          tabIndex={-1}
          className="flex items-center gap-2 text-base font-semibold"
        >
          <Icon name="device" className="size-5 shrink-0 text-accent-foreground" />
          <bdi>{label}</bdi>
        </h3>
        <p role="status" className="empty:hidden">
          {result?.id === id && message}
        </p>
        <dl className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-4 [&_dt]:text-muted-foreground">
          <div>
            <dt>State</dt>
            <dd className="font-medium">
              {revokedAt ? "Revoked" : state ? freshnessLabels[state.freshness] : "Not checked"}
            </dd>
          </div>
          {revokedAt ? (
            <div>
              <dt>Revoked at</dt>
              <dd>{time(revokedAt)}</dd>
            </div>
          ) : (
            <>
              <div>
                <dt>Coverage</dt>
                <dd>{state ? coverageLabels[state.coverage] : "Not checked"}</dd>
              </div>
              <div>
                <dt>Last heartbeat</dt>
                <dd>
                  {!state
                    ? "Not checked"
                    : state.lastHeartbeatAt
                      ? time(state.lastHeartbeatAt)
                      : "No heartbeat yet"}
                </dd>
              </div>
            </>
          )}
          <div>
            <dt>Enrolled</dt>
            <dd>{time(createdAt)}</dd>
          </div>
        </dl>
        <details>
          <summary aria-label={"Details " + label} className="w-fit cursor-pointer font-medium">
            Details
          </summary>
          <dl>
            <dt>Device ID</dt>
            <dd>
              {id}
              {name && (
                <>
                  {" "}
                  · <bdi>{name}</bdi>
                </>
              )}
            </dd>
          </dl>
        </details>
        <div className={controls}>
          <a
            className={link + " mr-auto"}
            aria-label={"History " + label}
            href={`/app/workspaces/${workspaceId}/herdr-monitoring/history?period=week&deviceId=${id}`}
          >
            History
          </a>
          {!current && (
            <>
              <Button
                variant="outline"
                id={"rename" + id}
                aria-label={"Rename " + label}
                disabled={blocked || !!edit}
                onClick={() => open(device, "rename")}
              >
                Rename
              </Button>
              {!revokedAt && (
                <Button
                  variant="outline"
                  id={"revoke" + id}
                  aria-label={revokeDeviceName(id, label)}
                  disabled={blocked || !!edit}
                  onClick={() => open(device, "revoke")}
                >
                  Revoke device
                </Button>
              )}
            </>
          )}
        </div>
        {current && (
          <div className="grid min-w-0 gap-3 rounded-lg bg-muted p-3">
            {question ? (
              <p id={questionId}>
                Revoke device <bdi>{current.label}</bdi>? New uploads stop. Saved history stays. You
                cannot undo this. The device needs a new enrollment to reconnect.
              </p>
            ) : (
              <label className="grid min-w-0 gap-2">
                <span>
                  Name for <bdi>{current.label}</bdi>
                </span>
                <Input
                  id="edit-device"
                  autoComplete="off"
                  value={current.name}
                  readOnly={busy}
                  onChange={(event) => setEdit({ ...current, name: event.target.value })}
                />
              </label>
            )}
            {changed && result?.text !== stale && <p>{stale}</p>}
            <div className={controls}>
              {!question && (
                <Button
                  disabled={
                    stop || !current.name.trim() || Array.from(current.name.trim()).length > 60
                  }
                  aria-label={"Save " + current.label}
                  onClick={() =>
                    void refresh({ method: "PATCH", edit: current, name: current.name })
                  }
                >
                  Save
                </Button>
              )}
              <Button
                id={question ? "edit-device" : undefined}
                variant="outline"
                disabled={busy}
                aria-label={(question ? "Cancel revoke device " : "Cancel rename ") + current.label}
                aria-describedby={question ? questionId : undefined}
                onClick={cancel}
              >
                Cancel
              </Button>
              {question ? (
                <Button
                  disabled={stop}
                  aria-label={"Confirm revoke device " + current.label}
                  aria-describedby={questionId}
                  onClick={() => void refresh({ method: "DELETE", edit: current })}
                >
                  Confirm revoke device
                </Button>
              ) : (
                current.device.name && (
                  <Button
                    variant="outline"
                    disabled={stop}
                    aria-label={"Remove name " + current.label}
                    onClick={() => void refresh({ method: "PATCH", edit: current, name: null })}
                  >
                    Remove name
                  </Button>
                )
              )}
            </div>
            {!question && <p>{limit}</p>}
          </div>
        )}
      </li>
    );
  }

  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-5 text-sm wrap-anywhere">
      <PageHead
        title="AI agents"
        actions={
          <Button
            type="button"

            onClick={() => {
              const section = document.getElementById("enroll-device");
              section?.focus();
              section?.scrollIntoView();
            }}
          >
            Go to enrollment
          </Button>
        }
      />
      <AgentTabs workspaceId={workspaceId} unread={unread} devices />
      <div className={controls + " justify-between"}>
        <p className="text-muted-foreground">Checked at {time(monitoring.checkedAt)}</p>
        <Button variant="outline" disabled={busy || !ready} onClick={() => void refresh()}>
          Refresh
        </Button>
      </div>
      <p role="status" className="empty:hidden">
        {busy ? "Checking…" : null}
      </p>
      {failed && (
        <p role="alert">The list may be out of date. Select Refresh before you make a change.</p>
      )}
      <section className={panel} {...pointer}>
        <div className={controls + " justify-between"}>
          <h2 className="text-lg font-semibold">Herdr devices</h2>
        </div>
        {monitoring.devicesTruncated && (
          <p>Connection and coverage are available for the latest 20 devices only.</p>
        )}
        {active.length ? (
          <ul aria-label="Herdr device list">{active.map(row)}</ul>
        ) : (
          <p>{devices.length ? "No active devices." : "No enrolled devices."}</p>
        )}
        {!!revoked.length && (
          <details>
            <summary className="w-fit cursor-pointer font-semibold">
              Revoked ({revoked.length})
            </summary>
            <ul aria-label="Revoked devices">{revoked.map(row)}</ul>
          </details>
        )}
      </section>
      <section
        id="enroll-device"
        tabIndex={-1}
        aria-label="Device enrollment"
        className={panel + " scroll-mt-4"}
      >
        <h2 className="text-lg font-semibold">Enroll a device</h2>
        <noscript>Turn on JavaScript to manage devices.</noscript>
        {!issued && (
          <label className="grid gap-2">
            Device name (optional)
            <Input
              aria-label="Device name (optional)"
              autoComplete="off"
              value={name}
              readOnly={busy}
              onChange={(event) => setName(event.target.value)}
            />
            <span className="text-muted-foreground">Use up to 60 characters.</span>
          </label>
        )}
        {children}
        <p role="status" className="empty:hidden">
          {!result?.id && message}
        </p>
        {issued ? (
          <Credential
            ref={credential}
            revoked={credentialRevoked}
            id={issued}
            hide={() => {
              flushSync(() => setIssued(""));
              document.getElementById("enroll-button")?.focus();
            }}
          />
        ) : (
          <Button
            id="enroll-button"
            className="w-fit"
            aria-describedby="herdr-consent"
            disabled={blocked || !!edit || Array.from(name.trim()).length > 60}
            onKeyDown={(event) => {
              if (event.repeat) event.preventDefault();
            }}
            onClick={(event) => {
              if (event.detail < 2) void refresh({ method: "POST", name: name || undefined });
            }}
          >
            Enroll device
          </Button>
        )}
      </section>
    </main>
  );
}
