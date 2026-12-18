import { describe, expect, it } from "vitest";
import { agentKey, agentLabel, removeLinkName } from "@/components/app/herdr-agent-labels";
import {
  formatHerdrDuration,
  formatHerdrTimestamp,
  revokeDeviceName,
} from "@/components/app/herdr-format";

const agent = {
  deviceId: "12345678-0000-4000-8000-000000000001",
  streamId: "abcdef12-0000-4000-8000-000000000002",
  agentSessionId: "87654321-0000-4000-8000-000000000003",
};

describe("Herdr presentation", () => {
  it("formats UTC with a short month and 24-hour time", () => {
    expect(formatHerdrTimestamp("2026-12-17T13:07:20.924Z")).toBe("17 Dec 2026, 13:07 UTC");
    expect(formatHerdrTimestamp("2026-01-01T00:00:00.001Z")).toBe("1 Jan 2026, 00:00 UTC");
  });

  it.each([
    [0, "0 s"],
    [1, "< 1 s"],
    [999, "< 1 s"],
    [1000, "1 s"],
    [829390, "13 min 49 s"],
    [3600000, "1 h"],
    [3661000, "1 h 1 min 1 s"],
    [86400000, "1 d"],
    [90061000, "1 d 1 h 1 min 1 s"],
  ])("formats %i milliseconds as %s", (ms, expected) => {
    expect(formatHerdrDuration(ms)).toBe(expected);
  });

  it("uses short references in control names and retains the exact identity key", () => {
    const source = agentLabel(agent, "claude");
    expect(source).toBe("claude 87654321 · device 12345678 · stream abcdef12");
    expect(agentLabel(agent)).toBe("Agent 87654321 · device 12345678 · stream abcdef12");
    expect(agentKey(agent)).toBe(Object.values(agent).join("/"));
    expect(revokeDeviceName(agent.deviceId)).toBe("Revoke device 12345678");
    expect(
      removeLinkName("Project · Example", "a1b2c3d4-0000-4000-8000-000000000004", source),
    ).toBe(`Remove link to Project · Example · ID 00000004 for ${source}`);
  });

  it("distinguishes target IDs with the same UUIDv7 time prefix", () => {
    const source = agentLabel(agent, "codex");
    const first = removeLinkName(
      "Project · Example",
      "018bcfe5-6800-7000-8000-0123456789ab",
      source,
    );
    const second = removeLinkName(
      "Project · Example",
      "018bcfe5-6800-7000-8000-abcdef012345",
      source,
    );
    expect(first).toContain("ID 456789ab for");
    expect(second).toContain("ID ef012345 for");
    expect(first).not.toBe(second);
  });
});
