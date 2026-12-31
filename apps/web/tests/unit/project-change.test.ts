import "../setup/page-account";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { change } from "@/components/app/projects/change";

afterEach(() => vi.unstubAllGlobals());
const id = randomUUID();

it.each([
  [400, "Check the values"],
  [403, "cannot make"],
  [404, "cannot make"],
  [409, "changed elsewhere"],
  [429, "limit reached"],
] as const)("explains a refused project update (%i)", async (status, message) => {
  vi.stubGlobal("fetch", async () => Response.json({}, { status }));
  expect(await change("/projects", { revision: 0 }, id)).toEqual({
    kind: "refused",
    message: expect.stringContaining(message),
  });
});

it("distinguishes a creation conflict from an expired session", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({}, { status: 409 }))
      .mockResolvedValueOnce(Response.json({}, { status: 401 })),
  );
  expect(await change("/projects", {})).toEqual({
    kind: "refused",
    saved: true,
    message: expect.stringContaining("already saved"),
  });
  expect(await change("/projects", {})).toEqual({ kind: "expired" });
});

it.each([
  [200, { id: randomUUID(), revision: 1 }],
  [200, { id }],
  [200, { id, revision: -1 }],
  [503, { id, revision: 1 }],
] as const)("does not confirm an ambiguous update (%i, %j)", async (status, data) => {
  vi.stubGlobal("fetch", async () => Response.json({ data }, { status }));
  expect(await change("/projects", { revision: 0 }, id)).toEqual({
    kind: "unknown",
    message: "We could not confirm the change. Reload the projects to see the result.",
  });
});

it.each([
  [403, "FORBIDDEN"],
  [404, "WORKSPACE_NOT_FOUND"],
] as const)("checks access after %i %s", async (status, code) => {
  vi.stubGlobal("fetch", async () => Response.json({ error: { code } }, { status }));
  expect(await change("/projects", { revision: 0 }, id)).toEqual({ kind: "denied" });
});
it("keeps a missing project separate from a missing workspace", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ error: { code: "NOT_FOUND" } }, { status: 404 }),
  );
  expect(await change("/projects", { revision: 0 }, id)).toEqual({
    kind: "refused",
    message: "You cannot make this change.",
  });
});
