import "server-only";
import pino, { type DestinationStream, type Logger } from "pino";
import { getRequestContext } from "@/lib/request-context";

/**
 * Keys that pino replaces with "[Redacted]". This is a second layer only: the code must never
 * log headers, bodies, passwords, tokens, cookies or secrets.
 */
export const REDACT_PATHS: readonly string[] = [
  "authorization",
  "cookie",
  '["set-cookie"]',
  "password",
  "token",
  "secret",
  "*.authorization",
  "*.cookie",
  '*["set-cookie"]',
  "*.password",
  "*.token",
  "*.secret",
];

/** Error class names, for example `PrismaClientKnownRequestError`. */
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** Error codes: Better Auth codes, Prisma codes (`P2002`) and Node.js codes (`ECONNREFUSED`). */
const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Returns the code if it has the format of an error code (no request data). */
export function safeErrorCode(code: unknown): string | number | undefined {
  if (typeof code === "number") {
    return Number.isInteger(code) ? code : undefined;
  }
  return typeof code === "string" && SAFE_CODE.test(code) ? code : undefined;
}

/**
 * Keeps only the error class name and a safe error code of a log argument.
 * Never the message, the stack, the cause or other data.
 */
export function reduceLogArg(arg: unknown): { name: string; code?: string | number } {
  if (!isRecord(arg)) {
    return { name: typeof arg };
  }
  const rawName = typeof arg.name === "string" ? arg.name : arg.constructor?.name;
  const name = typeof rawName === "string" && SAFE_NAME.test(rawName) ? rawName : "Object";
  const code =
    safeErrorCode(arg.code) ?? (isRecord(arg.body) ? safeErrorCode(arg.body.code) : undefined);
  return code === undefined ? { name } : { name, code };
}

/**
 * Makes a logger that writes one JSON line per entry to `destination`. The output has no
 * process ID and no host name. An `Error` argument, and any value under the `err` or `error` key,
 * is reduced to its class name and safe code, so a message, a stack, a body or headers never go
 * into the log.
 */
export function createLogger(destination: DestinationStream): Logger {
  return pino(
    {
      level: "info",
      base: null,
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      redact: { paths: [...REDACT_PATHS], censor: "[Redacted]" },
      // A value under `err` or `error` is reduced to its class name and safe code. This replaces
      // pino's default `err` serializer, which writes the message and the stack.
      serializers: { err: reduceLogArg, error: reduceLogArg },
      hooks: {
        logMethod(args, method) {
          const safeArgs = args.map((arg) =>
            arg instanceof Error ? { error: reduceLogArg(arg) } : arg,
          ) as Parameters<typeof method>;
          return method.apply(this, safeArgs);
        },
      },
    },
    destination,
  );
}

/**
 * Writes each line synchronously through `process.stdout.write`. On Linux, writes to files and
 * pipes are synchronous, so a serverless function does not lose lines when it stops.
 */
const stdoutDestination: DestinationStream = {
  write: (line: string) => {
    process.stdout.write(line);
  },
};

let rootLogger: Logger | undefined;

/**
 * Returns a logger for the current request. Each line has the `requestId` and, after
 * authentication, the `userId` of the request. Outside a request it returns the root logger.
 */
export function getLogger({ bindRequest = true } = {}): Logger {
  rootLogger ??= createLogger(stdoutDestination);
  const context = bindRequest ? getRequestContext() : undefined;
  if (!context) {
    return rootLogger;
  }
  return rootLogger.child(
    context.userId === undefined
      ? { requestId: context.requestId }
      : { requestId: context.requestId, userId: context.userId },
  );
}
