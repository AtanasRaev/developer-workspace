import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

function doc(name: string) {
  return readFileSync(new URL(`../../../../docs/${name}.md`, import.meta.url), "utf8");
}

it("links the API, security and roadmap rules to the export quotas and access rules", () => {
  const api = doc("api");
  expect(api).toMatch(/\| `DATA_EXPORT_LIMIT`\s+\| 400\s+\|.*\(#data-export-implemented-v08\)/);
  expect(api).toMatch(/\| `RATE_LIMITED`\s+\| 429\s+\|.*\(#data-export-implemented-v08\)/);

  const security = doc("security");
  const authorization = security.slice(0, security.indexOf("## Data export ("));
  expect(authorization).toContain("[Data export quotas](api.md#data-export-implemented-v08)");
  expect(authorization).not.toContain("The `/api/v1` routes have no rate limits");

  const roadmap = doc("roadmap");
  const teamRules = roadmap.slice(0, roadmap.indexOf("### Data export ("));
  expect(teamRules).toContain("Team Admins can read Team financial data in a [workspace export]");
  expect(teamRules).toContain(
    "Owners and Admins can download these records in a [workspace export]",
  );
  expect(teamRules).toContain(
    "their own Team timer entries in a [personal export](data-export.md#personal-export-implemented-v08)",
  );
});
