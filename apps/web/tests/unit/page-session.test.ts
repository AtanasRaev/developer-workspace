import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const requireAuth = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/modules/workspaces/authorization", () => ({ requireAuth }));

const { requirePageSession } = await import("@/lib/page-session");

describe("requirePageSession", () => {
  beforeEach(() => {
    requireAuth.mockReset();
  });

  it("redirects to /sign-in when there is no valid session", async () => {
    requireAuth.mockRejectedValue(new ApiError("UNAUTHENTICATED"));
    const error = await requirePageSession().then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      digest: expect.stringMatching(/^NEXT_REDIRECT;[^;]*;\/sign-in;/),
    });
  });

  it("returns the principal of a valid session, read without a refresh", async () => {
    const principal = { userId: "u", authMethod: "session", sessionId: "s" };
    requireAuth.mockResolvedValue(principal);
    await expect(requirePageSession()).resolves.toBe(principal);
    expect(requireAuth.mock.calls[0]![1]).toMatchObject({ refresh: false });
  });

  it("passes the read-only option to session authentication", async () => {
    const principal = { userId: "u", authMethod: "session", sessionId: "s" };
    requireAuth.mockResolvedValue(principal);
    await expect(requirePageSession({ readOnly: true })).resolves.toBe(principal);
    expect(requireAuth.mock.calls[0]![1]).toMatchObject({ refresh: false, readOnly: true });
  });
});

describe("the (app) segment", () => {
  const source = (path: string) =>
    readFileSync(fileURLToPath(new URL(`../../src/app/(app)/${path}`, import.meta.url)), "utf8");

  it("checks the session in the layout with requirePageSession", () => {
    // The proxy only checks that a cookie exists. The layout is the real session check.
    expect(source("app/layout.tsx")).toMatch(/await requirePageSession\(\{ readOnly: true \}\)/);
  });

  it.each([
    "app/workspaces/[workspaceId]/layout.tsx",
    "app/workspaces/[workspaceId]/finances/page.tsx",
    "app/workspaces/[workspaceId]/invoices/page.tsx",
    "app/workspaces/[workspaceId]/development-cost-report/page.tsx",
    "app/workspaces/[workspaceId]/herdr-monitoring/page.tsx",
    "app/workspaces/[workspaceId]/herdr-monitoring/alerts/page.tsx",
    "app/workspaces/[workspaceId]/herdr-monitoring/history/page.tsx",
    "app/workspaces/[workspaceId]/herdr-monitoring/names/page.tsx",
    "app/workspaces/[workspaceId]/herdr-monitoring/agents/[deviceId]/[agentSessionId]/page.tsx",
    "app/workspaces/[workspaceId]/herdr-devices/page.tsx",
  ])("checks the session without repair in %s", (path) => {
    expect(source(path)).toMatch(/await requirePageSession\(\{ readOnly: true \}\)/);
  });

  it("checks the session in the overview page with requirePageSession", () => {
    // Next.js can render a page and its layout in parallel, so the page checks too.
    expect(source("app/(overview)/page.tsx")).toMatch(/await requirePageSession\(\)/);
  });
});
