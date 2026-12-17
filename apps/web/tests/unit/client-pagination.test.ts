import { beforeEach, expect, it, vi } from "vitest";
import { encodeCursor } from "@/lib/api/cursor";
import { listClientPage } from "@/modules/clients";
import type { Principal } from "@/modules/workspaces/authorization";

const { client } = vi.hoisted(() => ({
  client: { findFirst: vi.fn(), findMany: vi.fn() },
}));

vi.mock("@/lib/db", () => ({ getDb: () => ({ client }) }));
vi.mock("@/modules/workspaces/team-owner", () => ({
  requireWorkspaceOwner: async () => ({ workspaceId: "workspace", userId: "owner" }),
}));

const principal: Principal = { authMethod: "session", userId: "owner", sessionId: "session" };
const cursorClient = { id: "00000000-0000-4000-8000-000000000001", name: "Alpha" };
const limit = 7;

beforeEach(() => {
  client.findFirst.mockReset().mockResolvedValue(cursorClient);
  client.findMany.mockReset().mockResolvedValue([]);
});

it.each([
  { page: "the default page", query: {}, take: 21 },
  {
    page: "a page with an explicit limit and cursor",
    query: { limit, cursor: encodeCursor(cursorClient.id) },
    take: limit + 1,
  },
])("sets take to $take for $page", async ({ query, take }) => {
  await listClientPage(principal, "workspace", query);

  expect(client.findMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ take }));
});
