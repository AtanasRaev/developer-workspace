import { readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";
import {
  type ReportProject,
  reportProjectFromEnv,
  reportProjectSchema,
} from "../src/modules/integrations/report-binding.ts";

const bindingFile = ".env.development.local";

function matchesProject(env: NodeJS.Dict<string>, expected: ReportProject): boolean {
  const project = reportProjectSchema.safeParse(reportProjectFromEnv(env));
  return (
    project.success &&
    project.data.workspaceId === expected.workspaceId &&
    project.data.projectId === expected.projectId
  );
}

function run([action, workspaceId, projectId, ...extra]: string[]): string | undefined {
  const expected = reportProjectSchema.safeParse({ workspaceId, projectId });
  if ((action !== "bind" && action !== "check") || !expected.success || extra.length) {
    return "Usage: report:intake <bind|check> WORKSPACE_ID PROJECT_ID";
  }

  if (action === "bind") {
    const { workspaceId, projectId } = expected.data;
    try {
      writeFileSync(
        bindingFile,
        `REPORT_INTAKE_WORKSPACE_ID=${workspaceId}\nREPORT_INTAKE_PROJECT_ID=${projectId}\n`,
        { flag: "wx", mode: 0o600 },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        return "The local development file already exists.";
      }
      return "Could not write the local development file.";
    }
    console.log("Saved the local report intake binding.");
    return;
  }

  let saved: NodeJS.Dict<string>;
  try {
    saved = parseEnv(readFileSync(bindingFile, "utf8"));
  } catch {
    return "Could not read the local development file.";
  }
  if (!matchesProject(saved, expected.data)) {
    return "The saved report intake binding does not match.";
  }
  const effective = { ...saved, ...process.env };
  if (!matchesProject(effective, expected.data)) {
    return "Shell variables override the saved report intake binding.";
  }
  console.log("The local report intake binding matches.");
}

const error = run(process.argv.slice(2));
if (error) {
  console.error(error);
  process.exitCode = 1;
}
