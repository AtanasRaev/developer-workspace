import { expect, it, vi, beforeEach } from "vitest";
import { repositoryComparison } from "@/lib/api/connection-status";
import { ConnectionStatus } from "@devws/contracts";
import { request } from "@/components/app/github/request";
import { summary, candidates, checkRows, problemText } from "@/components/app/shell/connections";

vi.mock("@/components/app/github/request", () => ({ request: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

const empty: ConnectionStatus = {
  github: {
    total: 0,
    problems: 0,
    unknown: 0,
    checkableUnknown: 0,
    oldestCheckAt: null,
    connections: [],
  },
  herdr: { total: 0, online: 0, devices: [] },
};
it("keeps unavailable and empty reads gray and gives problems priority over Unknown", () => {
  for (const git of [true, false]) {
    expect(summary(undefined, git)).toBe("Checking");
    expect(summary(null, git)).toBe("Unknown");
    expect(summary(empty, git)).toBe("Not connected");
  }
  for (const [problems, unknown, expected] of [
    [1, 1, "1 problem"],
    [2, 0, "2 problems"],
    [0, 1, "Unknown"],
    [0, 0, "Connected"],
  ] as const) {
    expect(
      summary({ ...empty, github: { ...empty.github, total: 53, problems, unknown } }, true),
    ).toBe(expected);
  }
  for (const [online, expected] of [
    [0, "Offline"],
    [1, "1 / 2 online"],
    [2, "Connected"],
  ] as const) {
    expect(summary({ ...empty, herdr: { ...empty.herdr, total: 2, online } }, false)).toBe(
      expected,
    );
  }
});
it("names each GitHub problem and handles new or missing reasons", () => {
  type Reason = NonNullable<ConnectionStatus["github"]["connections"][number]["reason"]>;
  const reason = ConnectionStatus.shape.github.shape.connections.element.shape.reason;
  const reasons: Reason[] = reason.unwrap().options.flatMap((group) => group.options);
  const labels = reasons.map(problemText);
  expect(new Set(labels).size).toBe(reasons.length);
  expect(labels).not.toContain("Needs attention");
  for (const label of labels) expect(label).toMatch(/^[A-Z]/);
  expect(problemText("permission_missing")).toBe("Missing permission");
  expect(problemText(null)).toBe("Needs attention");
  expect(problemText("new_reason" as Reason)).toBe("Needs attention");
});

const rows: ConnectionStatus["github"]["connections"] = Array.from(
  { length: 25 },
  (_, i): ConnectionStatus["github"]["connections"][number] => ({
    workspaceId: "scope-" + i,
    projectId: String(i),
    name: "Project",
    icon: null,
    color: null,
    reason: null,
    verifiedAt: i === 0 ? null : new Date(i * 1000).toISOString(),
    canCheck: i !== 2,
    state: i === 1 ? "problem" : i === 3 ? "works" : "unknown",
  }),
).reverse();

it("checks at most 20 eligible rows from the oldest and uses the current revision, two at a time", async () => {
  const order: string[] = [];
  let active = 0,
    peak = 0;
  vi.mocked(request).mockImplementation(async (path, options) => {
    const id = path.split("/").at(-2)!;
    expect(path).toContain("/workspaces/scope-" + id + "/projects/" + id + "/");
    if (options?.method) {
      expect(options.body).toEqual({ action: "check", revision: 9 });
      order.push(id);
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      if (id === "5") throw Error();
    }
    return { data: { revision: 9, canVerify: true } };
  });
  const failures = await checkRows(candidates(rows), new AbortController().signal);
  expect(order).toEqual(["0", ...Array.from({ length: 19 }, (_, i) => String(i + 4))]);
  expect(peak).toBe(2);
  expect([...failures]).toEqual(["5"]);
});
it("stops the queue on departure", async () => {
  const controller = new AbortController();
  vi.mocked(request).mockImplementation(async () => {
    controller.abort();
    return { data: { canVerify: true } };
  });
  await checkRows(candidates(rows), controller.signal);
  expect(request).toHaveBeenCalledTimes(1);
  expect(vi.mocked(request).mock.calls[0]?.[1]?.method).toBeUndefined();
});

it("never posts after losing permission while the page is active", async () => {
  vi.mocked(request).mockResolvedValue({
    data: { canVerify: false, capabilities: { canCheck: false } },
  });
  const row = candidates(rows)[0]!;
  const failed = await checkRows([row], new AbortController().signal);
  expect(failed).toEqual(new Set([row.projectId]));
  expect(request).toHaveBeenCalledTimes(1);
  expect(vi.mocked(request).mock.calls[0]?.[1]?.method).toBeUndefined();
});

const verified = { status: "verified", name: "test/one" } as const;
const row = { ...rows[0]!, repositoryName: verified.name };
const saved = { ...empty.github, total: 1, connections: [row] };
const { workspaceId, projectId } = row;

it("retries the bar first when the page reply arrives late, then corrects the page", () => {
  const compare = repositoryComparison();
  const disconnected = { status: "disconnected", name: null } as const;
  expect(compare(workspaceId, projectId, verified, empty.github, "page")).toBe("bar");
  expect(compare(workspaceId, projectId, verified, empty.github, "bar")).toBe("page");
  expect(compare(workspaceId, projectId, disconnected, empty.github, "page")).toBeUndefined();
  expect(compare(workspaceId, projectId, verified, empty.github, "page")).toBe("bar");
});

it("retries the page first when the bar reply arrives late, then corrects the bar", () => {
  const compare = repositoryComparison();
  const lost = { ...verified, status: "access_lost" } as const;
  expect(compare(workspaceId, projectId, lost, saved, "bar")).toBe("page");
  expect(compare(workspaceId, projectId, lost, saved, "page")).toBe("bar");
  expect(compare(workspaceId, projectId, lost, empty.github, "bar")).toBeUndefined();
});

it("stops after one read per side until the pair changes", () => {
  const compare = repositoryComparison();
  const next = { ...verified, name: "test/two" };
  expect(compare(workspaceId, projectId, verified, saved, "bar")).toBeUndefined();
  expect(compare(workspaceId, projectId, next, saved, "page")).toBe("bar");
  expect(compare(workspaceId, projectId, next, saved, "page")).toBeUndefined();
  expect(compare(workspaceId, projectId, next, saved, "bar")).toBe("page");
  expect(compare(workspaceId, projectId, next, saved, "page")).toBeUndefined();
  expect(compare(workspaceId, projectId, next, saved, "bar")).toBeUndefined();
  expect(compare(workspaceId, projectId, next, empty.github, "bar")).toBe("page");
});

it("uses a missing row only in a complete answer and separates projects and workspaces", () => {
  const compare = repositoryComparison();
  const limited = { ...saved, total: 2 };
  expect(compare(workspaceId, "other", verified, limited, "bar")).toBeUndefined();
  expect(compare(workspaceId, "other", verified, saved, "bar")).toBe("page");
  expect(compare(workspaceId, projectId, verified, empty.github, "bar")).toBe("page");
  expect(compare("other", projectId, verified, saved, "page")).toBe("bar");
  expect(compare(workspaceId, projectId, verified, limited, "bar")).toBeUndefined();
});
