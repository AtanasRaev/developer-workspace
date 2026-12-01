import { APIError } from "better-auth/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { internalServerError, logAuthErrorResponse, safeAuthLog, safeLogMessage } from "@/lib/auth";
import { safeErrorCode } from "@/lib/logger";
import { captureLogs, withoutTime } from "../setup/logs";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Captures the logger output and the console. Auth logs must not use the console. */
function capture() {
  const logs = captureLogs();
  const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}),
  );
  return {
    /** The log lines without the timestamp. */
    lines: () => logs.lines().map(withoutTime),
    expectNoConsole: () => {
      for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
    },
  };
}

describe("safeLogMessage", () => {
  it.each(["Invalid password", "User not found", "Failed to create user", "INTERNAL_SERVER_ERROR"])(
    "keeps the fixed message %j",
    (message) => {
      expect(safeLogMessage(message)).toBe(message);
    },
  );

  it.each([
    ["Invalid callbackURL: https://evil.example/?token=SECRET-TOKEN", "Invalid callbackURL"],
    ["Invalid origin: https://evil.example\r\n[fake] line", "Invalid origin"],
    ["Invalid redirectURL: x", "Invalid redirectURL"],
    ["Invalid errorCallbackURL: x", "Invalid errorCallbackURL"],
    ["Invalid newUserCallbackURL: x", "Invalid newUserCallbackURL"],
  ])("keeps only the fixed start of %j", (message, expected) => {
    expect(safeLogMessage(message)).toBe(expected);
  });

  it.each([
    "Sign-up attempt for existing email: owner@example.com",
    "Invalid password for owner@example.com",
    "Invalid callbackURLs: x",
    "duplicate key value violates unique constraint",
    "",
  ])("replaces the unlisted message %j", (message) => {
    expect(safeLogMessage(message)).toBe("Unlisted log message");
  });

  it("replaces a message that is not a string (for example an error)", () => {
    expect(safeLogMessage(new Error("Invalid password"))).toBe("Unlisted log message");
    expect(safeLogMessage({ toString: () => "Invalid password" })).toBe("Unlisted log message");
  });
});

describe("safeErrorCode", () => {
  it.each(["INVALID_EMAIL_OR_PASSWORD", "P2002", "ECONNREFUSED", 500, 23505])(
    "keeps %j",
    (code) => {
      expect(safeErrorCode(code)).toBe(code);
    },
  );

  it.each(["token-abc123", "owner@example.com", "P2002 secret", "lower", "", 1.5, null, {}])(
    "drops %j",
    (code) => {
      expect(safeErrorCode(code)).toBeUndefined();
    },
  );
});

describe("safeAuthLog", () => {
  it("writes warnings and errors as JSON lines with the better-auth component", () => {
    const out = capture();
    safeAuthLog("warn", "Invalid password");
    safeAuthLog("error", "Failed to create user");
    expect(out.lines()).toEqual([
      { level: "warn", component: "better-auth", msg: "Invalid password" },
      { level: "error", component: "better-auth", msg: "Failed to create user" },
    ]);
    out.expectNoConsole();
  });

  it("drops debug and info messages", () => {
    const out = capture();
    safeAuthLog("info", "Sign-up attempt for existing email: owner@example.com");
    safeAuthLog("debug", "debug data");
    expect(out.lines()).toEqual([]);
    out.expectNoConsole();
  });

  it("writes only the fixed start of a message with a URL", () => {
    const out = capture();
    safeAuthLog("error", "Invalid callbackURL: https://evil.example/?token=SYNTHETIC-TOKEN-0001");
    expect(out.lines()).toEqual([
      { level: "error", component: "better-auth", msg: "Invalid callbackURL" },
    ]);
  });

  it("reduces each extra argument to its name and a safe code", () => {
    const out = capture();
    const error = Object.assign(new Error("failed for owner@example.com with secret-password"), {
      code: "P2002",
      meta: { target: "owner@example.com" },
    });
    const unsafe = Object.assign(new Error("x"), { name: "Bad name secret-token", code: "tok-1" });
    safeAuthLog("error", "Failed to create user", error, unsafe, "token-value", { password: "x" });
    expect(out.lines()).toEqual([
      {
        level: "error",
        component: "better-auth",
        msg: "Failed to create user",
        details: [
          { name: "Error", code: "P2002" },
          { name: "Object" },
          { name: "string" },
          { name: "Object" },
        ],
      },
    ]);
  });

  it("takes the code of an APIError from its body", () => {
    const out = capture();
    safeAuthLog(
      "warn",
      "Invalid password",
      new APIError("FORBIDDEN", { code: "SOME_CODE", message: "m" }),
    );
    expect(out.lines()).toEqual([
      {
        level: "warn",
        component: "better-auth",
        msg: "Invalid password",
        details: [{ name: "APIError", code: "SOME_CODE" }],
      },
    ]);
  });
});

describe("logAuthErrorResponse", () => {
  it("logs client errors as warnings with the status and the code", async () => {
    const out = capture();
    await logAuthErrorResponse(
      Response.json({ code: "SIGNUP_NOT_ALLOWED", message: "owner@example.com" }, { status: 403 }),
    );
    expect(out.lines()).toEqual([
      {
        level: "warn",
        component: "better-auth",
        msg: "API error 403",
        details: [{ code: "SIGNUP_NOT_ALLOWED" }],
      },
    ]);
  });

  it("logs server errors as errors without the message", async () => {
    const out = capture();
    await logAuthErrorResponse(Response.json({ message: "secret detail" }, { status: 500 }));
    expect(out.lines()).toEqual([
      { level: "error", component: "better-auth", msg: "API error 500" },
    ]);
  });

  it("does not log a code with request data or a body that is not JSON", async () => {
    const out = capture();
    await logAuthErrorResponse(Response.json({ code: "token-abc" }, { status: 400 }));
    await logAuthErrorResponse(new Response("Not Found SECRET", { status: 404 }));
    expect(out.lines()).toEqual([
      { level: "warn", component: "better-auth", msg: "API error 400" },
      { level: "warn", component: "better-auth", msg: "API error 404" },
    ]);
  });

  it("does not log success and redirect responses", async () => {
    const out = capture();
    await logAuthErrorResponse(new Response(null, { status: 200 }));
    await logAuthErrorResponse(new Response(null, { status: 302 }));
    expect(out.lines()).toEqual([]);
    out.expectNoConsole();
  });
});

describe("internalServerError", () => {
  it("has a generic body", async () => {
    const res = internalServerError();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      code: "INTERNAL_SERVER_ERROR",
      message: "Internal server error.",
    });
  });
});
