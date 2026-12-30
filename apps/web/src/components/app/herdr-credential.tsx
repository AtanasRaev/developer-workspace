import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

type Props = {
  ref: Ref<(value: string) => void>;
  id: string;
  revoked: boolean;
  hide: () => void;
};

export function Credential({ ref, id, revoked, hide }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement | null>(null);
  const [result, announce] = useState("");

  // React tracks even read-only inputs it renders. Only the native input gets the value.
  useImperativeHandle(
    ref,
    () => (value) => {
      const input = document.createElement("input");
      input.id = "herdr-credential";
      input.setAttribute("aria-describedby", "herdr-credential-hint");
      input.autocomplete = "off";
      input.spellcheck = false;
      input.readOnly = true;
      input.className =
        "h-9 w-full min-w-0 rounded-lg border border-input bg-card px-3 font-mono text-base focus-visible:ring-3 focus-visible:ring-ring md:text-sm";
      input.value = value;
      field.current = input;
      host.current!.append(input);
      input.focus();
    },
    [],
  );

  useLayoutEffect(() => {
    const clear = () => {
      if (!field.current) return;
      field.current.value = "";
      field.current.remove();
      field.current = null;
    };
    window.addEventListener("pagehide", clear);
    return () => {
      clear();
      window.removeEventListener("pagehide", clear);
    };
  }, []);

  async function copy() {
    announce("");
    try {
      await navigator.clipboard.writeText(field.current!.value);
      announce("Credential copied.");
    } catch {
      field.current?.select();
      announce("The browser could not copy the credential. Copy it by hand.");
    }
  }

  return (
    <section className="grid min-w-0 gap-3 rounded-lg border p-3">
      <h3 className="font-semibold">{revoked ? "Device revoked" : "Device enrolled"}</h3>
      <p>Device ID {id}</p>
      <label htmlFor="herdr-credential">New device credential</label>
      <p id="herdr-credential-hint">
        {revoked
          ? "This device is revoked. Its credential no longer works. Enroll the device again."
          : "Save the credential before you hide it, leave or sign out. You cannot see it again."}
      </p>
      <div ref={host} className="min-w-0" />
      <div className="flex flex-wrap gap-2">
        {!revoked && <Button onClick={() => void copy()}>Copy</Button>}
        <Button variant="outline" onClick={hide}>
          Hide credential
        </Button>
      </div>
      {!revoked && (
        <>
          <p role="status" className="empty:hidden">
            {result}
          </p>
          <h3 className="font-semibold">Connect Herdr Core</h3>
          <p>Start herdr-core. From the repository root, check the local readings.</p>
          <code>node apps/cli/src/workspace.ts herdr check --provider herdr-core</code>
          <p>
            Replace &lt;https-origin&gt; and &lt;id&gt; with your server origin and device ID. Check
            both values. Enter the credential only at the hidden prompt.
          </p>
          <code>
            node apps/cli/src/workspace.ts herdr login --provider herdr-core --server
            &lt;https-origin&gt; --device &lt;id&gt;
          </code>
          <p>Start collection. Select Live to see readings.</p>
          <code>
            node apps/cli/src/workspace.ts herdr run --provider herdr-core --server
            &lt;https-origin&gt; --device &lt;id&gt; --state &quot;$HOME/.devaxis-core&quot;
          </code>
        </>
      )}
    </section>
  );
}
