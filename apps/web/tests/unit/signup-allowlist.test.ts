import { describe, expect, it } from "vitest";
import { APIError } from "better-auth/api";
import {
  isSignupAllowed,
  parseSignupAllowlist,
  signupNotAllowedError,
} from "@/modules/identity/signup-allowlist";

describe("parseSignupAllowlist", () => {
  it("trims entries, changes them to lowercase and removes empty entries", () => {
    const list = parseSignupAllowlist(" A@Example.com ,, b@example.COM ,  ,c@example.com");
    expect([...list]).toEqual(["a@example.com", "b@example.com", "c@example.com"]);
  });

  it("removes duplicate entries", () => {
    expect(parseSignupAllowlist("a@example.com,A@example.com").size).toBe(1);
  });

  it.each([
    ["undefined", undefined],
    ["an empty string", ""],
    ["only separators and spaces", " , "],
  ])("returns an empty set for %s", (_label, raw) => {
    expect(parseSignupAllowlist(raw).size).toBe(0);
  });
});

describe("isSignupAllowed", () => {
  it("matches an entry with spaces and upper case to a normalized email", () => {
    const list = parseSignupAllowlist(" User@Example.COM ");
    expect(isSignupAllowed("user@example.com", list)).toBe(true);
  });

  it("matches an email with spaces and upper case to a normalized entry", () => {
    const list = parseSignupAllowlist("user@example.com");
    expect(isSignupAllowed(" User@Example.COM ", list)).toBe(true);
  });

  it("rejects an email that is not in the list", () => {
    const list = parseSignupAllowlist("user@example.com");
    expect(isSignupAllowed("other@example.com", list)).toBe(false);
    expect(isSignupAllowed("user@example.co", list)).toBe(false);
  });

  it("rejects all emails when the list is empty", () => {
    const list = parseSignupAllowlist(undefined);
    expect(isSignupAllowed("user@example.com", list)).toBe(false);
    expect(isSignupAllowed("", list)).toBe(false);
  });
});

describe("signupNotAllowedError", () => {
  it("is a 403 APIError with code SIGNUP_NOT_ALLOWED", () => {
    const error = signupNotAllowedError();
    expect(error).toBeInstanceOf(APIError);
    expect(error.status).toBe("FORBIDDEN");
    expect(error.statusCode).toBe(403);
    expect(error.body?.code).toBe("SIGNUP_NOT_ALLOWED");
    expect(error.message).toBe("Registration is not allowed for this email address.");
  });

  it("does not contain an email address", () => {
    const error = signupNotAllowedError();
    expect(error.message).not.toMatch(/@/);
    expect(JSON.stringify(error.body)).not.toMatch(/@/);
  });
});
