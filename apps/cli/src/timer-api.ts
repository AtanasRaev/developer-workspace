import { Agent as HttpAgent, request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import {
  TerminalControlResult,
  TerminalStartResult,
  TerminalTimerSnapshot,
} from "@devws/contracts/terminal";
import { CliError } from "./error.ts";
import type { PendingMutation, Target } from "./state.ts";

const maxResponse = 16_384;
const httpsAgent = new HttpsAgent({ keepAlive: false, rejectUnauthorized: true });
const httpAgent = new HttpAgent({ keepAlive: false });

async function readJson(response: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxResponse) throw new CliError("The timer server response was too large.");
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
}

function request(target: Target, token: string, input?: PendingMutation["input"]) {
  const url = new URL(`/api/v1/workspaces/${target.workspace}/timer`, target.server);
  if (input?.action !== "start") url.searchParams.set("projectId", target.project);
  const secure = url.protocol === "https:";
  const send = secure ? httpsRequest : httpRequest;

  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const body = input ? JSON.stringify(input) : undefined;
    const outgoing = send(
      url,
      {
        agent: secure ? httpsAgent : httpAgent,
        signal: AbortSignal.timeout(10_000),
        method: input ? "PATCH" : "GET",
        headers: {
          Accept: "application/json",
          ...(body
            ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }
            : {}),
        },
      },
      async (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.destroy();
          reject(new CliError("The timer server redirected the request. Redirects are refused."));
          return;
        }

        try {
          resolve({ status, body: await readJson(response) });
        } catch {
          reject(new CliError("The timer server did not return a valid response."));
        }
      },
    );
    outgoing.once("error", () =>
      reject(new CliError("The timer server could not be reached safely.")),
    );
    outgoing.setHeader("Authorization", `Bearer ${token}`);
    outgoing.end(body);
  });
}

function field(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return (value as Record<string, unknown>)[key];
}

class TimerRejection extends CliError {
  final: boolean;

  constructor(message: string, final = false) {
    super(message);
    this.final = final;
  }
}

function rejection(status: number, body: unknown) {
  const error = field(body, "error");
  const code = field(error, "code");
  const requestId = field(error, "requestId");
  const apiError = typeof requestId === "string" && /^[0-9a-f-]{36}$/i.test(requestId);
  if (status === 401 && code === "UNAUTHENTICATED") {
    return new TimerRejection("The project token is invalid, expired, or revoked.");
  }
  if (status === 403 && code === "FORBIDDEN") {
    return new TimerRejection(
      "This token does not have permission for the mapped project or action.",
    );
  }
  if (status === 404 && (code === "WORKSPACE_NOT_FOUND" || code === "NOT_FOUND")) {
    return new TimerRejection("The mapped workspace or project was not found.");
  }
  if (status === 409 && code === "CONFLICT") {
    return new TimerRejection(
      "The timer request conflicts with current state. Run workspace status to check the timer.",
      apiError,
    );
  }
  if (status === 400 && code === "VALIDATION_ERROR") {
    return new TimerRejection("The timer server rejected the request as invalid.", apiError);
  }
  return new TimerRejection("The timer server could not confirm the result.");
}

export async function readTimer(target: Target, token: string) {
  const { status, body } = await request(target, token);
  if (status !== 200) throw rejection(status, body);
  const timer = TerminalTimerSnapshot.safeParse(field(body, "data"));
  if (!timer.success) throw new CliError("The timer server did not return a valid timer state.");
  return timer.data;
}

export async function sendMutation(pending: PendingMutation, token: string) {
  const { status, body } = await request(pending.target, token, pending.input);
  if (status !== 200) {
    const error = rejection(status, body);
    if (error.final) return { rejected: error };
    throw error;
  }

  const schema = pending.input.action === "start" ? TerminalStartResult : TerminalControlResult;
  const result = schema.safeParse(field(body, "data"));
  if (!result.success) throw new CliError("The timer server could not confirm the action.");
  return { data: result.data };
}
