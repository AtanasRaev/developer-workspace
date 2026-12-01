import { describe, expect, it } from "vitest";
import {
  authErrorMessage,
  GENERIC_AUTH_ERROR,
  isFieldError,
  readAuthError,
} from "@/modules/identity/auth-errors";

describe("authErrorMessage", () => {
  it.each([
    [403, "SIGNUP_NOT_ALLOWED", "Registration is not available for this email address."],
    [
      422,
      "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL",
      "Could not create the account. If you have an account, sign in.",
    ],
    [422, "USER_ALREADY_EXISTS", "Could not create the account. If you have an account, sign in."],
    [400, "PASSWORD_TOO_SHORT", "Use a password with 15 to 128 characters."],
    [400, "PASSWORD_TOO_LONG", "Use a password with 15 to 128 characters."],
    [400, "INVALID_EMAIL", "Enter a valid email address."],
    [401, "INVALID_EMAIL_OR_PASSWORD", "The email or password is not correct."],
    [403, "INVALID_ORIGIN", "Reload the page and try again."],
    [403, "MISSING_OR_NULL_ORIGIN", "Reload the page and try again."],
    [403, "CROSS_SITE_NAVIGATION_LOGIN_BLOCKED", "Reload the page and try again."],
  ])("maps %i %s to a fixed message", (status, code, message) => {
    expect(authErrorMessage({ status, code })).toBe(message);
  });

  it("uses the generic message for an unknown code, no code and 5xx", () => {
    expect(authErrorMessage({ status: 422, code: "FAILED_TO_CREATE_USER" })).toBe(
      GENERIC_AUTH_ERROR,
    );
    expect(authErrorMessage({ status: 400, code: "SOMETHING_NEW" })).toBe(GENERIC_AUTH_ERROR);
    // Any body schema failure: the text must not claim that the email is the problem.
    expect(authErrorMessage({ status: 400, code: "VALIDATION_ERROR" })).toBe(GENERIC_AUTH_ERROR);
    expect(authErrorMessage({ status: 404 })).toBe(GENERIC_AUTH_ERROR);
    expect(authErrorMessage({ status: 500, code: "INVALID_EMAIL" })).toBe(GENERIC_AUTH_ERROR);
  });

  it("does not use inherited object keys as codes", () => {
    expect(authErrorMessage({ status: 400, code: "toString" })).toBe(GENERIC_AUTH_ERROR);
    expect(authErrorMessage({ status: 400, code: "__proto__" })).toBe(GENERIC_AUTH_ERROR);
  });

  it("shows the wait time of a 429 response", () => {
    expect(authErrorMessage({ status: 429, retryAfter: "42" })).toBe(
      "Too many attempts. Try again in 42 seconds.",
    );
    expect(authErrorMessage({ status: 429, retryAfter: "1" })).toBe(
      "Too many attempts. Try again in 1 second.",
    );
  });

  it.each([null, undefined, "", "abc", "0", "-5", "1.5", "99999"])(
    "uses a general 429 message for the header value %s",
    (retryAfter) => {
      expect(authErrorMessage({ status: 429, retryAfter })).toBe(
        "Too many attempts. Try again later.",
      );
    },
  );
});

describe("isFieldError", () => {
  it.each([
    [403, "SIGNUP_NOT_ALLOWED"],
    [422, "USER_ALREADY_EXISTS"],
    [422, "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL"],
    [400, "PASSWORD_TOO_SHORT"],
    [400, "PASSWORD_TOO_LONG"],
    [400, "INVALID_EMAIL"],
    [401, "INVALID_EMAIL_OR_PASSWORD"],
  ])("marks %i %s as a field error", (status, code) => {
    expect(isFieldError({ status, code })).toBe(true);
  });

  it.each([
    [429, undefined],
    [429, "INVALID_EMAIL"],
    [403, "INVALID_ORIGIN"],
    [403, "MISSING_OR_NULL_ORIGIN"],
    [403, "CROSS_SITE_NAVIGATION_LOGIN_BLOCKED"],
    [400, "VALIDATION_ERROR"],
    [500, "INVALID_EMAIL"],
    [500, undefined],
    [400, "SOMETHING_NEW"],
    [400, "toString"],
  ])("does not mark %i %s as a field error", (status, code) => {
    expect(isFieldError({ status, code })).toBe(false);
  });
});

describe("readAuthError", () => {
  it("reads the code from a Better Auth JSON body", async () => {
    const response = Response.json(
      { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" },
      { status: 401 },
    );
    expect(await readAuthError(response)).toEqual({
      message: "The email or password is not correct.",
      fieldError: true,
    });
  });

  it("reads X-Retry-After from a 429 response without a code", async () => {
    const response = new Response(JSON.stringify({ message: "Too many requests." }), {
      status: 429,
      headers: { "X-Retry-After": "17" },
    });
    expect(await readAuthError(response)).toEqual({
      message: "Too many attempts. Try again in 17 seconds.",
      fieldError: false,
    });
  });

  it("never shows the server message", async () => {
    const response = Response.json(
      { code: "SOMETHING_NEW", message: "secret internal text" },
      { status: 400 },
    );
    expect(await readAuthError(response)).toEqual({
      message: GENERIC_AUTH_ERROR,
      fieldError: false,
    });
  });

  it("uses the generic message for a body that is not JSON", async () => {
    expect(await readAuthError(new Response("Not Found", { status: 404 }))).toEqual({
      message: GENERIC_AUTH_ERROR,
      fieldError: false,
    });
  });
});
