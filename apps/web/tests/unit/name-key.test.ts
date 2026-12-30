import { expect, it } from "vitest";
import { historyLabels } from "@/components/app/herdr-labels";
import { nameKey } from "@/components/app/name-key";

it.each(["\u200b", "\u200d", "\u00ad", "\u200e", "\ufe0f"])(
  "ignores %j before comparing spaces and letters",
  (mark) => {
    expect(nameKey(mark + " Va" + mark + "le " + mark + " Site " + mark)).toBe("vale site");
  },
);

it("keeps the stored characters and adds a reference when the name has no visible text", () => {
  const item = { id: "abcdef01-0000-4000-8000-000000000001", name: "\u200b\u200d\u00ad\u200e" };
  expect(historyLabels([item]).get(item.id)).toBe(item.name + " · 00000001");
});

it("keeps token names and distinguishes copied labels, archived projects and common ID prefixes", () => {
  const items = ["Vale", "Va\u200ble", "Vale · abcdef01-1", "All", "Unassigned"].map((name, i) => ({
    id: "abcdef01-" + (i + 1) + "000-4000-8000-000000000001",
    name,
    archived: i === 1,
  }));
  const labels = historyLabels(items, "token");
  expect(labels).toEqual(historyLabels([...items].reverse(), "token"));
  expect([...labels.values()]).toEqual([
    "Vale · abcdef01-10",
    "Va\u200ble · abcdef01-2",
    "Vale · abcdef01-1 · abcdef01",
    "All",
    "Unassigned",
  ]);
});

it("reserves the unassigned client label even without an unassigned project", () => {
  const c = { id: "abcdef01-0000-4000-8000-000000000001", name: "No  client" };
  expect(historyLabels([c], "client").get(c.id)).toBe("No  client · 00000001");
});
