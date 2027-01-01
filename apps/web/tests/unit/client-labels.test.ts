import { describe, expect, it } from "vitest";
import { clientLabels, NO_CLIENT_LABEL } from "@/components/app/clients/client-labels";

describe("clientLabels", () => {
  const id = "00000000-0000-4000-8000-000000000001";

  it("leaves a unique name alone and distinguishes the clear option", () => {
    expect(clientLabels([{ id, name: "North" }]).get(id)).toBe("North");
    expect(clientLabels([{ id, name: NO_CLIENT_LABEL }]).get(id)).toBe("No client · 00000001");
  });

  it("distinguishes clients whose UUIDs have the same suffix", () => {
    const name = "Café";
    const otherId = "00000000-0000-4000-8000-001000000001";
    const labels = clientLabels([
      { id, name },
      { id: otherId, name },
    ]);
    expect(labels.get(id)).not.toBe(labels.get(otherId));
  });
});
