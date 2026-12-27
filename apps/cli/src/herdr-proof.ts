import type { AgentType } from "./agent-observation.ts";

export const shells = new Set(["sh", "bash", "zsh", "fish", "nu", "dash", "ksh", "tcsh"]);
const clients = new Set(["docker", "podman", "nerdctl"]);
const knownPrograms = new Set([
  ...clients,
  ...shells,
  "node",
  "bun",
  "python",
  "python3",
  "ruby",
  "perl",
  "deno",
  "npx",
  "npm",
  "pnpm",
  "yarn",
  "sudo",
  "env",
  "ssh",
  "mosh",
  "telnet",
  "kubectl",
  "docker-compose",
  "tmux",
  "screen",
  "zellij",
  "vi",
  "vim",
  "nvim",
  "nano",
  "emacs",
  "code",
  "hx",
]);
const program = (path: string) => path.slice(path.lastIndexOf("/") + 1);

// Only consume options with known arity, in their own command context.
// Stop at the first positional argument. Never search later words for an agent.
function directCommand(argv: string[], client: string, app: AgentType) {
  let index = 1;
  function options(values: string[], flags: string[] = []) {
    while (argv[index]?.startsWith("-")) {
      const arg = argv[index++]!;
      if (arg === "--") break;
      if (flags.includes(arg)) continue;
      const eq = arg.indexOf("=");
      if (eq > 0 && arg.startsWith("--")) {
        if (!values.includes(arg.slice(0, eq)) || eq === arg.length - 1) return false;
      } else {
        if (!values.includes(arg) || !argv[index] || argv[index]!.startsWith("-")) return false;
        index++;
      }
    }
    return true;
  }
  if (client === "docker" && !options(["--context", "-c", "-H", "--host", "--config"]))
    return false;
  const compose = client === "docker" && argv[index] === "compose";
  if (compose) {
    index++;
    if (
      !options(
        [
          "-f",
          "--file",
          "-p",
          "--project-name",
          "--project-directory",
          "--env-file",
          "--profile",
          "--parallel",
          "--ansi",
          "--progress",
        ],
        ["--compatibility"],
      )
    )
      return false;
  }
  if (argv[index++] !== "exec") return false;
  const values = ["-e", "--env", "-u", "--user", "-w", "--workdir"];
  const flags = ["-i", "--interactive"];
  if (compose) {
    flags.push("-T", "--no-TTY");
    values.push("--index");
  } else {
    flags.push("-t", "-it", "-ti", "--tty");
    values.push("--env-file");
  }
  if (!options(values, flags)) return false;
  const target = argv[index++];
  if (!target || target.startsWith("-") || /\s/.test(target)) return false;
  const command = argv[index];
  return !!command && !/^[-]|[=\s\0]/.test(command) && allowed(app, program(command));
}

function allowed(app: AgentType, name: string) {
  return app !== "unknown" && (name === app || (app === "claude" && name === "claude-code"));
}

// Use only fixed program names in the fingerprint. Never include a path or argument.
export function classify(app: AgentType, name: string, argv: string[], start?: string) {
  const identity = classifyProgram(app, name, argv);
  return start ? identity : { ...identity, level: "occupant" };
}

function classifyProgram(app: AgentType, name: string, argv: string[]) {
  const client = program(name);
  const executable = program(argv[0] ?? "");
  // argv[0] can remain an alias after exec. Prefer the visible name for level c.
  const foreground = client || executable;
  const occupant = knownPrograms.has(foreground)
    ? { level: "occupant", program: foreground }
    : { level: "occupant", program: "", privateName: foreground };
  const names = [client, executable];
  const container = names.find((value) => clients.has(value));
  if (container) {
    const direct = client === executable && app !== "unknown" && directCommand(argv, client, app);
    return direct ? { level: "direct", program: container } : occupant;
  }
  const shell = names.find((value) => shells.has(value) || value === "env");
  if (shell) return occupant;
  if (knownPrograms.has(client) && client !== "node" && client !== "bun") return occupant;
  const runtime = names.find((value) => value === "node" || value === "bun");
  const candidate = runtime
    ? program(argv[1]?.startsWith("-") ? "" : (argv[1] ?? ""))
    : names.find((value) => allowed(app, value));
  if (candidate && allowed(app, candidate))
    return { level: "process", program: runtime ? runtime + "/" + candidate : candidate };
  return occupant;
}
