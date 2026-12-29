import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import SessionPage from "@/app/(app)/app/workspaces/[workspaceId]/projects/[projectId]/sessions/[sessionId]/page";
import { getCompletedTimerSession } from "@/modules/time-tracking/completed-session";
import { listCompletedTimerSessions } from "@/modules/github-repositories/completed-sessions";

vi.mock("@/lib/page-session", () => ({ requirePageSession: async () => ({ userId: "owner" }) }));
vi.mock("@/modules/identity/me", () => ({
  getPageMe: async () => ({ preferences: { timezone: "UTC" } }),
}));
vi.mock("@/modules/projects", () => ({
  getProjectDetail: async () => ({
    project: { archivedAt: null },
    workspace: { type: "PERSONAL", role: "OWNER", isOwner: true },
  }),
}));
vi.mock("@/modules/github-repositories/attachments", () => ({ attachmentPage: async () => ({}) }));
vi.mock("@/components/app/github/saved", () => ({ Saved: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
const session = vi.hoisted(() => ({
  id: "session",
  revision: 0,
  project: { id: "project", name: "Atlas", icon: "orbit", color: "mint" },
  task: null,
  description: "From the detail response",
  startedAt: "2024-03-30T12:00:00Z",
  stoppedAt: "2024-03-30T13:05:00Z",
  workedSeconds: 3600,
  pausedSeconds: 0,
  intervals: [
    {
      startsAt: "2024-03-30T12:00:00Z",
      endsAt: "2024-03-30T13:00:00Z",
      durationSeconds: 3600,
      billable: null,
    },
  ],
  pauses: [],
}));
vi.mock("@/modules/time-tracking/completed-session", () => ({
  getCompletedTimerSession: vi.fn(async () => session),
}));
vi.mock("@/modules/github-repositories/completed-sessions", () => ({
  listCompletedTimerSessions: vi.fn(async (_user, _workspace, _project, { cursor, sessionId }) =>
    cursor || sessionId === session.id
      ? {
          items: [
            {
              id: session.id,
              description: "Different revision",
              pullRequest: { repositoryName: "Atlas/Map", number: 42 },
            },
          ],
          rights: { canRemove: false },
          pagination: { nextCursor: null },
        }
      : {
          items: Array.from({ length: 20 }, (_, i) => ({ id: String(i) })),
          pagination: { nextCursor: "next" },
        },
  ),
}));

it("reads older responses without edit or correction controls and reads GitHub links beyond page one in one call", async () => {
  const page = await SessionPage({
    params: Promise.resolve({
      workspaceId: "workspace",
      projectId: "project",
      sessionId: session.id,
    }),
    searchParams: Promise.resolve({}),
  });
  const html = renderToStaticMarkup(page);
  expect(getCompletedTimerSession).toHaveBeenCalledTimes(1);
  expect(listCompletedTimerSessions).toHaveBeenCalledTimes(1);
  expect(listCompletedTimerSessions).toHaveBeenCalledWith(
    { userId: "owner" },
    "workspace",
    "project",
    { sessionId: session.id },
  );
  expect(html).toContain("From the detail response");
  expect(html).toContain("Atlas/Map #42");
  expect(html).toContain("Billing not decided");
  expect(html).toContain("Timer stopped");
  expect(html).toContain("13:05:00 UTC+00:00");
  expect(html).not.toMatch(
    /Edit details|Recorded by another member|Correct|Different revision|Remove pull request/,
  );
});
