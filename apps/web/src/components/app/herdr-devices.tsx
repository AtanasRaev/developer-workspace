"use client";

import type { HerdrDeviceItem } from "@devws/contracts/herdr-values";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatHerdrTimestamp, revokeDeviceName, shortHerdrId } from "./herdr-format";

function DeviceRow({
  device,
  pending,
  onRevoke,
}: {
  device: HerdrDeviceItem;
  pending: boolean;
  onRevoke: (id: string) => Promise<boolean>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [saved, setSaved] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const label = shortHerdrId(device.id);
  const questionId = `revoke-${device.id}`;
  useEffect(() => {
    if (confirm) cancel.current?.focus();
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus();
    }
  }, [confirm]);

  async function revoke() {
    if (await onRevoke(device.id)) {
      setSaved(true);
      setConfirm(false);
    }
    heading.current?.focus();
  }

  return (
    <li className="grid gap-2 rounded-lg border p-3">
      <h3 ref={heading} tabIndex={-1} className="font-semibold">
        Device {label}
      </h3>
      <dl className="grid gap-2 sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="font-medium">Device ID</dt>
          <dd className="wrap-anywhere">
            {device.id}
            {device.name && (
              <>
                {" "}
                · <bdi>{device.name}</bdi>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt className="font-medium">Enrolled</dt>
          <dd>
            <time dateTime={device.createdAt}>{formatHerdrTimestamp(device.createdAt)}</time>
          </dd>
        </div>
        <div>
          <dt className="font-medium">State</dt>
          <dd>{device.revokedAt || saved ? "Revoked" : "Active"}</dd>
          {device.revokedAt && (
            <dd>
              Revoked at{" "}
              <time dateTime={device.revokedAt}>{formatHerdrTimestamp(device.revokedAt)}</time>
            </dd>
          )}
        </div>
      </dl>
      {!device.revokedAt && !saved && (
        <div className="grid gap-2">
          {confirm && (
            <p id={questionId}>
              Revoke device {label}? This stops new uploads. Saved history remains.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {confirm && (
              <Button
                ref={cancel}
                type="button"
                variant="outline"
                disabled={pending}
                aria-label={`Cancel revoke device ${label}`}
                aria-describedby={questionId}
                onClick={() => {
                  restoreFocus.current = true;
                  setConfirm(false);
                }}
              >
                Cancel
              </Button>
            )}
            <Button
              ref={trigger}
              type="button"
              variant="outline"
              disabled={pending}
              aria-label={confirm ? `Confirm revoke device ${label}` : revokeDeviceName(device.id)}
              aria-describedby={confirm ? questionId : undefined}
              onClick={() => (confirm ? void revoke() : setConfirm(true))}
            >
              {confirm ? "Confirm revoke device" : "Revoke device"}
            </Button>
          </div>
        </div>
      )}
      {saved && <p role="status">Device {label} revoked.</p>}
    </li>
  );
}

export function HerdrDevices({
  devices,
  apiPath,
  children,
}: {
  devices: HerdrDeviceItem[];
  apiPath: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const operation = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [issued, setIssued] = useState<{ id: string; credential: string }>();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function clear() {
      operation.current?.abort();
      if (input.current) input.current.value = "";
      setIssued(undefined);
    }
    window.addEventListener("pagehide", clear);
    return () => {
      window.removeEventListener("pagehide", clear);
      operation.current?.abort();
    };
  }, []);

  async function change(deviceId?: string) {
    if (operation.current) return false;
    const controller = new AbortController();
    operation.current = controller;
    setPending(true);
    setError(false);
    setIssued(undefined);
    try {
      const response = await fetch(deviceId ? `${apiPath}/${deviceId}` : apiPath, {
        method: deviceId ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
        body: deviceId ? "{}" : '{"enroll":true}',
      });
      if (!response.ok) throw new Error();
      if (deviceId) {
        await response.body?.cancel();
      } else {
        const { data } = (await response.json()) as {
          data?: { id?: unknown; credential?: unknown };
        };
        if (typeof data?.id !== "string" || typeof data.credential !== "string") throw new Error();
        if (!controller.signal.aborted) setIssued({ id: data.id, credential: data.credential });
      }
      return !controller.signal.aborted;
    } catch {
      if (!controller.signal.aborted) setError(true);
      return false;
    } finally {
      operation.current = null;
      setPending(false);
      if (!controller.signal.aborted) router.refresh();
    }
  }

  return (
    <section aria-label="Device enrollment" aria-busy={pending} className="grid gap-3">
      <noscript>Turn on JavaScript to enroll or revoke a device.</noscript>
      {children}
      <Button
        aria-describedby="herdr-consent"
        id="enroll-device"
        type="button"
        className="w-fit"
        disabled={pending}
        onClick={() => void change()}
      >
        Enroll device
      </Button>
      {error && <p role="alert">The server did not confirm the change. Check the device list.</p>}
      {issued && (
        <div className="grid gap-2 rounded-lg border p-3">
          <p className="wrap-anywhere">Device ID {issued.id}</p>
          <label htmlFor="herdr-credential">New device credential</label>
          <p id="herdr-credential-hint">
            Copy it into the hidden CLI prompt. This is the only time the app shows it.
          </p>
          <input
            ref={input}
            id="herdr-credential"
            type="text"
            aria-describedby="herdr-credential-hint"
            autoComplete="off"
            spellCheck={false}
            readOnly
            value={issued.credential}
            className="min-w-0 rounded-lg border border-input px-2 py-1 font-mono text-sm"
          />
          <Button
            type="button"
            variant="outline"
            className="w-fit"
            onClick={() => setIssued(undefined)}
          >
            Hide credential
          </Button>
        </div>
      )}
      <h2 className="text-xl font-semibold">Enrolled devices</h2>
      {devices.length ? (
        <ul aria-label="Herdr device list" className="grid gap-2">
          {devices.map((device) => (
            <DeviceRow key={device.id} device={device} pending={pending} onRevoke={change} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
