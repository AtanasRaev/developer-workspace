import {
  defaultProjectMark as contractMark,
  projectColors as colors,
  projectIcons as icons,
} from "@devws/contracts/project-mark";
import { ProjectMark } from "@/components/ui/project-mark";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SidePanel, Table } from "@/components/ui/surfaces";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultProjectMark, projectColors, projectIcons } from "@/lib/project-mark";

it("keeps the original project mark when other projects change", () => {
  const id = "018fa007-34ab-7802-9788-0ef212149bd1";
  const expected = { color: "Mint", icon: "bug" };
  expect(defaultProjectMark(id)).toEqual(expected);
  const marks = Array.from({ length: 1024 }, (_, i) =>
    defaultProjectMark(id.slice(0, -3) + i.toString(16).padStart(3, "0")),
  );
  expect(new Set(marks.map((mark) => mark.icon))).toEqual(new Set(projectIcons));
  expect(new Set(marks.map((mark) => mark.color))).toEqual(new Set(Object.keys(projectColors)));
  expect(defaultProjectMark(id)).toEqual(expected);
});

it("keeps the original order and calculates the same marks for clients", () => {
  expect(colors).toEqual(["purple", "blue", "orange", "mint", "pink", "gold", "sky", "gray"]);
  expect(icons).toEqual([
    "logo",
    "layers",
    "clapperboard",
    "dumbbell",
    "folders",
    "orbit",
    "activity",
    "sun",
    "bug",
    "grid-2x2",
  ]);
  expect(contractMark("018fa007-34ab-7802-9788-0ef212149bd1")).toEqual({
    color: "mint",
    icon: "bug",
  });
  expect(contractMark("00000000-0000-0000-0000-000000000000")).toEqual({
    color: "purple",
    icon: "activity",
  });
});

it("uses the default only for a project field that is null", () => {
  const project = { id: "018fa007-34ab-7802-9788-0ef212149bd1", name: "Work" };
  const savedColor = renderToStaticMarkup(
    createElement(ProjectMark, { ...project, color: "sky", icon: null }),
  );
  expect(savedColor).toContain(projectColors.Sky);
  expect(savedColor).toContain('d="M6 12a6');
  const savedIcon = renderToStaticMarkup(
    createElement(ProjectMark, { ...project, color: null, icon: "logo" }),
  );
  expect(savedIcon).toContain(projectColors.Mint);
  expect(savedIcon).toContain('fill="currentColor"');
  expect(savedIcon).toContain("Work");
});

function luminance(hex: string) {
  const [r, g, b] = [0, 2, 4].map((index) => {
    const channel = parseInt(hex.slice(index, index + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function ratio(first: string, second: string) {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const css = readFileSync(new URL("../../src/app/globals.css", import.meta.url), "utf8");
for (const scheme of ["light", "dark"] as const) {
  it("meets text and control contrast in " + scheme + " mode", () => {
    const index = scheme === "light" ? 1 : 2;
    function value(pair: string) {
      const match = /light-dark\(#(\w{6}),\s*#(\w{6})\)/.exec(pair);
      if (!match) throw new Error("Missing theme pair: " + pair);
      return match[index]!;
    }
    function token(key: string) {
      return value(css.split("--color-" + key + ":")[1]?.split(";")[0] ?? key);
    }
    for (const surface of ["background", "sidebar", "card", "popover", "muted", "accent"]) {
      const bg = token(surface);
      for (const text of [
        "foreground",
        "muted-foreground",
        "primary",
        "accent-foreground",
        "destructive",
        "success",
        "info",
        "warning",
      ]) {
        expect(ratio(token(text), bg), text + " on " + surface).toBeGreaterThanOrEqual(4.5);
      }
      expect(ratio(token("input"), bg)).toBeGreaterThanOrEqual(3);
      for (const mark of Object.values(projectColors))
        expect(ratio(value(mark), bg)).toBeGreaterThanOrEqual(3);
    }
    for (const button of ["primary", "primary-hover"])
      expect(ratio(token("primary-foreground"), token(button))).toBeGreaterThanOrEqual(4.5);
  });
}

it("keeps the SidePanel classes with a custom class on either side", () => {
  for (const side of ["left", "right"] as const) {
    const html = renderToStaticMarkup(createElement(SidePanel, { side, className: "custom" }));
    const classes = html.match(/class="([^"]+)"/)?.[1]?.split(" ");
    expect(classes).toEqual(
      expect.arrayContaining(["custom", "h-dvh", "m-0", "w-80", "bg-sidebar"]),
    );
    expect(classes?.includes("ml-auto")).toBe(side === "right");
  }
});

it("keeps table cells intact in a keyboard-scrollable region", () => {
  const html = renderToStaticMarkup(Table({ caption: "Invoices", children: null }));
  expect(html).toContain('role="region"');
  expect(html).toMatch(/tabindex="0"/i);
  expect(html).toContain("overflow-x-auto");
  expect(html).toContain("wrap-normal");
  expect(html).toContain("whitespace-nowrap");
});
