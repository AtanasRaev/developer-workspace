import { describe, expect, it } from "vitest";
import { labelClients } from "@/components/app/clients/client-labels";

describe("labelClients", () => {
  it.each(["\u200b", "\u200c", "\u200d", "\u2060", "\ufeff"])(
    "reserves the clear label when a name contains the format character %j",
    (formatCharacter) => {
      const client = {
        id: "00000000-0000-4000-8000-000000000001",
        name: `No clie${formatCharacter}nt`,
      };
      expect(labelClients([client])).toEqual([
        { ...client, label: expect.stringMatching(/ \(00000001\)$/u) },
      ]);
    },
  );

  it("adds suffixes to names that match after normalization and whitespace collapse", () => {
    const first = { id: "00000000-0000-4000-8000-000000000001", name: "Café North" };
    const second = { id: "00000000-0000-4000-8000-000000000002", name: "Ｃafe\u0301\u00a0\tNorth" };

    expect(labelClients([first, second])).toEqual([
      { ...first, label: "Café North (00000001)" },
      { ...second, label: "Ｃafe\u0301 North (00000002)" },
    ]);
  });

  it("extends a generated suffix when its comparison key is in use", () => {
    const first = { id: "00000000-0000-4000-8000-000000000001", name: "Café" };
    const second = { id: "00000000-0000-4000-8000-001000000001", name: "Cafe\u0301" };
    const third = { id: "00000000-0000-4000-8000-000000000003", name: "Ｃafé （00000001）" };

    expect(labelClients([first, second, third])).toEqual([
      { ...first, label: "Café (000000001)" },
      { ...second, label: "Cafe\u0301 (1000000001)" },
      { ...third, label: third.name },
    ]);
  });
});
