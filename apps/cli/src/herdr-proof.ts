import type { AgentType } from "./agent-observation.ts";

export const shells = new Set(["sh", "bash", "zsh", "fish", "nu", "dash", "ksh", "tcsh"]);
const clients = new Set(["docker", "podman", "nerdctl"]);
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
  const action = argv[index++];
  if (action !== "exec" && action !== "run") return false;
  const values = ["-e", "--env", "-u", "--user", "-w", "--workdir"];
  const flags = ["-i", "--interactive"];
  if (compose) {
    flags.push("-T", "--no-TTY");
    if (action === "exec") values.push("--index");
  } else {
    flags.push("-t", "-it", "-ti", "--tty");
    values.push("--env-file");
  }
  if (action === "run") {
    flags.push("--rm");
    values.push("--name", "-v", "--volume", "-p", "--publish");
    if (compose) flags.push("--no-deps", "--service-ports");
  }
  if (!options(values, flags)) return false;
  const target = argv[index++];
  if (!target || target.startsWith("-") || /\s/.test(target)) return false;
  const command = argv[index];
  return !!command && !/^[-]|[=\s\0]/.test(command) && program(command) === app;
}

// Only the result of the classification survives this call. In particular,
// no command argument is part of a client or process fingerprint.
export function proofLevel(app: AgentType, name: string, argv: string[], start?: string) {
  if (!start || app === "unknown") return "occupant";
  const client = program(name);
  const executable = program(argv[0] ?? "");
  if (
    [client, executable].some(
      (value) =>
        shells.has(value) || value.endsWith(".sh") || value === "docker-compose" || value === "env",
    )
  )
    return "occupant";
  if (!clients.has(client) && !clients.has(executable)) return "process";
  return clients.has(client) && client === executable && directCommand(argv, client, app)
    ? "direct"
    : "occupant";
}
