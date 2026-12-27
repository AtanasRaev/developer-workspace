import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Readable, Writable } from "node:stream";
import { ProjectId } from "@devws/contracts/project-values";
import { CliError } from "./error.ts";
import { coreEndpoint } from "./herdr-core-check.ts";
import { HerdrCoreProvider } from "./herdr-core-reader.ts";
import { HerdrLocalState } from "./herdr-local-state.ts";
import {
  maxBytes,
  maxRules,
  quote,
  readRules,
  validText,
  type Rule,
} from "./herdr-project-rules.ts";
import { confirmYes } from "./prompt.ts";

export const mapUsage = `  workspace herdr map list --state <directory> [--endpoint <socket>]
  workspace herdr map add --state <directory> (--tab "<space / tab>" | --folder <absolute-path>) --project <uuid>
  workspace herdr map remove --state <directory> <number>`;

function describe(rule: Rule) {
  return `${rule.kind} ${quote(rule.value)} -> project ${rule.projectId}`;
}

function newRule(options: Map<string, string>): Rule {
  const project = ProjectId.safeParse(options.get("--project"));
  if (!project.success) throw new CliError("Specify a project UUID.");
  const kind = options.has("--tab") ? "tab" : "folder";
  let value = options.get("--" + kind);
  const limit = `Specify a tab or folder with 1 to ${maxBytes} bytes.`;
  if (!validText(value)) throw new CliError(limit);
  if (kind === "folder") {
    try {
      if (!isAbsolute(value) || !statSync(value).isDirectory()) throw new Error();
      value = realpathSync.native(value);
    } catch {
      throw new CliError("Specify the absolute path of an existing folder.");
    }
    if (!validText(value)) throw new CliError(limit);
  }
  return { kind, value, projectId: project.data.toLowerCase() };
}

async function list(rules: Rule[], socket: string | undefined, output: (s: string) => void) {
  if (socket) coreEndpoint(socket);
  if (!rules.length) output("No project rules.");
  rules.forEach((rule, index) => output(`${index + 1}. ${describe(rule)}`));
  const lines = new Set<string>();
  let reader: HerdrCoreProvider | undefined;
  try {
    reader = new HerdrCoreProvider(coreEndpoint(socket), {
      projects: () => ({ rules, preview: (line) => lines.add(line) }),
      onReading: async () => {},
      onGap: async () => {},
    });
    await reader.start();
    await reader.finished();
  } catch {
    return;
  } finally {
    await reader?.close();
  }
  for (const line of lines) output(line);
}

export async function runMapCommand(
  [verb, ...args]: readonly string[],
  output: (s: string) => void,
  io: { input: Readable; stderr: Writable },
) {
  const number = verb === "remove" ? args.pop() : undefined;
  const allowed =
    verb === "list" ? ["--endpoint"] : verb === "add" ? ["--folder", "--tab", "--project"] : [];
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]!;
    const value = args[i + 1];
    if ((key !== "--state" && !allowed.includes(key)) || options.has(key) || !value)
      throw new CliError(mapUsage);
    options.set(key, value);
  }
  const directory = options.get("--state");
  if (
    !directory ||
    !isAbsolute(directory) ||
    (verb === "add" && options.has("--tab") === options.has("--folder")) ||
    (verb !== "list" && verb !== "add" && !(number && /^[1-9]\d*$/.test(number)))
  )
    throw new CliError(mapUsage);

  const rule = verb === "add" ? newRule(options) : undefined;
  if (rule) {
    const message = `${describe(rule)}\nTab names and folders stay on this device. For new agent runs, only the project ID from this rule goes to the server.\nType yes to save the rule: `;
    if (!(await confirmYes(io, message))) throw new CliError("Project rule cancelled.");
  }
  try {
    if (!rule) {
      try {
        statSync(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          throw new CliError("The state directory does not exist.");
        throw error;
      }
    }
    const state = new HerdrLocalState(directory, Date.now, {}, "herdr-core", verb === "add");
    state.approval();
    if (verb === "list")
      return await list(readRules(state) ?? [], options.get("--endpoint"), output);
    state.updateProjectRules(() => {
      const rules = readRules(state) ?? [];
      if (rule) {
        if (rules.length >= maxRules)
          throw new CliError(`The limit is ${maxRules} project rules. Remove a rule first.`);
        rules.push(rule);
      } else {
        if (Number(number) > rules.length)
          throw new CliError("Specify a rule number from map list.");
        rules.splice(Number(number) - 1, 1);
      }
      return rules;
    });
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      "Cannot access the project rules. Check the private state directory and rule file.",
    );
  }
  output(rule ? "Project rule saved." : "Project rule removed.");
}
