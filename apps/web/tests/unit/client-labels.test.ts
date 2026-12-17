import { describe, expect, it } from "vitest";
import { clientLabel, NO_CLIENT_LABEL } from "@/components/app/clients/client-labels";

describe("clientLabel", () => {
  const id = "00000000-0000-4000-8000-000000000001";

  it("adds a short reference to every client name, including the clear option's label", () => {
    expect(clientLabel({ id, name: NO_CLIENT_LABEL })).toBe("No client (AAAAAAAAQACAAAAAAAAAAQ)");
  });

  it("distinguishes clients whose UUIDs have the same suffix", () => {
    const name = "Café";
    const otherId = "00000000-0000-4000-8000-001000000001";
    expect(clientLabel({ id, name })).not.toBe(clientLabel({ id: otherId, name }));
  });
});
