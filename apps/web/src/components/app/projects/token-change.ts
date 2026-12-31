import { apiFetch } from "@/lib/api/client";
import type { TerminalTokenSummary, IssuedTerminalToken } from "@devws/contracts";
import { readIssueCode } from "../resource-mutation";

export type TokenChange = { id: string } | { control: boolean } | { purpose: "TASK_READ" };
type Outcome =
  | { kind: "issued"; token: string; summary: TerminalTokenSummary }
  | { kind: "revoked"; summary: TerminalTokenSummary }
  | { kind: "refused"; code?: string }
  | { kind: "expired" | "unknown" };

function confirmedChange(payload: unknown, input: TokenChange): Outcome {
  // The server validates the response schema. Do not initialize Zod object schemas in the browser,
  // because their runtime compilation probe violates the application's CSP.
  if (typeof payload !== "object" || payload === null || !("data" in payload))
    return { kind: "unknown" };
  const { data } = payload;
  if (
    typeof data !== "object" ||
    data === null ||
    !("id" in data) ||
    typeof data.id !== "string" ||
    !data.id
  )
    return { kind: "unknown" };
  if ("id" in input) {
    return data.id === input.id &&
      "revokedAt" in data &&
      typeof data.revokedAt === "string" &&
      Number.isFinite(Date.parse(data.revokedAt))
      ? { kind: "revoked", summary: data as TerminalTokenSummary }
      : { kind: "unknown" };
  }
  const prefix = ("purpose" in input ? "dwsq_" : "dwst_") + data.id + "_";
  if (
    !("token" in data) ||
    typeof data.token !== "string" ||
    !data.token.startsWith(prefix) ||
    !/^[A-Za-z0-9_-]{43}$/.test(data.token.slice(prefix.length))
  )
    return { kind: "unknown" };
  const { token, ...summary } = data as IssuedTerminalToken;
  return { kind: "issued", token, summary };
}

export async function changeToken(
  apiPath: string,
  input: TokenChange,
  signal: AbortSignal,
): Promise<Outcome> {
  const revoke = "id" in input;
  try {
    const result = await apiFetch(revoke ? `${apiPath}/${input.id}` : apiPath, {
      method: revoke ? "DELETE" : "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      body: revoke ? "{}" : JSON.stringify(input),
    });
    if (result.status === 401) return { kind: "expired" };
    if (result.status >= 400 && result.status < 500)
      return {
        kind: "refused",
        code: result.status === 409 ? await readIssueCode(result) : undefined,
      };
    if (!result.ok) return { kind: "unknown" };
    return confirmedChange(await result.json(), input);
  } catch {
    // The server might have committed the change before the connection failed.
  }
  return { kind: "unknown" };
}
