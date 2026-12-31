import "../setup/page-account";
import { afterEach, expect, it, vi } from "vitest";
import { changeToken, type TokenChange } from "@/components/app/projects/token-change";

afterEach(() => vi.unstubAllGlobals());

it.each([
  [201, { control: true }, { id: "example" }],
  [201, { purpose: "TASK_READ" }, { id: "example", token: "incomplete" }],
  [200, { id: "example" }, { id: "example", revokedAt: null }],
  [200, { id: "example" }, { id: "other", revokedAt: "2026-03-01T00:00:00Z" }],
  [503, { id: "example" }, { id: "example", revokedAt: "2026-03-01T00:00:00Z" }],
] satisfies [number, TokenChange, unknown][])(
  "does not confirm an ambiguous %i response for %j with %j",
  async (status, input, data) => {
    vi.stubGlobal("fetch", async () => Response.json({ data }, { status }));
    expect(await changeToken("/tokens", input, new AbortController().signal)).toEqual({
      kind: "unknown",
    });
  },
);
