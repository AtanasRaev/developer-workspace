import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";

it("routes app document changes through the leave warning helper", () => {
  const direct = [];
  for (const file of readdirSync("src", { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(file) || file.startsWith("generated/")) continue;
    if (file === "components/app/work-history/use-leave-warning.ts") continue;
    const source = readFileSync("src/" + file, "utf8");
    if (/\blocation\s*\.\s*(?:(?:assign|replace|reload)\s*\(|href\s*=(?!=))/.test(source))
      direct.push(file);
  }
  expect(direct).toEqual([]);
});
