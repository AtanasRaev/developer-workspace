import { APIError } from "better-auth/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { logAuthApiError, safeAuthLog } from "@/lib/auth";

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

describe("safeAuthLog", () => {
  it("writes warnings and errors with the [better-auth] prefix", () => {
    const spy = spyConsole();
    safeAuthLog("warn", "a warning");
    safeAuthLog("error", "an error");
    expect(spy.warn).toHaveBeenCalledWith("[better-auth] a warning");
    expect(spy.error).toHaveBeenCalledWith("[better-auth] an error");
  });

  it("drops debug and info messages", () => {
    const spy = spyConsole();
    safeAuthLog("info", "Sign-up attempt for existing email: owner@example.com");
    safeAuthLog("debug", "debug data");
    for (const method of Object.values(spy)) {
      expect(method).not.toHaveBeenCalled();
    }
  });

  it("removes email addresses from the message", () => {
    const spy = spyConsole();
    safeAuthLog(
      "error",
      "Invalid callbackURL: https://evil.example/?u=Owner@Example.com&x=a%40b.example",
    );
    expect(spy.error).toHaveBeenCalledWith(
      "[better-auth] Invalid callbackURL: https://evil.example/?u=[email]&x=[email]",
    );
  });

  it("reduces each extra argument to its name and code", () => {
    const spy = spyConsole();
    const error = Object.assign(new Error("failed for owner@example.com with secret-password"), {
      code: "P2002",
      meta: { target: "owner@example.com" },
    });
    safeAuthLog("error", "Failed to create user", error, "token-value", { password: "x" });
    expect(spy.error).toHaveBeenCalledWith(
      "[better-auth] Failed to create user",
      { name: "Error", code: "P2002" },
      { name: "string" },
      { name: "Object" },
    );
  });

  it("takes the code of an APIError from its body", () => {
    const spy = spyConsole();
    safeAuthLog("warn", "x", new APIError("FORBIDDEN", { code: "SOME_CODE", message: "m" }));
    expect(spy.warn).toHaveBeenCalledWith("[better-auth] x", {
      name: "APIError",
      code: "SOME_CODE",
    });
  });
});

describe("logAuthApiError", () => {
  it("logs client errors as warnings", () => {
    const spy = spyConsole();
    logAuthApiError(
      new APIError("FORBIDDEN", { code: "SIGNUP_NOT_ALLOWED", message: "Not allowed." }),
    );
    expect(spy.warn).toHaveBeenCalledWith("[better-auth] API error 403: Not allowed.", {
      name: "APIError",
      code: "SIGNUP_NOT_ALLOWED",
    });
  });

  it("logs server errors and unexpected errors as errors without the message", () => {
    const spy = spyConsole();
    logAuthApiError(new APIError("INTERNAL_SERVER_ERROR", { message: "Internal" }));
    logAuthApiError(new TypeError("value owner@example.com"));
    expect(spy.error).toHaveBeenNthCalledWith(
      1,
      "[better-auth] API error 500: Internal",
      expect.objectContaining({ name: "APIError" }),
    );
    expect(spy.error).toHaveBeenNthCalledWith(2, "[better-auth] Unexpected error", {
      name: "TypeError",
    });
  });

  it("does not log redirects", () => {
    const spy = spyConsole();
    logAuthApiError(new APIError("FOUND"));
    expect(spy.warn).not.toHaveBeenCalled();
    expect(spy.error).not.toHaveBeenCalled();
  });
});
