import { Agent as HttpAgent, request as httpRequest } from "node:http";
import type { IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { CliError } from "./error.ts";

const httpsAgent = new HttpsAgent({ keepAlive: false, rejectUnauthorized: true });
const httpAgent = new HttpAgent({ keepAlive: false });

async function readJson(response: IncomingMessage, maxResponse: number): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxResponse) throw new Error();
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
}

export function requestJson(
  url: URL,
  token: string,
  service: "timer" | "task",
  maxResponse: number,
  body?: string,
) {
  const secure = url.protocol === "https:";
  const send = secure ? httpsRequest : httpRequest;

  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const outgoing = send(
      url,
      {
        agent: secure ? httpsAgent : httpAgent,
        signal: AbortSignal.timeout(10_000),
        method: body === undefined ? "GET" : "PATCH",
        headers: {
          Accept: "application/json",
          ...(body === undefined
            ? {}
            : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }),
        },
      },
      async (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          response.destroy();
          reject(
            new CliError(`The ${service} server redirected the request. Redirects are refused.`),
          );
          return;
        }

        try {
          resolve({ status, body: await readJson(response, maxResponse) });
        } catch {
          reject(new CliError(`The ${service} server did not return a valid response.`));
        }
      },
    );
    outgoing.once("error", () =>
      reject(new CliError(`The ${service} server could not be reached safely.`)),
    );
    outgoing.setHeader("Authorization", `Bearer ${token}`);
    outgoing.end(body);
  });
}

export function field(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return (value as Record<string, unknown>)[key];
}
