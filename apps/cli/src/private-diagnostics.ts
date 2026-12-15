import { debuglog } from "node:util";
import { CliError } from "./error.ts";

export function requirePrivateDiagnostics() {
  // Node debug output can inspect request options, raw terminal input, and Git arguments.
  const debugCategories = ["http", "https", "net", "tls", "stream", "child_process"];
  const tlsDiagnostic = /^--(?:trace-tls|tls-keylog)(?:=|$)/;
  const nodeOptions = (process.env.NODE_OPTIONS ?? "").replaceAll(/["\\]/g, "").split(/\s+/);
  const tracesTls = [...process.execArgv, ...nodeOptions].some((option) =>
    tlsDiagnostic.test(option.replaceAll("_", "-")),
  );

  if (
    tracesTls ||
    process.env.NODE_DEBUG_NATIVE ||
    debugCategories.some((category) => debuglog(category).enabled)
  ) {
    throw new CliError("Disable Node diagnostics before running workspace.");
  }
}
