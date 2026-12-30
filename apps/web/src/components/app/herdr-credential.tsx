import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function Credential({ id, hide }: { id: string; hide: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const [result, announce] = useState("");
  useLayoutEffect(() => {
    const input = field.current!;
    const clear = () => {
      input.value = "";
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
      <h3 className="font-semibold">Device enrolled</h3>
      <p>Device ID {id}</p>
      <label htmlFor="herdr-credential">New device credential</label>
      <p id="herdr-credential-hint">
        Save the credential before you hide it, leave or sign out. You cannot see it again.
      </p>
      <Input
        ref={field}
        id="herdr-credential"
        aria-describedby="herdr-credential-hint"
        autoComplete="off"
        spellCheck={false}
        readOnly
        className="font-mono"
      />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void copy()}>Copy</Button>
        <Button variant="outline" onClick={hide}>
          Hide credential
        </Button>
      </div>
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
        node apps/cli/src/workspace.ts herdr run --provider herdr-core --server &lt;https-origin&gt;
        --device &lt;id&gt; --state &quot;$HOME/.devaxis-core&quot;
      </code>
    </section>
  );
}
