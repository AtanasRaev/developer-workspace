import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import WorkspaceLayout from "@/app/(app)/app/workspaces/[workspaceId]/layout";
import { AppFrame } from "@/components/app/shell/app-frame";
import FrameError from "@/components/app/shell/frame-error";
import { captureLogs, withoutTime } from "../setup/logs";

vi.mock("@/components/app/sign-out-button", () => ({ SignOutButton: () => null }));
vi.mock("@/lib/page-session", () => ({ requirePageSession: async () => ({ userId: "private" }) }));
vi.mock("@/modules/identity/me", () => ({ getUserName: async () => "Alex Morgan" }));
vi.mock("@/modules/workspaces/queries", () => ({ personalWorkspaceForMenu: failedRead }));
vi.mock("@/modules/workspaces/presence", () => ({ getTeamPresencePreference: failedRead }));

async function failedRead() {
  throw Object.assign(new TypeError("Alex Morgan <alex@example.test>"), { code: "P2022" });
}

for (const [name, render] of [
  ["frame", () => AppFrame({ children: null })],
  [
    "presence",
    () => WorkspaceLayout({ children: null, params: Promise.resolve({ workspaceId: "private" }) }),
  ],
] as const) {
  it(`logs only the original error class and code for a failed ${name} read`, async () => {
    const logs = captureLogs();
    try {
      expect((await render()).type).toBe(FrameError);
      expect(logs.lines().map(withoutTime)).toEqual([
        {
          level: "error",
          event: "page.unhandled_error",
          error: { name: "TypeError", code: "P2022" },
          msg: "Page request failed",
        },
      ]);
      expect(logs.text()).not.toMatch(/Alex|example.test|private/);
    } finally {
      logs.restore();
    }
  });
}

it("keeps the retry button when the error boundary supplies a retry function", () => {
  const html = renderToStaticMarkup(createElement(FrameError, { retry: vi.fn() }));
  expect(html).toMatch(/<button[^>]*>Try again<\/button>/);
});
