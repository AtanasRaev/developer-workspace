import { expect, it } from "vitest";
import { projectNames } from "@/components/app/projects/project-names";

it("keeps unique names and adds only enough ID characters to distinguish matching names", () => {
  const projects = [
    { id: "01234567-aaaa-4000-8000-000000000001", name: " Studio website " },
    { id: "01234567-aabc-4000-8000-000000000002", name: "Studio website" },
    { id: "01234568-aaaa-4000-8000-000000000003", name: "studio website" },
    { id: "01234567-aaaa-4000-8000-000000000004", name: "Studio app" },
  ];
  const expected = new Map([
    [projects[0]!.id, "Studio website · 01234567-aaa"],
    [projects[1]!.id, "Studio website · 01234567-aab"],
    [projects[2]!.id, "studio website · 01234568"],
    [projects[3]!.id, "Studio app"],
  ]);
  expect(projectNames(projects)).toEqual(expected);
  expect(projectNames([...projects].reverse())).toEqual(expected);
});

it("compares visible spacing and equivalent Unicode letters without changing the displayed spelling", () => {
  const names = projectNames([
    { id: "abcdef01-0000-4000-8000-000000000001", name: "Café   site" },
    { id: "abcdef02-0000-4000-8000-000000000002", name: "Cafe\u0301 site" },
  ]);
  expect([...names.values()]).toEqual(["Café   site · abcdef01", "Cafe\u0301 site · abcdef02"]);
});

it("identifies a project even when its name contains only invisible characters", () => {
  const project = { id: "abcdef01-0000-4000-8000-000000000001", name: "\u200b" };
  expect(projectNames([project]).get(project.id)).toBe(project.name + " · abcdef01");
});
