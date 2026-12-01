import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLogger, getLogger, REDACT_PATHS, reduceLogArg } from "@/lib/logger";
import { runWithRequestContext, setRequestUserId } from "@/lib/request-context";
import { captureLogs } from "../setup/logs";

afterEach(() => {
  vi.restoreAllMocks();
});

/** A logger that writes its lines to an array. */
function memoryLogger() {
  const lines: string[] = [];
  const logger = createLogger({ write: (line: string) => void lines.push(line) });
  return {
    logger,
    parsed: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>),
    raw: () => lines.join(""),
  };
}

const REQUEST_ID = "01890000-0000-7000-8000-000000000001";
const USER_ID = "01890000-0000-7000-8000-0000000000ff";

describe("createLogger", () => {
  it("writes one JSON line with a label level, an ISO time and no pid or host name", () => {
    const { logger, parsed } = memoryLogger();
    logger.info({ event: "test" }, "Message");
    const [line] = parsed();
    expect(line).toMatchObject({ level: "info", event: "test", msg: "Message" });
    expect(typeof line!.time).toBe("string");
    expect(new Date(line!.time as string).toISOString()).toBe(line!.time);
    expect(line).not.toHaveProperty("pid");
    expect(line).not.toHaveProperty("hostname");
  });

  it.each(["authorization", "cookie", "set-cookie", "password", "token", "secret"])(
    "redacts %s at the top level and one level deep",
    (key) => {
      const { logger, parsed, raw } = memoryLogger();
      logger.info({ [key]: "SECRET-VALUE-1", nested: { [key]: "SECRET-VALUE-2" } }, "x");
      const [line] = parsed();
      expect(line![key]).toBe("[Redacted]");
      expect((line!.nested as Record<string, unknown>)[key]).toBe("[Redacted]");
      expect(raw()).not.toContain("SECRET-VALUE");
    },
  );

  it("has the documented redact paths", () => {
    expect(REDACT_PATHS).toContain('["set-cookie"]');
    expect(REDACT_PATHS).toContain('*["set-cookie"]');
  });

  it("reduces an Error argument to its name and safe code, without message or stack", () => {
    const { logger, parsed, raw } = memoryLogger();
    const error = Object.assign(new Error("failed for owner@example.com"), { code: "P2002" });
    logger.error(error, "Failed");
    logger.error(error);
    const lines = parsed();
    expect(lines[0]).toMatchObject({ msg: "Failed", error: { name: "Error", code: "P2002" } });
    expect(lines[1]).toMatchObject({ error: { name: "Error", code: "P2002" } });
    for (const line of lines) {
      expect(line).not.toHaveProperty("err");
      expect(line).not.toHaveProperty("stack");
    }
    expect(raw()).not.toContain("owner@example.com");
    expect(raw()).not.toMatch(/\bat /);
  });

  /** An error like a better-call APIError: enumerable status, body and headers. */
  function apiLikeError(): Error {
    return Object.assign(new Error("session for owner@example.com"), {
      name: "APIError",
      status: "UNAUTHORIZED",
      statusCode: 401,
      body: { code: "FAILED_TO_GET_SESSION", message: "secret body owner@example.com" },
      headers: { "set-cookie": "better-auth.session_token=SECRET-TOKEN" },
    });
  }

  it.each([
    [
      "err",
      "an Error",
      () => Object.assign(new Error("failed owner@example.com"), { code: "P2002" }),
      { name: "Error", code: "P2002" },
    ],
    [
      "error",
      "an Error",
      () => Object.assign(new Error("failed owner@example.com"), { code: "P2002" }),
      { name: "Error", code: "P2002" },
    ],
    ["err", "an API-like error", apiLikeError, { name: "APIError", code: "FAILED_TO_GET_SESSION" }],
    [
      "error",
      "an API-like error",
      apiLikeError,
      { name: "APIError", code: "FAILED_TO_GET_SESSION" },
    ],
  ])("reduces %s with %s to its name and safe code only", (key, _label, make, expected) => {
    const { logger, parsed, raw } = memoryLogger();
    logger.error({ event: "test", [key]: make() }, "Failed");
    const [line] = parsed();
    expect(line![key]).toEqual(expected);
    expect(line).not.toHaveProperty("stack");
    const text = raw();
    expect(text).not.toContain("owner@example.com");
    expect(text).not.toContain("SECRET-TOKEN");
    expect(text).not.toContain("set-cookie");
    expect(text).not.toMatch(/\bat /);
  });
});

describe("getLogger", () => {
  it("writes to stdout without request fields outside a request", () => {
    const logs = captureLogs();
    getLogger().info({ event: "outside" }, "Outside");
    const [line] = logs.lines();
    expect(line).toMatchObject({ event: "outside" });
    expect(line).not.toHaveProperty("requestId");
    expect(line).not.toHaveProperty("userId");
  });

  it("adds the request ID and, after authentication, the user ID", () => {
    const logs = captureLogs();
    runWithRequestContext({ requestId: REQUEST_ID }, () => {
      getLogger().info("Before");
      setRequestUserId(USER_ID);
      getLogger().info("After");
    });
    const [before, after] = logs.lines();
    expect(before).toMatchObject({ requestId: REQUEST_ID, msg: "Before" });
    expect(before).not.toHaveProperty("userId");
    expect(after).toMatchObject({ requestId: REQUEST_ID, userId: USER_ID, msg: "After" });
  });

  it("keeps the request fields of concurrent requests apart", async () => {
    const logs = captureLogs();
    const ids = Array.from(
      { length: 20 },
      (_, i) => `01890000-0000-7000-8000-${String(i).padStart(12, "0")}`,
    );
    await Promise.all(
      ids.map((id, i) =>
        runWithRequestContext({ requestId: id }, async () => {
          await sleep(20 - i);
          setRequestUserId(id);
          await sleep(i);
          getLogger().info("Line");
        }),
      ),
    );
    const lines = logs.lines();
    expect(lines).toHaveLength(ids.length);
    for (const line of lines) {
      expect(line.userId).toBe(line.requestId);
    }
  });
});

describe("reduceLogArg", () => {
  it("keeps the name and a safe code only", () => {
    expect(reduceLogArg(Object.assign(new Error("secret"), { code: "ECONNREFUSED" }))).toEqual({
      name: "Error",
      code: "ECONNREFUSED",
    });
    expect(reduceLogArg(Object.assign(new Error("x"), { code: "postgres://u:p@h" }))).toEqual({
      name: "Error",
    });
    expect(reduceLogArg("text")).toEqual({ name: "string" });
  });
});
