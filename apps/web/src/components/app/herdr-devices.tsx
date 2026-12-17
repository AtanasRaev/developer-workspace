"use client";

import type { HerdrDeviceItem } from "@devws/contracts/herdr-values";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export function HerdrDevices({
  devices,
  apiPath,
}: {
  devices: HerdrDeviceItem[];
  apiPath: string;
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
    if (operation.current) return;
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
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      operation.current = null;
      setPending(false);
      if (!controller.signal.aborted) router.refresh();
    }
  }

  return (
    <section aria-label="Device enrollment" aria-busy={pending} className="grid gap-3">
      <noscript>Turn on JavaScript to enroll or revoke a device.</noscript>
      {!devices.length && (
        <div className="text-sm text-muted-foreground">
          <p>No enrolled devices.</p>
          <p>Enroll a device to get a credential for the Herdr connector.</p>
        </div>
      )}
      <Button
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
      {devices.length ? (
        <ul aria-label="Herdr device list" className="grid gap-2">
          {devices.map((device) => (
            <li key={device.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
              <span className="wrap-anywhere">{device.id}</span>
              <time dateTime={device.createdAt}>{device.createdAt}</time>
              {device.revokedAt ? (
                <span>Revoked</span>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => void change(device.id)}
                >
                  Revoke device
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
