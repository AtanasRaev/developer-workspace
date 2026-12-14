import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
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

  const shell = reportProjectFromEnv(process.env);
  const file = { path: bindingFile, contents: "", env: {} };
  try {
    file.contents = readFileSync(bindingFile, "utf8");
    // Use the parser from the pinned Next.js package to match its dotenv syntax.
    const requireFromNext = createRequire(import.meta.resolve("next/package.json"));
    const { processEnv } = requireFromNext("@next/env");
    // Shell values can mask file values during expansion. Check them separately.
    delete process.env.REPORT_INTAKE_WORKSPACE_ID;
    delete process.env.REPORT_INTAKE_PROJECT_ID;
    processEnv([file], process.cwd(), { info() {}, error() {} }, true);
  } catch {
    return "Could not read the local development file.";
  }
  if (!matchesProject(file.env, expected.data)) {
    return "The saved report intake binding does not match.";
  }
  const effective = {
    REPORT_INTAKE_WORKSPACE_ID: shell.workspaceId ?? expected.data.workspaceId,
    REPORT_INTAKE_PROJECT_ID: shell.projectId ?? expected.data.projectId,
  };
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
