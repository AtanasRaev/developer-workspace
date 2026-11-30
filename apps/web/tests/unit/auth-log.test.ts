import { APIError } from "better-auth/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  internalServerError,
  logAuthErrorResponse,
  safeAuthLog,
  safeErrorCode,
  safeLogMessage,
} from "@/lib/auth";

afterEach(() => {
  vi.restoreAllMocks();
});

function spyConsole() {
  return {
    warn: vi.spyOn(console, "warn").mockImplementation(() => {}),
    error: vi.spyOn(console, "error").mockImplementation(() => {}),
    log: vi.spyOn(console, "log").mockImplementation(() => {}),
    info: vi.spyOn(console, "info").mockImplementation(() => {}),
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
  it("writes warnings and errors with the [better-auth] prefix", () => {
    const spy = spyConsole();
    safeAuthLog("warn", "Invalid password");
    safeAuthLog("error", "Failed to create user");
    expect(spy.warn).toHaveBeenCalledWith("[better-auth] Invalid password");
    expect(spy.error).toHaveBeenCalledWith("[better-auth] Failed to create user");
  });

  it("drops debug and info messages", () => {
    const spy = spyConsole();
    safeAuthLog("info", "Sign-up attempt for existing email: owner@example.com");
    safeAuthLog("debug", "debug data");
    for (const method of Object.values(spy)) {
      expect(method).not.toHaveBeenCalled();
    }
  });

  it("writes only the fixed start of a message with a URL", () => {
    const spy = spyConsole();
    safeAuthLog("error", "Invalid callbackURL: https://evil.example/?token=SYNTHETIC-TOKEN-0001");
    expect(spy.error).toHaveBeenCalledWith("[better-auth] Invalid callbackURL");
  });

  it("reduces each extra argument to its name and a safe code", () => {
    const spy = spyConsole();
    const error = Object.assign(new Error("failed for owner@example.com with secret-password"), {
      code: "P2002",
      meta: { target: "owner@example.com" },
    });
    const unsafe = Object.assign(new Error("x"), { name: "Bad name secret-token", code: "tok-1" });
    safeAuthLog("error", "Failed to create user", error, unsafe, "token-value", { password: "x" });
    expect(spy.error).toHaveBeenCalledWith(
      "[better-auth] Failed to create user",
      { name: "Error", code: "P2002" },
      { name: "Object" },
      { name: "string" },
      { name: "Object" },
    );
  });

  it("takes the code of an APIError from its body", () => {
    const spy = spyConsole();
    safeAuthLog(
      "warn",
      "Invalid password",
      new APIError("FORBIDDEN", { code: "SOME_CODE", message: "m" }),
    );
    expect(spy.warn).toHaveBeenCalledWith("[better-auth] Invalid password", {
      name: "APIError",
      code: "SOME_CODE",
    });
  });
});

describe("logAuthErrorResponse", () => {
  it("logs client errors as warnings with the status and the code", async () => {
    const spy = spyConsole();
    await logAuthErrorResponse(
      Response.json({ code: "SIGNUP_NOT_ALLOWED", message: "owner@example.com" }, { status: 403 }),
    );
    expect(spy.warn).toHaveBeenCalledWith("[better-auth] API error 403", {
      code: "SIGNUP_NOT_ALLOWED",
    });
  });

  it("logs server errors as errors without the message", async () => {
    const spy = spyConsole();
    await logAuthErrorResponse(Response.json({ message: "secret detail" }, { status: 500 }));
    expect(spy.error).toHaveBeenCalledWith("[better-auth] API error 500");
  });

  it("does not log a code with request data or a body that is not JSON", async () => {
    const spy = spyConsole();
    await logAuthErrorResponse(Response.json({ code: "token-abc" }, { status: 400 }));
    await logAuthErrorResponse(new Response("Not Found SECRET", { status: 404 }));
    expect(spy.warn).toHaveBeenNthCalledWith(1, "[better-auth] API error 400");
    expect(spy.warn).toHaveBeenNthCalledWith(2, "[better-auth] API error 404");
  });

  it("does not log success and redirect responses", async () => {
    const spy = spyConsole();
    await logAuthErrorResponse(new Response(null, { status: 200 }));
    await logAuthErrorResponse(new Response(null, { status: 302 }));
    expect(spy.warn).not.toHaveBeenCalled();
    expect(spy.error).not.toHaveBeenCalled();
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
