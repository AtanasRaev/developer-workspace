import { isAbsolute, resolve } from "node:path";
import { ProjectId } from "@devws/contracts/project-values";
import { isObject } from "./herdr-discovery-contract.ts";
import type { HerdrLocalState } from "./herdr-local-state.ts";

export type Rule = { kind: "tab" | "folder"; value: string; projectId: string };
export const maxRules = 128;
export const maxBytes = 1024;

export function validText(value: unknown, limit = maxBytes): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= limit &&
    Buffer.byteLength(value) <= limit &&
    !value.includes("\0") &&
    !/[\p{Cs}]/u.test(value)
  );
}

function validRule(row: unknown): row is Rule {
  return (
    isObject(row) &&
    Object.keys(row).length === 3 &&
    validText(row.value) &&
    (row.kind === "tab" ||
      (row.kind === "folder" && isAbsolute(row.value) && resolve(row.value) === row.value)) &&
    ProjectId.safeParse(row.projectId).success
  );
}

export function readRules(state: HerdrLocalState): Rule[] | undefined {
  const rows = state.readProjectRules();
  if (rows === undefined) return;
  if (!Array.isArray(rows) || rows.length > maxRules || !rows.every(validRule))
    throw new Error("HERDR_INVALID_PROJECT_RULES");
  return rows;
}

export function quote(text: string) {
  return JSON.stringify(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (symbol) =>
    symbol
      .split("")
      .map((c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
      .join(""),
  );
}

export type ProjectMap = { rules: readonly Rule[]; preview?: (line: string) => void };

/** Only map list supplies a local display. Collection keeps only a unanimous UUID. */
export function matchProject(
  { rules, preview }: ProjectMap,
  terminal: Record<string, unknown>,
  agent: boolean,
) {
  const where = isObject(terminal.labels) ? terminal.labels.where : undefined;
  const tab = validText(where) ? where : undefined;
  const cwd = isObject(terminal.foreground)
    ? (terminal.foreground.cwd ?? terminal.cwd)
    : terminal.cwd;
  // A descendant can be longer than the saved rule. Bound the work on a socket value.
  const folder =
    agent && validText(cwd, 4096) && isAbsolute(cwd) && !cwd.split("/").includes("..")
      ? resolve(cwd)
      : undefined;
  const matches: number[] = [];
  const projects = new Set<string>();
  for (const [index, rule] of rules.entries()) {
    if (
      rule.kind === "tab"
        ? tab === rule.value
        : folder === rule.value || folder?.startsWith(rule.value === "/" ? "/" : rule.value + "/")
    ) {
      matches.push(index + 1);
      projects.add(rule.projectId.toLowerCase());
    }
  }
  if (preview && (tab || folder)) {
    const source = [tab && "tab " + quote(tab), folder && "folder " + quote(folder)]
      .filter(Boolean)
      .join(", ");
    const result = matches.length ? "rules " + matches.join(", ") : "no match";
    preview(source + " — " + result + (projects.size > 1 ? " (different projects)" : ""));
  }
  if (projects.size === 1) return projects.values().next().value;
}
