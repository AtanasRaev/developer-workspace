import { Agent as HttpAgent, request as httpRequest } from "node:http";
import type { ClientRequest, IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import {
  HERDR_BASELINE_BOUND_HEADER,
  HERDR_MINIMUM_BASELINE_HEADER,
} from "@devws/contracts/herdr-values";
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
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)),
  ) as unknown;
}

function handleRequestFailure(outgoing: ClientRequest, fail: () => void) {
  let responded = false;
  outgoing.once("response", () => {
    responded = true;
  });
  outgoing.once("upgrade", (_response, socket) => {
    socket.destroy();
    fail();
  });
  outgoing.once("error", fail);
  outgoing.once("close", () => {
    if (!responded) fail();
  });
}

export function requestJson(
  url: URL,
  token: string,
  service: "timer" | "task",
  maxResponse: number,
  body?: string,
) {
  return requestBoundedJson(url, { Authorization: `Bearer ${token}` }, service, maxResponse, body);
}

export function requestLocalMonitoring(url: URL, cookie: string) {
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw new CliError("Use a literal loopback HTTP origin.");
  }
  return requestBoundedJson(url, { Cookie: cookie }, "monitoring", 4 * 1024 * 1024);
}

function requestBoundedJson(
  url: URL,
  auth: { Authorization: string } | { Cookie: string } | undefined,
  service: "timer" | "task" | "monitoring" | "schema",
  maxResponse: number,
  body?: string,
  signal?: AbortSignal,
) {
  const secure = url.protocol === "https:";
  const send = secure ? httpsRequest : httpRequest;

  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const outgoing = send(
      url,
      {
        agent: secure ? httpsAgent : httpAgent,
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(5000)])
          : AbortSignal.timeout(10_000),
        ...(service === "monitoring" ? { maxHeaderSize: 8192 } : {}),
        method: body === undefined ? "GET" : "PATCH",
        headers: {
          ...auth,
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
        if (service === "monitoring" && status !== 200) {
          response.destroy();
          resolve({ status, body: undefined });
          return;
        }

        try {
          resolve({ status, body: await readJson(response, maxResponse) });
        } catch {
          reject(new CliError(`The ${service} server did not return a valid response.`));
        }
      },
    );
    handleRequestFailure(outgoing, () =>
      reject(new CliError(`The ${service} server could not be reached safely.`)),
    );
    outgoing.end(body);
  });
}

// Check the public schema without the device credential or any provider data.
export async function supportsSessions(
  origin: URL,
  signal: AbortSignal,
): Promise<boolean | "projects"> {
  const result = await requestBoundedJson(
    new URL("/api/v1/openapi.json", origin),
    undefined,
    "schema",
    2 * 1024 * 1024,
    undefined,
    signal,
  ).catch(() => undefined);
  if (result?.status !== 200) return false;
  const schema = field(field(field(result.body, "components"), "schemas"), "HerdrSubmissionInput");
  const variants = field(schema, "oneOf");
  if (!Array.isArray(variants)) return false;
  for (const variant of variants) {
    const props = field(variant, "properties");
    const reading = field(field(field(props, "observations"), "items"), "properties");
    if (
      field(field(props, "kind"), "const") === "baseline" &&
      field(field(props, "durableSessions"), "const") === true &&
      field(field(reading, "slotId"), "type") === "string" &&
      field(field(props, "endedSessionIds"), "type") === "array"
    )
      return field(field(reading, "projectId"), "type") === "string" ? "projects" : true;
  }
  return false;
}

export function field(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return (value as Record<string, unknown>)[key];
}

/** Sends one HTTPS submission. Only an empty 204 response acknowledges it. */
export function postAcknowledgment(url: URL, token: string, body: string, signal: AbortSignal) {
  return new Promise<{ status: number; minimumBaselineAt?: number }>((resolve, reject) => {
    const fail = () => reject(new CliError("HERDR_INTAKE_UNAVAILABLE"));
    const outgoing = httpsRequest(
      url,
      {
        agent: httpsAgent,
        signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
        maxHeaderSize: 8192,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          Authorization: `Bearer ${token}`,
          [HERDR_BASELINE_BOUND_HEADER]: "1",
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status !== 204) {
          const header = response.headers[HERDR_MINIMUM_BASELINE_HEADER];
          const minimum = typeof header === "string" ? Date.parse(header) : NaN;
          const minimumBaselineAt =
            status === 409 && Number.isFinite(minimum) && new Date(minimum).toISOString() === header
              ? minimum
              : undefined;
          response.destroy();
          if (status >= 300 && status < 400) fail();
          else resolve({ status, minimumBaselineAt });
          return;
        }
        const length = response.headers["content-length"];
        if ((length !== undefined && length !== "0") || response.headers["transfer-encoding"]) {
          response.destroy();
          fail();
          return;
        }
        response.once("error", fail);
        response.once("aborted", fail);
        response.once("close", () => {
          if (!response.complete) fail();
        });
        response.once("data", () => {
          response.destroy();
          fail();
        });
        response.once("end", () => resolve({ status: 204 }));
        response.resume();
      },
    );
    handleRequestFailure(outgoing, fail);
    outgoing.end(body);
  });
}
